// Hidden duplicate photos (duplicate photo plan, PR 4). The Asset Studio decides which copy is hidden and writes asset_dup_links.
// The catalog only reads those rows to leave hidden copies out of lists, and lets a person bring one back (Undo) or hide it again.
// Nothing is deleted. A hidden copy keeps its file, tags, consent links and place in old Reels. It opens by id as before.
import { Router } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { db } from './db/client.js';
import { actorOf, logActivity } from './activity.js';
import { TEAM, UUID_RE, authConfig, withThumbs } from './shared.js';

/** SQL condition: this row is not a hidden duplicate. `col` is the asset id column of the query. */
export const notHiddenDuplicate = (col = 'media_assets.id') =>
  `NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = ${col} AND dl.state = 'hidden')`;

/** SQL condition: this row has hidden copies under it. */
export const hasHiddenCopies = (col = 'media_assets.id') =>
  `EXISTS (SELECT 1 FROM asset_dup_links dk WHERE dk.keeper_id = ${col} AND dk.state = 'hidden')`;

/** SQL condition: this row is itself a hidden copy. */
export const isHiddenDuplicate = (col = 'media_assets.id') =>
  `EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = ${col} AND dl.state = 'hidden')`;

/**
 * Adds dup_copies (hidden copies under this photo), dup_total (hidden and brought-back copies, so the panel can still offer "Hide again"),
 * dup_of (the photo that stays visible, when this one has a duplicate link) and dup_state ('hidden' or 'undone' for that link).
 * Never fails the request: before the migration or grants, every photo simply has no duplicates.
 */
export async function withDuplicateInfo<T extends { id?: string }>(rows: T[]): Promise<(T & { dup_copies: number; dup_total: number; dup_of: string | null; dup_state: 'hidden' | 'undone' | null })[]> {
  const copies = new Map<string, { hidden: number; total: number }>();
  const of = new Map<string, { keeper: string; state: 'hidden' | 'undone' }>();
  const ids = rows.map((r) => r.id).filter((x): x is string => !!x);
  if (ids.length) {
    try {
      const marks = ids.map((_, i) => `$${i + 1}`).join(', ');
      const { rows: k } = await db.query(
        `SELECT keeper_id, COUNT(*) AS total, SUM(CASE WHEN state = 'hidden' THEN 1 ELSE 0 END) AS hidden FROM asset_dup_links WHERE keeper_id IN (${marks}) GROUP BY keeper_id`,
        ids
      );
      for (const r of k) copies.set(String(r.keeper_id), { hidden: Number(r.hidden), total: Number(r.total) });
      const { rows: h } = await db.query(`SELECT asset_id, keeper_id, state FROM asset_dup_links WHERE asset_id IN (${marks})`, ids);
      for (const r of h) of.set(String(r.asset_id), { keeper: String(r.keeper_id), state: r.state === 'undone' ? 'undone' : 'hidden' });
    } catch (err) {
      console.error('catalog duplicate lookup failed', { err: String(err) });
    }
  }
  return rows.map((r) => {
    const c = r.id ? copies.get(r.id) : undefined;
    const o = r.id ? of.get(r.id) : undefined;
    return { ...r, dup_copies: c?.hidden ?? 0, dup_total: c?.total ?? 0, dup_of: o?.keeper ?? null, dup_state: o?.state ?? null };
  });
}

/**
 * A photo that is deleted (or deleted forever) can no longer stand in for its hidden copies, so they must not stay hidden:
 * the whole picture would vanish from the Library. They are brought back (state 'undone', same as the Undo button). Hide again is still possible.
 * Throws on a database error: the caller must stop, so a delete never leaves copies invisible.
 */
export async function bringBackCopiesOf(keeperId: string, actorOid: string | null): Promise<string[]> {
  const { rows } = await db.query(
    `UPDATE asset_dup_links SET state = 'undone', undone_at = NOW(), undone_by = $2 WHERE keeper_id = $1 AND state = 'hidden' RETURNING asset_id`,
    [keeperId, actorOid]
  );
  return rows.map((r: any) => String(r.asset_id));
}

export const duplicatesRouter = Router({ mergeParams: true });

const COPY_COLUMNS = 'a.id, a.media_type, a.storage_key, a.original_name, a.mime_type, a.size_bytes, a.title, a.captured_at, a.created_at, a.status';

/**
 * GET /assets/:id/duplicates
 *   hidden_copies: copies hidden under this photo (and brought back ones), with why
 *   hidden_under:  when this photo is a hidden copy (or was brought back), the photo that stays visible
 */
duplicatesRouter.get('/', requireAuth(authConfig, TEAM), async (req: any, res) => {
  const id = req.params.id;
  if (!UUID_RE.test(id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  const { rows: copies } = await db.query(
    `SELECT l.asset_id, l.kind, l.state, l.reason, l.phash_distance, l.created_at, ${COPY_COLUMNS}
       FROM asset_dup_links l JOIN media_assets a ON a.id = l.asset_id
      WHERE l.keeper_id = $1 AND a.status = 'active' ORDER BY l.created_at, l.asset_id LIMIT 50`,
    [id]
  );
  const { rows: up } = await db.query(
    `SELECT l.asset_id, l.keeper_id, l.kind, l.state, l.reason, l.created_at, ${COPY_COLUMNS}
       FROM asset_dup_links l JOIN media_assets a ON a.id = l.keeper_id WHERE l.asset_id = $1`,
    [id]
  );
  const shape = (r: any) => ({ id: r.id, kind: r.kind, state: r.state, reason: r.reason, name: r.title ?? r.original_name, size_bytes: Number(r.size_bytes), captured_at: r.captured_at, created_at: r.created_at });
  const thumbs = await withThumbs([...copies, ...up]);
  const thumbOf = (aid: string) => thumbs.find((t) => t.id === aid)?.thumb_url ?? thumbs.find((t) => t.id === aid)?.view_url ?? null;
  res.json({
    hidden_copies: copies.map((r) => ({ ...shape(r), thumb_url: thumbOf(r.id) })),
    hidden_under: up[0] ? { ...shape(up[0]), thumb_url: thumbOf(up[0].id), state: up[0].state } : null,
  });
});

// Undo: bring a hidden copy back into the Library. Hide again: put it back. Both are one click, both are logged, neither touches a file.
async function setState(req: any, res: any, from: 'hidden' | 'undone', to: 'hidden' | 'undone') {
  const id = req.params.id;
  if (!UUID_RE.test(id)) return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found' });
  const actor = actorOf(req);
  const { rows } =
    to === 'undone'
      ? await db.query(
          `UPDATE asset_dup_links SET state = 'undone', undone_at = NOW(), undone_by = $2 WHERE asset_id = $1 AND state = 'hidden' RETURNING asset_id, keeper_id, kind, reason`,
          [id, actor.oid || null]
        )
      : await db.query(`UPDATE asset_dup_links SET state = 'hidden', undone_at = NULL, undone_by = NULL WHERE asset_id = $1 AND state = 'undone' AND EXISTS (SELECT 1 FROM media_assets k WHERE k.id = asset_dup_links.keeper_id AND k.status = 'active') RETURNING asset_id, keeper_id, kind, reason`, [id]);
  if (!rows[0]) {
    return res.status(409).json({ code: 'NOT_' + from.toUpperCase(), message: from === 'hidden' ? 'This photo is not hidden as a duplicate.' : 'This photo was not brought back.' });
  }
  try {
    await logActivity(actor, [{ assetId: id, action: to === 'undone' ? 'duplicate_undone' : 'duplicate_hidden_again', diff: { keeper_id: rows[0].keeper_id, kind: rows[0].kind, reason: rows[0].reason } }]);
  } catch (err) {
    console.error('catalog duplicate activity failed', { id, err: String(err) });
  }
  res.json({ asset_id: id, state: to });
}

duplicatesRouter.post('/undo', requireAuth(authConfig, TEAM), (req, res) => setState(req, res, 'hidden', 'undone'));
duplicatesRouter.post('/hide-again', requireAuth(authConfig, TEAM), (req, res) => setState(req, res, 'undone', 'hidden'));
