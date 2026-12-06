import { Router } from 'express';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { requireAuth } from '@frys/auth-middleware';
import type { CatalogAssetUpdatedEvent, CatalogAssetDeletedEvent, CatalogAssetPurgedEvent } from '@frys/event-schemas';
import { InvalidListError, jsonList } from '@frys/db';
import { db } from '../db/client.js';
import { viewUrl } from '../view-url.js';
import { decodeCursor, encodeCursor } from '../cursor.js';

const withView = async <T extends { storage_key?: string | null }>(row: T) => ({
  ...row,
  view_url: await viewUrl(row.storage_key),
});

/**
 * view_url plus thumb_url (small grid copy made by Asset Studio, null when none).
 * The thumb lookup is its own query and never fails the request: before the asset_thumbs
 * migration or grants are in place, every thumb_url is simply null and the grid uses view_url.
 * Videos: when Asset Studio has made a playback copy (index at the start), view_url is that copy,
 * poster_url its frame and playback_ready true. Otherwise view_url stays the original (old videos still play).
 */
async function withThumbs<T extends { id?: string; storage_key?: string | null; media_type?: string | null }>(rows: T[]) {
  const keys = new Map<string, string>();
  const playback = new Map<string, { playback_key: string; poster_key: string | null }>();
  if (rows.length) {
    try {
      const { rows: found } = await db.query(
        `SELECT asset_id, storage_key FROM asset_thumbs WHERE asset_id IN (${rows.map((_, i) => `$${i + 1}`).join(', ')})`,
        rows.map((r) => r.id)
      );
      for (const f of found) if (f.asset_id && f.storage_key) keys.set(String(f.asset_id), f.storage_key);
    } catch (err) {
      console.error('catalog thumb lookup failed', { err: String(err) });
    }
  }
  const videos = rows.filter((r) => r.media_type === 'video' && r.id);
  if (videos.length) {
    try {
      const { rows: found } = await db.query(
        `SELECT asset_id, playback_key, poster_key FROM asset_playback WHERE asset_id IN (${videos.map((_, i) => `$${i + 1}`).join(', ')})`,
        videos.map((r) => r.id)
      );
      for (const f of found) if (f.asset_id && f.playback_key) playback.set(String(f.asset_id), f);
    } catch (err) {
      console.error('catalog playback lookup failed', { err: String(err) });
    }
  }
  return Promise.all(
    rows.map(async (r) => {
      const copy = r.id ? playback.get(r.id) : undefined;
      return {
        ...(await withView(r)),
        ...(copy ? { view_url: await viewUrl(copy.playback_key), poster_url: await viewUrl(copy.poster_key), playback_ready: true } : {}),
        thumb_url: await viewUrl(r.id ? keys.get(r.id) : null),
      };
    })
  );
}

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
  event: CatalogAssetUpdatedEvent | CatalogAssetDeletedEvent | CatalogAssetPurgedEvent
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
// uploader (part of the uploader's name or email), date_from / date_to (ISO dates), date_by (added = upload time, the default; taken = from the file),
// limit (max 100), cursor (from the last page's next_cursor).
// Paging is by cursor: ORDER BY sort_at DESC, id DESC (taken) or created_at DESC, id DESC (added).
// No total is counted; GET /assets/stats has the totals.
// shortcut: `offset` still works (old portal during a deploy). It keeps the old query and the total.
// Remove the offset branch once no old portal is cached.
assetsRouter.get('/', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const { media_type, tags, q, date_from: from, date_to: to, date_by = 'added', limit = '50', offset, cursor, uploader } = req.query as Record<string, string>;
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
  const legacy = offset !== undefined && cursor === undefined;
  const after = cursor === undefined ? null : decodeCursor(String(cursor));
  if (cursor !== undefined && (!after || after.m !== date_by)) {
    return res.status(400).json({ code: 'BAD_REQUEST', message: 'cursor is not valid for this list' });
  }

  // Hidden photos (soft-deleted, not yet purged) are for admins only. Purged rows never show.
  const hidden = req.query.status === 'deleted';
  if (hidden && !isAdmin(req)) return res.status(403).json({ code: 'FORBIDDEN', message: 'Only an admin can see hidden photos' });
  const conditions: string[] = hidden ? ["status = 'deleted'", "metadata->>'purged_at' IS NULL"] : ["status = 'active'"];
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
  if (typeof uploader === 'string' && uploader.trim()) {
    // Name or email, part of it, any case. Wildcards typed by the user are matched literally.
    params.push(`%${uploader.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    conditions.push(`(uploader_name ILIKE $${params.length} OR uploader_contact ILIKE $${params.length})`);
  }
  if (from) {
    params.push(new Date(from).toISOString());
    conditions.push(`${dateCol} >= $${params.length}`);
  }
  if (to) {
    params.push(new Date(to).toISOString());
    conditions.push(`${dateCol} < $${params.length}`);
  }

  if (legacy) {
    const skip = Math.max(parseInt(offset!, 10) || 0, 0);
    const where = `WHERE ${conditions.join(' AND ')}`;
    params.push(take, skip);
    const { rows } = await db.query(
      `SELECT * FROM media_assets ${where} ORDER BY ${dateCol} DESC NULLS LAST, created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    const { rows: countRows } = await db.query(`SELECT COUNT(*) AS total FROM media_assets ${where}`, params.slice(0, params.length - 2));
    return res.json({ data: await withThumbs(rows), total: parseInt(countRows[0].total, 10) });
  }

  // taken orders by sort_at (captured_at, else created_at); rows not yet filled in by the backfill are left out.
  const sortCol = date_by === 'taken' ? 'sort_at' : 'created_at';
  if (date_by === 'taken') conditions.push('sort_at IS NOT NULL');
  if (after) {
    params.push(after.t, after.id);
    conditions.push(`(${sortCol}, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  params.push(take + 1);
  const { rows: found } = await db.query(
    `SELECT id, media_type, storage_key, original_name, mime_type, size_bytes, title, description, tags, uploaded_by, uploader_name, uploader_contact_kind, uploader_contact, status, captured_at, created_at, ${sortCol}::text AS cursor_ts
       FROM media_assets WHERE ${conditions.join(' AND ')} ORDER BY ${sortCol} DESC, id DESC LIMIT $${params.length}`,
    params
  );
  const more = found.length > take;
  const page = found.slice(0, take);
  const last = page[page.length - 1];
  const next_cursor = more && last ? encodeCursor({ m: date_by, t: last.cursor_ts, id: last.id }) : null;
  res.json({ data: await withThumbs(page.map(({ cursor_ts, ...row }) => row)), next_cursor });
});

// GET /assets/:id
assetsRouter.get('/:id', requireAuth(authConfig, TEAM), async (req, res) => {
  const { rows } = await db.query("SELECT * FROM media_assets WHERE id = $1 AND status = 'active'", [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  res.json((await withThumbs([rows[0]]))[0]);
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

const isAdmin = (req: any) => (req.user?.roles ?? []).includes('admin');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A campaign that is waiting, approved or scheduled will post this photo. Draft and rejected ones
// do not post, and posted ones are already published, so they do not block.
// shortcut: check-then-act, not one transaction. A campaign approved in the same second can slip
// through. Post now still refuses a variant that is gone (409), so nothing posts a missing photo.
const BLOCKING = "('pending_approval', 'approved', 'scheduled')";

async function blockingCampaigns(assetId: string): Promise<{ id: string; name: string; status: string }[]> {
  const { rows } = await db.query(
    `SELECT DISTINCT c.id, c.name, c.status
       FROM campaigns c
       JOIN campaign_assets ca ON ca.campaign_id = c.id
       JOIN asset_variants v ON v.id = ca.asset_variant_id
      WHERE v.asset_id = $1 AND c.status IN ${BLOCKING}`,
    [assetId]
  );
  return rows;
}

const inUse = (res: any, rows: { name: string; status: string }[], verb: string) =>
  res.status(409).json({
    code: 'ASSET_IN_USE',
    message: `Cannot ${verb}: this photo is in a campaign that is waiting, approved or scheduled (${rows.map((r) => `${r.name}: ${r.status}`).join(', ')}). Remove it from the campaign first.`,
  });

const audit = (type: string, assetId: string, by: string) =>
  db.query("INSERT INTO events (event_type, source, payload) VALUES ($1, 'api', $2)", [type, JSON.stringify({ asset_id: assetId, by })]);

// DELETE /assets/:id — hide (soft-delete). Managers and admins. Admins can restore it.
assetsRouter.delete('/:id', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  const blockers = await blockingCampaigns(req.params.id);
  if (blockers.length) return inUse(res, blockers, 'delete it');

  const { rows } = await db.query(
    "UPDATE media_assets SET status = 'deleted', updated_at = NOW() WHERE id = $1 AND status = 'active' RETURNING id",
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });

  await audit('catalog.asset.deleted', req.params.id, req.user.oid);
  await publishEvent({
    source: 'frys.catalog',
    'detail-type': 'catalog.asset.deleted',
    detail: { asset_id: req.params.id },
  } satisfies CatalogAssetDeletedEvent);

  res.status(204).send();
});

// POST /assets/:id/restore — admin only. Brings a hidden photo back. Not possible after delete forever.
assetsRouter.post('/:id/restore', requireAuth(authConfig, 'admin'), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  const { rows } = await db.query(
    "UPDATE media_assets SET status = 'active', updated_at = NOW() WHERE id = $1 AND status = 'deleted' AND metadata->>'purged_at' IS NULL RETURNING *",
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'No hidden photo with this id' });
  await audit('catalog.asset.restored', req.params.id, req.user.oid);
  res.json(await withView(rows[0]));
});

// POST /assets/:id/purge — admin only. Deletes the file for good. Body: { "confirm": "DELETE" }.
// The photo must be hidden first. The row stays (status 'deleted', metadata.purged_at set) as an
// audit record: it holds no image, only the name, type, size and who/when. Safe to repeat: it
// retries the file delete and sends the event again, so a failed Studio clean-up can be redone.
assetsRouter.post('/:id/purge', requireAuth(authConfig, 'admin'), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  if (req.body?.confirm !== 'DELETE') return res.status(400).json({ code: 'BAD_REQUEST', message: 'Send {"confirm":"DELETE"} to delete forever' });

  const { rows } = await db.query('SELECT id, storage_key, status, metadata FROM media_assets WHERE id = $1', [req.params.id]);
  const asset = rows[0];
  if (!asset) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  if (asset.status !== 'deleted') return res.status(409).json({ code: 'NOT_HIDDEN', message: 'Delete the photo first, then delete it forever from the Hidden list.' });

  const blockers = await blockingCampaigns(asset.id);
  if (blockers.length) return inUse(res, blockers, 'delete it forever');

  // File first: if this fails the row is untouched and the call can be repeated.
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: process.env.AWS_S3_ASSETS_BUCKET, Key: asset.storage_key }));
  } catch (err) {
    console.error('purge: library file delete failed', { id: asset.id, err: String(err) });
    return res.status(502).json({ code: 'STORAGE_ERROR', message: 'Could not delete the file. Nothing was changed. Try again.' });
  }

  const meta = asset.metadata ?? {};
  if (!meta.purged_at) {
    await db.query('UPDATE media_assets SET metadata = $1, updated_at = NOW() WHERE id = $2', [
      JSON.stringify({ ...meta, purged_at: new Date().toISOString(), purged_by: req.user.oid }),
      asset.id,
    ]);
    await audit('catalog.asset.purged', asset.id, req.user.oid);
  }
  await publishEvent({
    source: 'frys.catalog',
    'detail-type': 'catalog.asset.purged',
    detail: { asset_id: asset.id },
  } satisfies CatalogAssetPurgedEvent);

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
