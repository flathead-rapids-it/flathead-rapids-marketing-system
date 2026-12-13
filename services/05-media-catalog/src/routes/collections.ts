// Collections (Library DAM, design 3.8): named, hand-picked sets of photos.
//   GET    /collections                      list with how many visible photos each has
//   POST   /collections                      { name, description? }
//   GET    /collections/:id
//   PATCH  /collections/:id                  { name?, description?, cover_asset_id? }  creator or admin
//   DELETE /collections/:id                  creator or admin. Photos stay.
//   POST   /collections/:id/assets           { asset_ids: [..max 100] } add
//   POST   /collections/:id/assets/remove    { asset_ids: [..max 100] } remove
// To list the photos of one collection use GET /library/search?collection=<id> (all filters and sorts work).
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from '../db/client.js';
import { actorOf, logActivity } from '../activity.js';
import { TEAM, UUID_RE, authConfig, isAdmin } from '../shared.js';

export const collectionsRouter = Router();

export const MAX_NAME = 80;
export const MAX_DESCRIPTION = 500;
export const MAX_COLLECTIONS = 300;
const MAX_IDS = 100;
// A DELETE of 1,000 link rows stays far under the 3,000-row limit of one DSQL transaction.
const DELETE_CHUNK = 1000;

const bad = (res: any, message: string, code = 'BAD_REQUEST') => res.status(400).json({ code, message });
const notFound = (res: any) => res.status(404).json({ code: 'NOT_FOUND', message: 'Collection not found' });

function cleanText(v: unknown, max: number, what: string, required: boolean): string | { error: string } {
  if (typeof v !== 'string') return { error: `${what} must be text` };
  const t = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (required && !t) return { error: `${what} cannot be empty` };
  if (t.length > max) return { error: `${what} can be at most ${max} characters` };
  return t;
}

const COLS = 'id, name, description, cover_asset_id, created_by_oid, created_by_name, created_at, updated_at';

async function describe(id: string) {
  const { rows } = await db.query(
    `SELECT ${COLS.split(', ').map((c) => `c.${c}`).join(', ')}, COALESCE(n.n, 0) AS count
       FROM collections c
       LEFT JOIN (SELECT ca.collection_id, COUNT(*) AS n FROM collection_assets ca JOIN media_assets m ON m.id = ca.asset_id AND m.status = 'active' AND NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = m.id AND dl.state = 'hidden') WHERE ca.collection_id = $1 GROUP BY ca.collection_id) n ON n.collection_id = c.id
      WHERE c.id = $1`,
    [id]
  );
  return rows[0] ? { ...rows[0], count: Number(rows[0].count) } : null;
}

collectionsRouter.get('/', requireAuth(authConfig, TEAM), async (_req, res) => {
  const { rows } = await db.query(
    `SELECT ${COLS.split(', ').map((c) => `c.${c}`).join(', ')}, COALESCE(n.n, 0) AS count
       FROM collections c
       LEFT JOIN (SELECT ca.collection_id, COUNT(*) AS n FROM collection_assets ca JOIN media_assets m ON m.id = ca.asset_id AND m.status = 'active' AND NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = m.id AND dl.state = 'hidden') GROUP BY ca.collection_id) n ON n.collection_id = c.id
      ORDER BY c.name, c.id LIMIT ${MAX_COLLECTIONS}`
  );
  res.json({ data: rows.map((r) => ({ ...r, count: Number(r.count) })) });
});

collectionsRouter.post('/', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const name = cleanText(req.body?.name, MAX_NAME, 'name', true);
  if (typeof name !== 'string') return bad(res, name.error);
  const description = req.body?.description === undefined ? '' : cleanText(req.body.description, MAX_DESCRIPTION, 'description', false);
  if (typeof description !== 'string') return bad(res, description.error);
  const { rows: existing } = await db.query('SELECT COUNT(*) AS n FROM collections');
  if (Number(existing[0]?.n ?? 0) >= MAX_COLLECTIONS) return bad(res, `There can be at most ${MAX_COLLECTIONS} collections`, 'LIMIT');
  const { rows } = await db.query(
    'INSERT INTO collections (name, description, created_by_oid, created_by_name) VALUES ($1, $2, $3, $4) RETURNING id',
    [name, description, req.user?.oid ?? null, req.user?.name ?? null]
  );
  res.status(201).json(await describe(rows[0].id));
});

collectionsRouter.get('/:id', requireAuth(authConfig, TEAM), async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return notFound(res);
  const c = await describe(req.params.id);
  if (!c) return notFound(res);
  res.json(c);
});

// Rename, describe, delete: the person who made it, or an admin. Adding and removing photos is open to the team.
async function ownedBy(req: any, id: string) {
  const { rows } = await db.query('SELECT id, name, created_by_oid FROM collections WHERE id = $1', [id]);
  const c = rows[0];
  if (!c) return { status: 404 as const };
  if (!isAdmin(req) && c.created_by_oid !== req.user?.oid) return { status: 403 as const };
  return { status: 200 as const, c };
}

collectionsRouter.patch('/:id', requireAuth(authConfig, TEAM), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return notFound(res);
  const body = req.body ?? {};
  const sets: string[] = [];
  const params: unknown[] = [];
  if (body.name !== undefined) {
    const name = cleanText(body.name, MAX_NAME, 'name', true);
    if (typeof name !== 'string') return bad(res, name.error);
    params.push(name);
    sets.push(`name = $${params.length}`);
  }
  if (body.description !== undefined) {
    const d = cleanText(body.description, MAX_DESCRIPTION, 'description', false);
    if (typeof d !== 'string') return bad(res, d.error);
    params.push(d);
    sets.push(`description = $${params.length}`);
  }
  if (body.cover_asset_id !== undefined) {
    if (body.cover_asset_id !== null && !(typeof body.cover_asset_id === 'string' && UUID_RE.test(body.cover_asset_id))) return bad(res, 'cover_asset_id must be a photo id or null');
    params.push(body.cover_asset_id);
    sets.push(`cover_asset_id = $${params.length}`);
  }
  if (!sets.length) return bad(res, 'Send name, description or cover_asset_id');
  const own = await ownedBy(req, req.params.id);
  if (own.status === 404) return notFound(res);
  if (own.status === 403) return res.status(403).json({ code: 'FORBIDDEN', message: 'Only the person who made this collection, or an admin, can change it' });
  params.push(req.params.id);
  await db.query(`UPDATE collections SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length}`, params);
  res.json(await describe(req.params.id));
});

collectionsRouter.delete('/:id', requireAuth(authConfig, TEAM), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return notFound(res);
  const own = await ownedBy(req, req.params.id);
  if (own.status === 404) return notFound(res);
  if (own.status === 403) return res.status(403).json({ code: 'FORBIDDEN', message: 'Only the person who made this collection, or an admin, can delete it' });
  // Links first, in chunks, then the collection row. A failed call can be repeated.
  for (let i = 0; i < 1000; i++) {
    const { rowCount } = await db.query(
      `DELETE FROM collection_assets WHERE collection_id = $1 AND asset_id IN (SELECT asset_id FROM collection_assets WHERE collection_id = $1 LIMIT ${DELETE_CHUNK})`,
      [req.params.id]
    );
    if (!rowCount) break;
  }
  await db.query('DELETE FROM collections WHERE id = $1', [req.params.id]);
  res.status(204).end();
});

function assetIds(body: any): string[] | { error: string } {
  const ids = body?.asset_ids;
  if (!Array.isArray(ids) || !ids.length) return { error: 'asset_ids must be a list of photo ids' };
  if (ids.length > MAX_IDS) return { error: `asset_ids can have at most ${MAX_IDS} items` };
  if (!ids.every((i) => typeof i === 'string' && UUID_RE.test(i))) return { error: 'asset_ids must be photo ids' };
  return [...new Set(ids as string[])];
}

const marks = (n: number, from: number) => Array.from({ length: n }, (_, i) => `$${from + i}`).join(', ');

// Answers per photo, like /assets/bulk: { ok: [ids], failed: [{ id, code }] }.
collectionsRouter.post('/:id/assets', requireAuth(authConfig, TEAM), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return notFound(res);
  const ids = assetIds(req.body);
  if (!Array.isArray(ids)) return bad(res, ids.error);
  const { rows: cr } = await db.query('SELECT id, name FROM collections WHERE id = $1', [req.params.id]);
  if (!cr[0]) return notFound(res);
  const { rows: found } = await db.query(`SELECT id FROM media_assets WHERE status = 'active' AND id IN (${marks(ids.length, 1)})`, ids);
  const live = new Set(found.map((r) => String(r.id)));
  const ok = ids.filter((i) => live.has(i));
  const failed = ids.filter((i) => !live.has(i)).map((id) => ({ id, code: 'NOT_FOUND' }));
  if (ok.length) {
    const params: unknown[] = [req.params.id, req.user?.oid ?? null];
    const values = ok.map((id) => {
      params.push(id);
      return `($1, $${params.length}, $2)`;
    });
    // Already in the collection: nothing changes (and no activity row for it).
    const { rows: had } = await db.query(`SELECT asset_id FROM collection_assets WHERE collection_id = $1 AND asset_id IN (${marks(ok.length, 2)})`, [req.params.id, ...ok]);
    const already = new Set(had.map((r) => String(r.asset_id)));
    await db.query(`INSERT INTO collection_assets (collection_id, asset_id, added_by) VALUES ${values.join(', ')} ON CONFLICT (collection_id, asset_id) DO NOTHING`, params);
    await logActivity(
      actorOf(req),
      ok.filter((i) => !already.has(i)).map((assetId) => ({ assetId, action: 'collection_added' as const, diff: { collection_id: cr[0].id, name: cr[0].name } }))
    ).catch((err) => console.error('collection activity failed', { err: String(err) }));
  }
  res.json({ ok, failed });
});

collectionsRouter.post('/:id/assets/remove', requireAuth(authConfig, TEAM), async (req: any, res) => {
  if (!UUID_RE.test(req.params.id)) return notFound(res);
  const ids = assetIds(req.body);
  if (!Array.isArray(ids)) return bad(res, ids.error);
  const { rows: cr } = await db.query('SELECT id, name FROM collections WHERE id = $1', [req.params.id]);
  if (!cr[0]) return notFound(res);
  const { rows: had } = await db.query(`SELECT asset_id FROM collection_assets WHERE collection_id = $1 AND asset_id IN (${marks(ids.length, 2)})`, [req.params.id, ...ids]);
  const inside = new Set(had.map((r) => String(r.asset_id)));
  const ok = ids.filter((i) => inside.has(i));
  const failed = ids.filter((i) => !inside.has(i)).map((id) => ({ id, code: 'NOT_IN_COLLECTION' }));
  if (ok.length) {
    await db.query(`DELETE FROM collection_assets WHERE collection_id = $1 AND asset_id IN (${marks(ok.length, 2)})`, [req.params.id, ...ok]);
    await logActivity(
      actorOf(req),
      ok.map((assetId) => ({ assetId, action: 'collection_removed' as const, diff: { collection_id: cr[0].id, name: cr[0].name } }))
    ).catch((err) => console.error('collection activity failed', { err: String(err) }));
  }
  res.json({ ok, failed });
});
