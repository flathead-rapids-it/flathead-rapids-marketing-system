import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';

export const playersRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /players — list all players
playersRouter.get('/', requireAuth(authConfig, 'marketing_manager'), async (_req, res) => {
  const { rows } = await db.query('SELECT * FROM players ORDER BY last_name, first_name');
  res.json({ data: rows, total: rows.length });
});

// POST /players — create a player
playersRouter.post('/', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { first_name, last_name, email, phone, date_of_birth, guardian_id, metadata } = req.body ?? {};
  if (!first_name || !last_name) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'first_name and last_name required' });
  }

  const { rows } = await db.query(
    `INSERT INTO players (first_name, last_name, email, phone, date_of_birth, guardian_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [first_name, last_name, email ?? null, phone ?? null, date_of_birth ?? null, guardian_id ?? null, JSON.stringify(metadata ?? {})]
  );
  res.status(201).json(rows[0]);
});

// GET /players/:id — get a player
playersRouter.get('/:id', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { rows } = await db.query('SELECT * FROM players WHERE id = $1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Player not found' });
  res.json(rows[0]);
});

// PATCH /players/:id — update a player
playersRouter.patch('/:id', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const allowed = ['first_name', 'last_name', 'email', 'phone', 'date_of_birth', 'guardian_id', 'metadata'] as const;
  const fields = allowed.filter(k => req.body[k] !== undefined);
  if (fields.length === 0) return res.status(400).json({ code: 'BAD_REQUEST', message: 'No updatable fields provided' });

  const sets = fields.map((k, i) => `${k} = $${i + 1}`).join(', ');
  const values = fields.map(k => req.body[k]);
  values.push(req.params.id);

  const { rows } = await db.query(
    `UPDATE players SET ${sets}, updated_at = NOW() WHERE id = $${fields.length + 1} RETURNING *`,
    values
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Player not found' });
  res.json(rows[0]);
});

// DELETE /players/:id
playersRouter.delete('/:id', requireAuth(authConfig, 'admin'), async (req, res) => {
  const { rowCount } = await db.query('DELETE FROM players WHERE id = $1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ code: 'NOT_FOUND', message: 'Player not found' });
  res.status(204).send();
});
