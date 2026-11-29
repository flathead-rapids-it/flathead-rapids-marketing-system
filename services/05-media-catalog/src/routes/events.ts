import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';

export const eventsRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /events — list catalog event log
// Query params: event_type, limit, offset
eventsRouter.get('/', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { event_type, limit = '50', offset = '0' } = req.query as Record<string, string>;

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (event_type) {
    params.push(event_type);
    conditions.push(`event_type = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(parseInt(limit, 10), parseInt(offset, 10));
  const limitIdx = params.length - 1;
  const offsetIdx = params.length;

  const { rows } = await db.query(
    `SELECT * FROM events ${where} ORDER BY created_at DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  res.json({ data: rows, total: rows.length });
});

// POST /events — record a catalog event (internal; used by Lambda handler)
eventsRouter.post('/', requireAuth(authConfig, 'admin'), async (req, res) => {
  const { event_type, source, payload = {} } = req.body ?? {};
  if (!event_type || !source) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'event_type and source required' });
  }

  const { rows } = await db.query(
    'INSERT INTO events (event_type, source, payload) VALUES ($1, $2, $3) RETURNING *',
    [event_type, source, JSON.stringify(payload)]
  );
  res.status(201).json(rows[0]);
});
