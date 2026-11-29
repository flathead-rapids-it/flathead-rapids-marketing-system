import { Router } from 'express';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { requireAuth } from '@frys/auth-middleware';
import type { CatalogAssetUpdatedEvent, CatalogAssetDeletedEvent } from '@frys/event-schemas';
import { InvalidListError, jsonList } from '@frys/db';
import { db } from '../db/client.js';
import { viewUrl } from '../view-url.js';

const withView = async <T extends { storage_key?: string | null }>(row: T) => ({
  ...row,
  view_url: await viewUrl(row.storage_key),
});

// The library holds photos of children. Only the marketing team may browse it.
const TEAM = 'marketing_manager' as const;
const MAX_LIMIT = 100;

export const assetsRouter = Router();

const s3 = new S3Client({ region: process.env.AWS_REGION });
const eb = new EventBridgeClient({ region: process.env.AWS_REGION });

const authConfig = {
  tenantId: process.env.ENTRA_TENANT_ID!,
  clientId: process.env.ENTRA_CLIENT_ID!,
};

async function publishEvent(
  event: CatalogAssetUpdatedEvent | CatalogAssetDeletedEvent
): Promise<void> {
  await eb.send(
    new PutEventsCommand({
      Entries: [
        {
          Source: event.source,
          DetailType: event['detail-type'],
          Detail: JSON.stringify(event.detail),
          EventBusName: process.env.AWS_EVENTBRIDGE_BUS,
        },
      ],
    })
  );
}

// GET /assets — search / list assets
// Query params: media_type, tags (comma-separated), q (title/description search),
// date_from / date_to (ISO dates), date_by (added = upload time, the default; taken = from the file),
// limit (max 100), offset
assetsRouter.get('/', requireAuth(authConfig, TEAM), async (req, res) => {
  const { media_type, tags, q, date_from: from, date_to: to, date_by = 'added', limit = '50', offset = '0' } = req.query as Record<string, string>;
  if (date_by !== 'added' && date_by !== 'taken') {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'date_by must be added or taken' });
  }
  // Column names come from this fixed choice, never from the request text.
  const dateCol = date_by === 'taken' ? 'captured_at' : 'created_at';
  for (const [name, value] of [['date_from', from], ['date_to', to]] as const) {
    if (value && Number.isNaN(Date.parse(value))) {
      return res.status(400).json({ code: 'BAD_REQUEST', message: `${name} must be a date` });
    }
  }
  const take = Math.min(Math.max(parseInt(limit, 10) || 50, 1), MAX_LIMIT);
  const skip = Math.max(parseInt(offset, 10) || 0, 0);

  const conditions: string[] = ["status = 'active'"];
  const params: (string | string[] | number)[] = [];

  if (media_type) {
    params.push(media_type);
    conditions.push(`media_type = $${params.length}`);
  }
  if (tags) {
    const tagArray = tags.split(',').map(t => t.trim()).filter(Boolean);
    params.push(tagArray);
    // tags is JSONB; ?| means "has any of these"
    conditions.push(`tags ?| $${params.length}`);
  }
  if (q) {
    params.push(`%${q}%`);
    conditions.push(`(title ILIKE $${params.length} OR description ILIKE $${params.length})`);
  }
  if (from) {
    params.push(new Date(from).toISOString());
    conditions.push(`${dateCol} >= $${params.length}`);
  }
  if (to) {
    params.push(new Date(to).toISOString());
    conditions.push(`${dateCol} < $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(take, skip);
  const limitIdx = params.length - 1;
  const offsetIdx = params.length;

  const { rows } = await db.query(
    `SELECT * FROM media_assets ${where} ORDER BY ${dateCol} DESC NULLS LAST, created_at DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  const { rows: countRows } = await db.query(
    `SELECT COUNT(*) AS total FROM media_assets ${where}`,
    params.slice(0, params.length - 2)
  );
  res.json({ data: await Promise.all(rows.map(withView)), total: parseInt(countRows[0].total, 10) });
});

// GET /assets/:id
assetsRouter.get('/:id', requireAuth(authConfig, TEAM), async (req, res) => {
  const { rows } = await db.query("SELECT * FROM media_assets WHERE id = $1 AND status = 'active'", [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  res.json(await withView(rows[0]));
});

// PATCH /assets/:id — update metadata
assetsRouter.patch('/:id', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const allowed = ['title', 'description', 'tags', 'metadata'] as const;
  const fields = allowed.filter(k => req.body[k] !== undefined);
  if (fields.length === 0) return res.status(400).json({ code: 'BAD_REQUEST', message: 'No updatable fields provided' });

  // metadata must be an object. (A list would be sent to the database as an array and fail.)
  const meta = req.body.metadata;
  if (fields.includes('metadata') && (meta === null || typeof meta !== 'object' || Array.isArray(meta))) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'metadata must be an object' });
  }

  const sets = fields.map((k, i) => `${k} = $${i + 1}`).join(', ');
  // tags is JSONB, which accepts anything, so check the list before writing it.
  let values: unknown[];
  try {
    values = fields.map(k => (k === 'tags' ? jsonList(req.body.tags, { label: 'tags', max: 50, maxLength: 60 }) : req.body[k]));
  } catch (err) {
    if (err instanceof InvalidListError) return res.status(400).json({ code: 'BAD_REQUEST', message: err.message });
    throw err;
  }
  values.push(req.params.id);

  const { rows } = await db.query(
    `UPDATE media_assets SET ${sets}, updated_at = NOW() WHERE id = $${fields.length + 1} AND status = 'active' RETURNING *`,
    values
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });

  await publishEvent({
    source: 'frys.catalog',
    'detail-type': 'catalog.asset.updated',
    detail: { asset_id: req.params.id, changed_fields: fields as string[] },
  } satisfies CatalogAssetUpdatedEvent);

  res.json(rows[0]);
});

// DELETE /assets/:id — soft-delete
assetsRouter.delete('/:id', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const { rows } = await db.query(
    "UPDATE media_assets SET status = 'deleted', updated_at = NOW() WHERE id = $1 AND status = 'active' RETURNING id",
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });

  await publishEvent({
    source: 'frys.catalog',
    'detail-type': 'catalog.asset.deleted',
    detail: { asset_id: req.params.id },
  } satisfies CatalogAssetDeletedEvent);

  res.status(204).send();
});

// GET /assets/:id/usage — list usage records
assetsRouter.get('/:id/usage', requireAuth(authConfig, TEAM), async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM usage_records WHERE asset_id = $1 ORDER BY created_at DESC',
    [req.params.id]
  );
  res.json({ data: rows, total: rows.length });
});

// POST /assets/:id/usage — record a usage
assetsRouter.post('/:id/usage', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const { context } = req.body ?? {};
  if (!context) return res.status(400).json({ code: 'BAD_REQUEST', message: 'context required' });

  const { rows } = await db.query(
    'INSERT INTO usage_records (asset_id, used_by, context) VALUES ($1, $2, $3) RETURNING *',
    [req.params.id, req.user.oid, context]
  );
  res.status(201).json(rows[0]);
});
