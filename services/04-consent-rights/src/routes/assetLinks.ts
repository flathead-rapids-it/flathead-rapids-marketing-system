import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';

export const assetLinksRouter = Router();

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

// GET /asset-links — list all asset-player links (optionally filter by asset_id or player_id)
assetLinksRouter.get('/', requireAuth(authConfig, 'marketing_manager'), async (req, res) => {
  const { asset_id, player_id } = req.query;
  let query = 'SELECT * FROM asset_consent_links WHERE 1=1';
  const params: string[] = [];

  if (asset_id) { params.push(asset_id as string); query += ` AND asset_id = $${params.length}`; }
  if (player_id) { params.push(player_id as string); query += ` AND player_id = $${params.length}`; }

  const { rows } = await db.query(query + ' ORDER BY created_at DESC', params);
  res.json({ data: rows, total: rows.length });
});

// POST /asset-links — link an asset to a player
assetLinksRouter.post('/', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const { asset_id, player_id, consent_id } = req.body ?? {};
  if (!asset_id || !player_id) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'asset_id and player_id required' });
  }

  const { rows } = await db.query(
    `INSERT INTO asset_consent_links (asset_id, player_id, consent_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (asset_id, player_id) DO UPDATE SET consent_id = EXCLUDED.consent_id
     RETURNING *`,
    [asset_id, player_id, consent_id ?? null]
  );

  await db.query(
    `INSERT INTO consent_audit_log (entity_type, entity_id, action, actor_id, diff)
     VALUES ('asset_link', $1, 'created', $2, $3)`,
    [rows[0].id, req.user.oid, JSON.stringify({ asset_id, player_id })]
  );

  res.status(201).json(rows[0]);
});

// DELETE /asset-links/:id
assetLinksRouter.delete('/:id', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const { rows: existing } = await db.query('SELECT * FROM asset_consent_links WHERE id = $1', [req.params.id]);
  if (!existing[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset link not found' });

  await db.query('DELETE FROM asset_consent_links WHERE id = $1', [req.params.id]);

  await db.query(
    `INSERT INTO consent_audit_log (entity_type, entity_id, action, actor_id, diff)
     VALUES ('asset_link', $1, 'deleted', $2, $3)`,
    [req.params.id, req.user.oid, JSON.stringify({})]
  );

  res.status(204).send();
});
