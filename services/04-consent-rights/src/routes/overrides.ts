import { Router } from 'express';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { requireAuth } from '@frys/auth-middleware';
import type { ConsentOverrideGrantedEvent } from '@frys/event-schemas';
import { db } from '../db/client.js';

export const overridesRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

const eb = new EventBridgeClient({ region: process.env.AWS_REGION });

// GET /overrides — list consent overrides (optionally filter by asset_id)
overridesRouter.get('/', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { asset_id } = req.query;
  if (asset_id) {
    const { rows } = await db.query(
      'SELECT * FROM consent_overrides WHERE asset_id = $1 ORDER BY created_at DESC',
      [asset_id]
    );
    return res.json({ data: rows, total: rows.length });
  }
  const { rows } = await db.query('SELECT * FROM consent_overrides ORDER BY created_at DESC');
  res.json({ data: rows, total: rows.length });
});

// POST /overrides — grant an override
overridesRouter.post('/', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const { asset_id, reason, expires_at } = req.body ?? {};
  if (!asset_id || !reason) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'asset_id and reason required' });
  }

  const { rows } = await db.query(
    `INSERT INTO consent_overrides (asset_id, granted_by, reason, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [asset_id, req.user.oid, reason, expires_at ?? null]
  );

  await eb.send(
    new PutEventsCommand({
      Entries: [
        {
          Source: 'frys.consent',
          DetailType: 'consent.override.granted',
          Detail: JSON.stringify({
            asset_id,
            granted_by: req.user.oid,
            reason,
            expires_at: expires_at ?? null,
          } satisfies ConsentOverrideGrantedEvent['detail']),
          EventBusName: process.env.AWS_EVENTBRIDGE_BUS,
        },
      ],
    })
  );

  await db.query(
    `INSERT INTO consent_audit_log (entity_type, entity_id, action, actor_id, diff)
     VALUES ('override', $1, 'created', $2, $3)`,
    [rows[0].id, req.user.oid, JSON.stringify({ asset_id, reason })]
  );

  res.status(201).json(rows[0]);
});

// DELETE /overrides/:id — revoke an override
overridesRouter.delete('/:id', requireAuth(authConfig, 'admin'), async (req: any, res) => {
  const { rowCount } = await db.query('DELETE FROM consent_overrides WHERE id = $1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ code: 'NOT_FOUND', message: 'Override not found' });

  await db.query(
    `INSERT INTO consent_audit_log (entity_type, entity_id, action, actor_id, diff)
     VALUES ('override', $1, 'deleted', $2, $3)`,
    [req.params.id, req.user.oid, JSON.stringify({})]
  );

  res.status(204).send();
});
