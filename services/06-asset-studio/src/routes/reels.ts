import { Router } from 'express';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { MAX_SOURCE_BYTES } from '../reel-args.js';
import { checkAnyReelRequest } from '../reel-beat-request.js';
import { reelKey, reelPosterKey } from '../reel-render.js';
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
  publish: (renderId: string) => Promise<void>;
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
});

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
    if (!checked.ok) return bad(res, checked.status, checked.code, checked.message);
    const { kind, spec } = checked.value;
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
    const { rows } = await d.db.query('INSERT INTO reel_renders (kind, spec, created_by) VALUES ($1, $2, $3) RETURNING *', [kind, JSON.stringify(spec), req.user.oid]);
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
    const n = Number.parseInt(String(req.query.limit ?? '20'), 10);
    const limit = Number.isFinite(n) ? Math.min(Math.max(n, 1), 50) : 20;
    const before = req.query.before === undefined ? null : CURSOR.exec(String(req.query.before));
    if (req.query.before !== undefined && !before) return bad(res, 400, 'BAD_REQUEST', 'before is not a valid cursor');
    // The cursor carries created_at as text from the database: a JS Date would cut it to milliseconds and skip rows.
    const { rows } = await d.db.query(
      `SELECT id, kind, status, error, created_by, created_at, duration_ms, poster_key, created_at::text AS cursor_ts FROM reel_renders
       ${before ? 'WHERE (created_at, id) < ($2::timestamptz, $3::uuid)' : ''} ORDER BY created_at DESC, id DESC LIMIT $1`,
      before ? [limit + 1, before[1], before[2]] : [limit + 1]
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const data = await Promise.all(page.map(async (r: any) => ({
      id: r.id, kind: r.kind, status: r.status, error: r.error, created_by: r.created_by, created_at: r.created_at, duration_ms: r.duration_ms,
      poster_url: r.status === 'complete' && r.poster_key ? await d.sign(d.bucket, r.poster_key, REEL_LINK_SECONDS) : null,
    })));
    res.json({ data, next_cursor: rows.length > limit ? `${last.cursor_ts}_${last.id}` : null });
  }));

  // DELETE /reels/:id: the files first, then the row. A failed file delete leaves the row, so nothing points at a missing file
  // and the call can be repeated. Refused while it renders or while a campaign has it.
  // shortcut: check, then delete, not one transaction. A campaign that attaches this Reel in the same second can slip
  // through, and PUT /campaigns/:id/reel would then fail at Post now (the file is gone). Upgrade if that is ever seen.
  router.delete('/reels/:id', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    const { rows } = await d.db.query('SELECT id, status, updated_at FROM reel_renders WHERE id = $1', [id]);
    const r = rows[0];
    if (!r) return bad(res, 404, 'NOT_FOUND', 'Reel not found');
    if ((r.status === 'pending' || r.status === 'processing') && Date.now() - new Date(r.updated_at).getTime() < STUCK_MS) {
      return bad(res, 409, 'REEL_RENDERING', 'This Reel is still being made. Wait until it finishes, then delete it.');
    }
    const { rows: used } = await d.db.query(
      'SELECT c.name, c.status FROM campaign_reels cr JOIN campaigns c ON c.id = cr.campaign_id WHERE cr.render_id = $1',
      [id]
    );
    if (used.length) {
      return bad(res, 409, 'REEL_IN_USE', `Cannot delete: this Reel is in a campaign (${used.map((u: any) => `${u.name}: ${u.status}`).join(', ')}). Delete or change that campaign first.`);
    }
    try {
      await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: reelKey(id) }));
      await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: reelPosterKey(id) }));
    } catch (err) {
      console.error('studio reel: file delete failed, row kept', { id, err: String(err) });
      return bad(res, 502, 'DELETE_FAILED', 'Could not delete the Reel files. Nothing was removed from the list. Try again.');
    }
    await d.db.query('DELETE FROM reel_renders WHERE id = $1', [id]);
    res.status(204).send();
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
    });
  }));

  return router;
}
