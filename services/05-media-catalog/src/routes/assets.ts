import { Router } from 'express';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { requireAuth } from '@frys/auth-middleware';
import type { CatalogAssetUpdatedEvent, CatalogAssetDeletedEvent, CatalogAssetPurgedEvent } from '@frys/event-schemas';
import { db } from '../db/client.js';
import { actorOf, logActivity, type ActivityEntry } from '../activity.js';
import { InvalidTagError, changeAssetTags, normalizeTagList, resolveTags, type NewTag } from '../tags.js';
import { FLAGS, TEAM, UUID_RE, audit, authConfig, blockingCampaigns, inUse, isAdmin, publishEvent, withThumbs, withView } from '../shared.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import { bringBackCopiesOf, notHiddenDuplicate, withDuplicateInfo } from '../duplicates.js';

const MAX_LIMIT = 100;

export const assetsRouter = Router();

const s3 = new S3Client({ region: process.env.AWS_REGION });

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
  // Hidden duplicate copies stay out of the list (they open by id and show under "Duplicates" in the Library).
  if (!hidden) conditions.push(notHiddenDuplicate());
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
    `SELECT id, media_type, storage_key, original_name, mime_type, size_bytes, title, description, tags, rating, flag, uploaded_by, uploader_name, uploader_contact_kind, uploader_contact, status, captured_at, created_at, ${sortCol}::text AS cursor_ts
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
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  const { rows } = await db.query("SELECT * FROM media_assets WHERE id = $1 AND status = 'active'", [req.params.id]);
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  res.json((await withDuplicateInfo(await withThumbs([rows[0]])))[0]);
});

// Keys of metadata that only purge may write. PATCH refuses them, so an edit can never un-purge a row.
const RESERVED_METADATA = ['purged_at', 'purged_by'];

// PATCH /assets/:id — edit title, description, tags, metadata, rating, flag.
// metadata keys are merged into the stored object (they no longer replace it).
// tags go through src/tags.ts (normalized, linked, JSON copy written). Each real change writes an asset_activity row.
assetsRouter.patch('/:id', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  const body = req.body ?? {};
  const allowed = ['title', 'description', 'tags', 'metadata', 'rating', 'flag'] as const;
  const fields = allowed.filter((k) => body[k] !== undefined);
  const bad = (message: string, code = 'BAD_REQUEST') => res.status(400).json({ code, message });
  if (fields.length === 0) return bad('No updatable fields provided');
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });

  // Check everything before the first query, so a bad request writes nothing.
  for (const k of ['title', 'description'] as const) {
    if (fields.includes(k) && typeof body[k] !== 'string') return bad(`${k} must be text`);
  }
  if (fields.includes('metadata')) {
    const meta = body.metadata;
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return bad('metadata must be an object');
    const reserved = RESERVED_METADATA.filter((k) => k in meta);
    if (reserved.length) return bad(`metadata cannot set ${reserved.join(', ')}`, 'RESERVED_KEY');
  }
  if (fields.includes('rating') && !(Number.isInteger(body.rating) && body.rating >= 0 && body.rating <= 5)) return bad('rating must be a whole number from 0 to 5');
  if (fields.includes('flag') && body.flag !== null && !FLAGS.includes(body.flag)) return bad('flag must be pick, reject or null');
  let newTags: NewTag[] = [];
  if (fields.includes('tags')) {
    try {
      newTags = normalizeTagList(body.tags);
    } catch (err) {
      if (err instanceof InvalidTagError) return bad(err.message);
      throw err;
    }
  }

  const { rows: found } = await db.query("SELECT * FROM media_assets WHERE id = $1 AND status = 'active'", [req.params.id]);
  const before = found[0];
  if (!before) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });

  const actor = actorOf(req);
  const entries: ActivityEntry[] = [];
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (col: string, value: unknown, cast = '') => {
    values.push(value);
    sets.push(`${col} = $${values.length}${cast}`);
  };
  for (const k of ['title', 'description'] as const) {
    if (fields.includes(k)) {
      set(k, body[k]);
      if (body[k] !== before[k]) entries.push({ assetId: before.id, action: k, diff: { from: before[k] ?? null, to: body[k] } });
    }
  }
  if (fields.includes('metadata')) {
    set('metadata', JSON.stringify({ ...(before.metadata ?? {}), ...body.metadata }), '::jsonb');
    entries.push({ assetId: before.id, action: 'metadata', diff: { keys: Object.keys(body.metadata) } });
  }
  if (fields.includes('rating')) {
    set('rating', body.rating);
    if (body.rating !== (before.rating ?? 0)) entries.push({ assetId: before.id, action: 'rating', diff: { from: before.rating ?? 0, to: body.rating } });
  }
  if (fields.includes('flag')) {
    set('flag', body.flag);
    if (body.flag !== (before.flag ?? null)) entries.push({ assetId: before.id, action: 'flag', diff: { from: before.flag ?? null, to: body.flag } });
  }

  // Tags first: this also writes the JSON copy, which the UPDATE below must not overwrite.
  if (fields.includes('tags')) {
    const tags = await resolveTags(newTags, { actor: actor.oid });
    const r = await changeAssetTags(before.id, { add: tags, replace: true }, { source: 'manual', actor: actor.oid, jsonTags: before.tags });
    if (r.added.length) entries.push({ assetId: before.id, action: 'tag_added', diff: { tags: r.added } });
    if (r.removed.length) entries.push({ assetId: before.id, action: 'tag_removed', diff: { tags: r.removed } });
  }

  values.push(req.params.id);
  const { rows } = await db.query(
    `UPDATE media_assets SET ${[...sets, 'updated_at = NOW()'].join(', ')} WHERE id = $${values.length} AND status = 'active' RETURNING *`,
    values
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  await logActivity(actor, entries);

  await publishEvent({
    source: 'frys.catalog',
    'detail-type': 'catalog.asset.updated',
    detail: { asset_id: req.params.id, changed_fields: fields as string[] },
  } satisfies CatalogAssetUpdatedEvent);

  res.json(rows[0]);
});

// DELETE /assets/:id — hide (soft-delete). Managers and admins. Admins can restore it.
assetsRouter.delete('/:id', requireAuth(authConfig, 'marketing_manager'), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  const blockers = await blockingCampaigns(req.params.id);
  if (blockers.length) return inUse(res, blockers, 'delete it');

  // First: its hidden duplicate copies come back, so deleting a photo never makes the picture vanish from the Library.
  // If this fails nothing is deleted yet.
  let back: string[];
  try {
    back = await bringBackCopiesOf(req.params.id, req.user.oid ?? null);
  } catch (err) {
    console.error('delete: could not bring back duplicate copies', { id: req.params.id, err: String(err) });
    return res.status(500).json({ code: 'INTERNAL', message: 'Could not delete the photo. Nothing was changed.' });
  }

  const { rows } = await db.query(
    "UPDATE media_assets SET status = 'deleted', updated_at = NOW() WHERE id = $1 AND status = 'active' RETURNING id",
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  if (back.length) await audit('catalog.asset.duplicates_brought_back', req.params.id, req.user.oid);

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

  // Photos deleted before this rule existed may still have hidden copies. Bring them back (no-op otherwise).
  try {
    await bringBackCopiesOf(asset.id, req.user.oid ?? null);
  } catch (err) {
    console.error('purge: could not bring back duplicate copies', { id: asset.id, err: String(err) });
    return res.status(500).json({ code: 'INTERNAL', message: 'Nothing was changed. Try again.' });
  }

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
