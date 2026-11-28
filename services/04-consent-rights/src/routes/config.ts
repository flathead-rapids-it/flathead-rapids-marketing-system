import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';

export const configRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /config — list all config entries
configRouter.get('/', requireAuth(authConfig, 'admin'), async (_req, res) => {
  const { rows } = await db.query('SELECT * FROM consent_config ORDER BY key');
  res.json({ data: rows, total: rows.length });
});

// GET /config/:key
configRouter.get('/:key', requireAuth(authConfig, 'admin'), async (req, res) => {
  const { rows } = await db.query('SELECT * FROM consent_config WHERE key = $1', [req.params.key]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Config key not found' });
  res.json(rows[0]);
});

// PUT /config/:key — upsert a config value
configRouter.put('/:key', requireAuth(authConfig, 'admin'), async (req, res) => {
  const { value } = req.body ?? {};
  if (value === undefined) return res.status(400).json({ code: 'BAD_REQUEST', message: 'value required' });

  const { rows } = await db.query(
    `INSERT INTO consent_config (key, value)
     VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
     RETURNING *`,
    [req.params.key, String(value)]
  );
  res.json(rows[0]);
});

// DELETE /config/:key
configRouter.delete('/:key', requireAuth(authConfig, 'admin'), async (req, res) => {
  const { rowCount } = await db.query('DELETE FROM consent_config WHERE key = $1', [req.params.key]);
  if (!rowCount) return res.status(404).json({ code: 'NOT_FOUND', message: 'Config key not found' });
  res.status(204).send();
});
