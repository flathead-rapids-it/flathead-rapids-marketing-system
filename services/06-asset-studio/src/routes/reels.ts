import { Router } from 'express';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { MAX_SOURCE_BYTES } from '../reel-args.js';
import { checkAnyReelRequest } from '../reel-beat-request.js';
import { checkLogosActive } from '../reel-overlays-check.js';
import { deleteReelFiles } from '../reel-render.js';
import { audioCopyKey, isMissing, reelPreviewKey } from '../reel-preview.js';
import type { Deps } from './variants.js';

/** Seconds a reel link works. Meta fetches the file and processes it for minutes, so this is longer than a photo link. */
export const REEL_LINK_SECONDS = 3600;

const CURSOR = /^(\d{4}-\d\d-\d\d[ T][0-9:.+\-Z]+)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A render that has not moved for this long is stuck (the render Lambda stops after 15 minutes), so it may be deleted. */
export const STUCK_MS = 20 * 60_000;

export type ReelsDeps = Pick<Deps, 'db' | 'bucket' | 'sign' | 'auth'> & {
  s3: Pick<S3Client, 'send'>;
  /** Asks the render Lambda to start (EventBridge 'studio.reel.requested'). */
  publish: (renderId: string, opts?: { preview?: boolean }) => Promise<void>;
};

const bad = (res: Response, status: number, code: string, message: string) => res.status(status).json({ code, message });

/** The row as the caller sees it: no storage keys. */
const present = (r: any) => ({
  id: r.id,
  kind: r.kind,
  spec: r.spec,
  status: r.status,
  width: r.width,
  height: r.height,
  duration_ms: r.duration_ms,
  size_bytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
  error: r.error,
  created_by: r.created_by,
  created_at: r.created_at,
  updated_at: r.updated_at,
  ...libraryFields(r),
});

const libraryFields = (r: any) => ({
  title: r.title ?? null,
  audio_id: r.audio_id ?? null,
  audio_title: r.audio_title ?? null,
  audio_artist: r.audio_artist ?? null,
  photo_count: r.photo_count ?? null,
  archived_at: r.archived_at ?? null,
});

const TITLE_MAX = 120;
const AUDIO_ID_MAX = 64;
const AUDIO_TEXT_MAX = 200;

type Meta = { title: string | null; audio: { id: string; title: string | null; artist: string | null } | null };
type MetaChecked = { ok: true; value: Meta } | { ok: false; message: string };

const str = (v: unknown, max: number): string | null | undefined =>
  v === undefined || v === null ? null : typeof v === 'string' && v.trim().length <= max ? v.trim() || null : undefined;

/** Checks the optional `meta` of POST /reels: types and sizes only. */
export function checkReelMeta(meta: unknown): MetaChecked {
  if (meta === undefined) return { ok: true, value: { title: null, audio: null } };
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return { ok: false, message: 'meta must be an object' };
  const m = meta as any;
  const title = str(m.title, TITLE_MAX);
  if (title === undefined) return { ok: false, message: `meta.title must be text of at most ${TITLE_MAX} characters` };
  if (m.audio === undefined || m.audio === null) return { ok: true, value: { title, audio: null } };
  if (typeof m.audio !== 'object' || Array.isArray(m.audio)) return { ok: false, message: 'meta.audio must be an object' };
  const id = str(m.audio.id, AUDIO_ID_MAX);
  if (!id) return { ok: false, message: `meta.audio.id must be text of 1 to ${AUDIO_ID_MAX} characters` };
  const at = str(m.audio.title, AUDIO_TEXT_MAX);
  const artist = str(m.audio.artist, AUDIO_TEXT_MAX);
  if (at === undefined || artist === undefined) return { ok: false, message: `meta.audio.title and artist must be text of at most ${AUDIO_TEXT_MAX} characters` };
  return { ok: true, value: { title, audio: { id, title: at, artist } } };
}

export type PostsSummary = {
  published: { facebook: number; instagram: number };
  dry_run: number;
  failed: number;
  unknown: number;
  last_posted_at: string | null;
};

const emptySummary = (): PostsSummary => ({ published: { facebook: 0, instagram: 0 }, dry_run: 0, failed: 0, unknown: 0, last_posted_at: null });

/** Folds grouped rows {render_id, channel, status, n, last_at} into one summary per render id. */
export function summarizePosts(rows: any[]): Map<string, PostsSummary> {
  const out = new Map<string, PostsSummary>();
  for (const r of rows) {
    const s = out.get(r.render_id) ?? emptySummary();
    out.set(r.render_id, s);
    const n = Number(r.n);
    if (r.status === 'published') {
      if (r.channel === 'facebook' || r.channel === 'instagram') s.published[r.channel as 'facebook' | 'instagram'] += n;
      if (r.last_at && (!s.last_posted_at || new Date(r.last_at) > new Date(s.last_posted_at))) s.last_posted_at = r.last_at;
    } else if (r.status === 'dry_run') s.dry_run += n;
    else if (r.status === 'failed') s.failed += n;
    else if (r.status === 'unknown') s.unknown += n;
  }
  return out;
}

const placeholders = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

export function createReelsRouter(d: ReelsDeps): Router {
  const router = Router();
  // Reels are made from photos of children: marketing team and admins only.
  const team = requireAuth(d.auth, 'marketing_manager');

  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
    fn(req, res).catch((err) => {
      console.error('studio reel error', { path: req.path, err: String(err) });
      if (!res.headersSent) bad(res, 500, 'INTERNAL', 'Could not process the Reel');
    });

  // POST /reels: check the request and its sources, save a 'pending' row, start the render. Answers 202; poll GET /reels/:id.
  router.post('/reels', team, wrap(async (req: any, res) => {
    const checked = checkAnyReelRequest(req.body);
    const metaChecked = checkReelMeta(req.body?.meta);
    if (!metaChecked.ok) return bad(res, 400, 'BAD_REQUEST', metaChecked.message);
    const meta = metaChecked.value;
    if (!checked.ok) return bad(res, checked.status, checked.code, checked.message);
    const { kind, spec } = checked.value;
    if (checked.overlays) {
      const logos = await checkLogosActive(checked.overlays, (sql, params) => d.db.query(sql, params));
      if (!logos.ok) return bad(res, 400, 'BAD_OVERLAYS', logos.message);
    }
    if (kind === 'video') {
      const { rows } = await d.db.query("SELECT media_type, size_bytes FROM media_assets WHERE id = $1 AND status = 'active'", [spec.asset_id]);
      if (!rows[0]) return bad(res, 404, 'NOT_FOUND', 'Video not found');
      if (rows[0].media_type !== 'video') return bad(res, 422, 'NOT_A_VIDEO', 'Only videos can be trimmed into a Reel');
      if (Number(rows[0].size_bytes) > MAX_SOURCE_BYTES) return bad(res, 422, 'TOO_LARGE', 'This video is too large to convert here');
    } else {
      for (const id of new Set(spec.photos.map((p) => p.variant_id))) {
        const { rows } = await d.db.query('SELECT asset_id, preset, status FROM asset_variants WHERE id = $1', [id]);
        const v = rows[0];
        if (!v) return bad(res, 404, 'NOT_FOUND', 'Photo post image not found');
        if (v.preset !== 'story' || v.status !== 'complete') return bad(res, 422, 'NOT_STORY', 'Each photo must use its 1080x1920 story post image');
        const { rows: a } = await d.db.query("SELECT id FROM media_assets WHERE id = $1 AND status = 'active'", [v.asset_id]);
        if (!a[0]) return bad(res, 404, 'NOT_FOUND', 'Photo not found');
      }
    }
    const photoCount = kind === 'slideshow' && Array.isArray((spec as any).photos) ? (spec as any).photos.length : null;
    const { rows } = await d.db.query(
      'INSERT INTO reel_renders (kind, spec, created_by, title, audio_id, audio_title, audio_artist, photo_count) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
      [kind, JSON.stringify(spec), req.user.oid, meta.title, meta.audio?.id ?? null, meta.audio?.title ?? null, meta.audio?.artist ?? null, photoCount]
    );
    const row = rows[0];
    try {
      await d.publish(row.id);
    } catch (err) {
      console.error('studio reel: could not start render', { id: row.id, err: String(err) });
      await d.db.query("UPDATE reel_renders SET status = 'failed', error = $2, updated_at = NOW() WHERE id = $1", [row.id, 'Could not start the render']);
      return bad(res, 502, 'START_FAILED', 'Could not start the render, try again');
    }
    res.status(202).json({ data: present(row) });
  }));

  // GET /reels?limit=20&before=<next_cursor>: newest first. A short summary of each render: no spec, no storage keys.
  // poster_url is a one-hour link, set for a finished render that has a poster. next_cursor is null on the last page.
  router.get('/reels', team, wrap(async (req, res) => {
    const n = Number.parseInt(String(req.query.limit ?? (req.query.ids !== undefined ? '50' : '20')), 10);
    const limit = Number.isFinite(n) ? Math.min(Math.max(n, 1), 50) : (req.query.ids !== undefined ? 50 : 20);
    const before = req.query.before === undefined ? null : CURSOR.exec(String(req.query.before));
    if (req.query.before !== undefined && !before) return bad(res, 400, 'BAD_REQUEST', 'before is not a valid cursor');
    // Optional filters, all ANDed: ids (comma list, up to 50), q (title contains), status, archived (1 = hidden only, 0 = shown only).
    const params: unknown[] = [limit + 1];
    // L6: the clean and canvas renders the creative jobs make for ads are not Reels a person made: they stay out of the list.
    const where: string[] = ["created_by NOT LIKE 'system:creative-%'"];
    if (before) { params.push(before[1], before[2]); where.push('(created_at, id) < ($2::timestamptz, $3::uuid)'); }
    const one = (v: unknown) => (typeof v === 'string' ? v : undefined);
    if (req.query.ids !== undefined) {
      const ids = (one(req.query.ids) ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      if (!ids.length || ids.length > 50 || ids.some((x) => !UUID.test(x))) return bad(res, 400, 'BAD_REQUEST', 'ids must be 1 to 50 Reel ids, separated by commas');
      params.push(ids); where.push(`id = ANY($${params.length}::uuid[])`);
    }
    if (req.query.q !== undefined) {
      const q = (one(req.query.q) ?? '').trim();
      if (q.length > 100) return bad(res, 400, 'BAD_REQUEST', 'q is over 100 characters');
      if (q) { params.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`); where.push(`title ILIKE $${params.length}`); }
    }
    if (req.query.status !== undefined) {
      const st = one(req.query.status) ?? '';
      if (!['pending', 'processing', 'complete', 'failed'].includes(st)) return bad(res, 400, 'BAD_REQUEST', 'status must be pending, processing, complete or failed');
      params.push(st); where.push(`status = $${params.length}`);
    }
    if (req.query.archived !== undefined) {
      if (req.query.archived !== '0' && req.query.archived !== '1') return bad(res, 400, 'BAD_REQUEST', 'archived must be 0 or 1');
      where.push(req.query.archived === '1' ? 'archived_at IS NOT NULL' : 'archived_at IS NULL');
    }
    // The cursor carries created_at as text from the database: a JS Date would cut it to milliseconds and skip rows.
    const { rows } = await d.db.query(
      `SELECT id, kind, status, error, created_by, created_at, duration_ms, poster_key, title, audio_id, audio_title, audio_artist, photo_count, archived_at,
              (SELECT COUNT(*) FROM media_item_reels m WHERE m.render_id = reel_renders.id)::int AS used_in, created_at::text AS cursor_ts FROM reel_renders
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT $1`,
      params
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    // One grouped query for the whole page: posts of every campaign that uses one of these Reels.
    const { rows: postRows } = page.length
      ? await d.db.query(
          `SELECT mr.render_id, pp.channel, pp.status, COUNT(*) AS n, MAX(pp.published_at) AS last_at
           FROM media_item_reels mr JOIN published_posts pp ON pp.post_id = mr.item_id
           WHERE mr.render_id IN (${placeholders(page.length)}) GROUP BY mr.render_id, pp.channel, pp.status`,
          page.map((r: any) => r.id)
        )
      : { rows: [] };
    const sums = summarizePosts(postRows);
    const data = await Promise.all(page.map(async (r: any) => ({
      id: r.id, kind: r.kind, status: r.status, error: r.error, created_by: r.created_by, created_at: r.created_at, duration_ms: r.duration_ms,
      ...libraryFields(r),
      used_in: Number(r.used_in ?? 0),
      posts: sums.get(r.id) ?? emptySummary(),
      poster_url: r.status === 'complete' && r.poster_key ? await d.sign(d.bucket, r.poster_key, REEL_LINK_SECONDS) : null,
    })));
    res.json({ data, next_cursor: rows.length > limit ? `${last.cursor_ts}_${last.id}` : null });
  }));

  // PATCH /reels/:id {title?, archived?}: rename, hide (archived: true) or show again. Hiding keeps the row and the files.
  router.patch('/reels/:id', team, wrap(async (req: any, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return bad(res, 400, 'BAD_REQUEST', 'Send a JSON object');
    const sets: string[] = [];
    const params: unknown[] = [id];
    if (body.title !== undefined) {
      const t = str(body.title, TITLE_MAX);
      if (t === undefined) return bad(res, 400, 'BAD_REQUEST', `title must be text of at most ${TITLE_MAX} characters, or null`);
      params.push(t);
      sets.push(`title = $${params.length}`);
    }
    if (body.archived !== undefined) {
      if (typeof body.archived !== 'boolean') return bad(res, 400, 'BAD_REQUEST', 'archived must be true or false');
      sets.push(body.archived ? 'archived_at = COALESCE(archived_at, NOW())' : 'archived_at = NULL');
    }
    if (!sets.length) return bad(res, 400, 'BAD_REQUEST', 'Send title or archived');
    const { rows } = await d.db.query(`UPDATE reel_renders SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, params);
    if (!rows[0]) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    res.json({ data: present(rows[0]) });
  }));

  // GET /reels/:id/usage: the campaigns that use this Reel and their posts, newest first. No storage keys.
  // shortcut: newest 200 posts, no paging. A Reel posted that often needs a cursor.
  router.get('/reels/:id/usage', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows: found } = await d.db.query('SELECT id FROM reel_renders WHERE id = $1', [id]);
    if (!found[0]) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows: campaigns } = await d.db.query(
      `SELECT o.id, o.name, i.state AS status, i.created_at FROM media_item_reels mr JOIN media_items i ON i.id = mr.item_id JOIN objectives o ON o.id = i.objective_id
        WHERE mr.render_id = $1 ORDER BY i.created_at DESC LIMIT 100`,
      [id]
    );
    const { rows: posts } = campaigns.length
      ? await d.db.query(
          `SELECT id, campaign_id, channel, status, channel_post_id, permalink, error, caption, published_at, created_at FROM published_posts
           WHERE campaign_id IN (${placeholders(campaigns.length)}) ORDER BY created_at DESC LIMIT 200`,
          campaigns.map((c: any) => c.id)
        )
      : { rows: [] };
    res.json({
      data: {
        campaigns: campaigns.map((c: any) => ({ id: c.id, name: c.name, status: c.status, created_at: c.created_at })),
        posts: posts.map((p: any) => ({
          id: p.id, campaign_id: p.campaign_id, channel: p.channel, status: p.status, channel_post_id: p.channel_post_id ?? null,
          permalink: p.permalink ?? null, error: p.error ?? null, caption: p.caption, published_at: p.published_at ?? null, created_at: p.created_at,
        })),
      },
    });
  }));

  // DELETE /reels/:id: the files first, then the row. A failed file delete leaves the row, so nothing points at a missing file
  // and the call can be repeated. Refused while it renders or while a campaign has it.
  // shortcut: check, then delete, not one transaction. A campaign that attaches this Reel in the same second can slip
  // through, and PUT /campaigns/:id/reel would then fail at Post now (the file is gone). Upgrade if that is ever seen.
  router.delete('/reels/:id', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows } = await d.db.query('SELECT id, status, updated_at, audio_id FROM reel_renders WHERE id = $1', [id]);
    const r = rows[0];
    if (!r) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    if ((r.status === 'pending' || r.status === 'processing') && Date.now() - new Date(r.updated_at).getTime() < STUCK_MS) {
      return bad(res, 409, 'REEL_RENDERING', 'This Reel is still being made. Wait until it finishes, then delete it.');
    }
    const { rows: used } = await d.db.query(
      `SELECT o.name, i.state AS status FROM media_item_reels mr JOIN media_items i ON i.id = mr.item_id JOIN objectives o ON o.id = i.objective_id WHERE mr.render_id = $1`,
      [id]
    );
    if (used.length) {
      return bad(res, 409, 'REEL_IN_USE', `Cannot delete: this Reel is in a campaign (${used.map((u: any) => `${u.name}: ${u.status}`).join(', ')}). Delete or change that campaign first.`);
    }
    try {
      await deleteReelFiles(d, id, r.audio_id ?? null);
    } catch (err) {
      console.error('studio reel: file delete failed, row kept', { id, err: String(err) });
      return bad(res, 502, 'DELETE_FAILED', 'Could not delete the Reel files. Nothing was removed from the list. Try again.');
    }
    await d.db.query('DELETE FROM reel_renders WHERE id = $1', [id]);
    res.status(204).send();
  }));

  const exists = async (key: string) => {
    try {
      await d.s3.send(new HeadObjectCommand({ Bucket: d.bucket, Key: key }));
      return true;
    } catch (err) {
      if (isMissing(err)) return false; // shortcut: without s3:ListBucket a missing key reads as 403, so 403 means "not there" here
      throw err;
    }
  };

  // POST /reels/:id/preview: (re)build the single-file preview with music from our stored copy of the track. Answers 202; poll preview-url.
  router.post('/reels/:id/preview', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows } = await d.db.query('SELECT status, audio_id FROM reel_renders WHERE id = $1', [id]);
    const r = rows[0];
    if (!r) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    if (r.status !== 'complete') return bad(res, 409, 'NOT_COMPLETE', 'Reel is not complete');
    if (!r.audio_id) return bad(res, 422, 'NO_TRACK', 'This Reel has no music track');
    if (!(await exists(audioCopyKey(r.audio_id)))) return bad(res, 422, 'NO_TRACK_COPY', 'The track copy is not stored yet');
    try {
      await d.publish(id, { preview: true });
    } catch (err) {
      console.error('studio reel: could not start preview', { id, err: String(err) });
      return bad(res, 502, 'START_FAILED', 'Could not start the preview, try again');
    }
    res.status(202).json({ data: { id, status: 'pending' } });
  }));

  // GET /reels/:id/preview-url: a one-hour link to the preview with music, or 404 NO_PREVIEW when there is none (yet).
  router.get('/reels/:id/preview-url', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows } = await d.db.query('SELECT status FROM reel_renders WHERE id = $1', [id]);
    if (!rows[0]) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    if (rows[0].status !== 'complete' || !(await exists(reelPreviewKey(id)))) return bad(res, 404, 'NO_PREVIEW', 'No preview with music yet');
    res.json({ url: await d.sign(d.bucket, reelPreviewKey(id), REEL_LINK_SECONDS), expires_in: REEL_LINK_SECONDS, mime_type: 'video/mp4' });
  }));

  // GET /reels/:id
  router.get('/reels/:id', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows } = await d.db.query('SELECT * FROM reel_renders WHERE id = $1', [id]);
    if (!rows[0]) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    res.json({ data: present(rows[0]) });
  }));

  // GET /reels/:id/view-url: a link that needs no login (Meta and the portal player fetch it).
  router.get('/reels/:id/view-url', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows } = await d.db.query('SELECT * FROM reel_renders WHERE id = $1', [id]);
    const r = rows[0];
    if (!r) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    if (r.status !== 'complete') return bad(res, 409, 'NOT_COMPLETE', 'Reel is not complete');
    res.json({
      url: await d.sign(d.bucket, r.storage_key, REEL_LINK_SECONDS),
      poster_url: r.poster_key ? await d.sign(d.bucket, r.poster_key, REEL_LINK_SECONDS) : null,
      storage_key: r.storage_key,
      expires_in: REEL_LINK_SECONDS,
      width: r.width,
      height: r.height,
      duration_ms: r.duration_ms,
      mime_type: 'video/mp4',
      // The track the render was made for. The Planner copies it onto a post when none is chosen there.
      audio_id: r.audio_id ?? null,
      audio_title: r.audio_title ?? null,
      audio_artist: r.audio_artist ?? null,
    });
  }));

  return router;
}
