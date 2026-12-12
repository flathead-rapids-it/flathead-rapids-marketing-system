import { Router } from 'express';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import type { Deps } from './variants.js';

/** Seconds a cover picture link works. */
export const DRAFT_LINK_SECONDS = 900;
/** Most drafts one list call returns. shortcut: no paging; a club makes a few drafts a week. Add a cursor past ~200. */
export const DRAFT_LIST_LIMIT = 200;
/** Biggest draft body kept (JSON text). A draft of 30 photos is about 60 KB. */
export const DRAFT_MAX_BYTES = 900_000;

const UUID_OK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The ID the Reel maker makes: 8 letters and digits. Same rule as the portal's validDraftId. */
export const DRAFT_ID = /^[a-z0-9]{8}$/;
const STEPS = ['music', 'media', 'timing', 'render'];
const bad = (res: Response, status: number, code: string, message: string) => res.status(status).json({ code, message });

/**
 * Reel drafts kept on the server, so the Reel maker's picks show on every phone and computer.
 *   GET    /reel-drafts        newest first: id, title, step, photo count, cover picture link, times
 *   GET    /reel-drafts/:id    one draft: the whole maker state
 *   PUT    /reel-drafts/:id    {state} make or replace a draft
 *   DELETE /reel-drafts/:id    remove it (204, also when it is already gone)
 */
export function createReelDraftsRouter(d: Pick<Deps, 'db' | 'bucket' | 'sign' | 'auth'>): Router {
  const router = Router();
  const team = requireAuth(d.auth, 'marketing_manager');

  // A browser preflight carries no sign-in: answer it before any auth, so it can never be a 401.
  router.options(['/reel-drafts', '/reel-drafts/:id'], (_req, res) => res.sendStatus(204));

  const wrap = (fn: (req: any, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
    fn(req, res).catch((err) => {
      console.error('studio reel drafts error', { path: req.path, err: String(err) });
      if (!res.headersSent) bad(res, 500, 'INTERNAL', 'Could not reach the drafts');
    });

  router.get('/reel-drafts', team, wrap(async (_req, res) => {
    const { rows } = await d.db.query(
      `SELECT r.id, r.title, r.step, r.photo_count, r.made_id, r.created_at, r.updated_at, r.cover_asset_id, t.storage_key AS thumb_key
         FROM reel_drafts r LEFT JOIN asset_thumbs t ON t.asset_id = r.cover_asset_id
        ORDER BY r.updated_at DESC LIMIT ${DRAFT_LIST_LIMIT}`
    );
    const data = await Promise.all(rows.map(async (r: any) => ({
      id: r.id, title: r.title, step: r.step, photo_count: r.photo_count, made_id: r.made_id, created_at: r.created_at, updated_at: r.updated_at,
      cover_url: r.thumb_key ? await d.sign(d.bucket, r.thumb_key, DRAFT_LINK_SECONDS) : null,
    })));
    res.json({ data });
  }));

  router.get('/reel-drafts/:id', team, wrap(async (req, res) => {
    if (!DRAFT_ID.test(req.params.id)) return bad(res, 404, 'NOT_FOUND', 'Draft not found');
    const { rows } = await d.db.query('SELECT id, state, updated_at FROM reel_drafts WHERE id = $1', [req.params.id]);
    if (!rows[0]) return bad(res, 404, 'NOT_FOUND', 'Draft not found');
    res.json({ data: { id: rows[0].id, state: rows[0].state, updated_at: rows[0].updated_at } });
  }));

  router.put('/reel-drafts/:id', team, wrap(async (req, res) => {
    const id = req.params.id;
    if (!DRAFT_ID.test(id)) return bad(res, 400, 'BAD_REQUEST', 'Draft IDs are 8 letters and digits');
    const s = req.body?.state;
    const ok = s && typeof s === 'object' && !Array.isArray(s) && s.v === 1 && STEPS.includes(s.step) && Array.isArray(s.photos) && Array.isArray(s.pickedPhotos) && Array.isArray(s.pickedVideo);
    if (!ok) return bad(res, 400, 'BAD_REQUEST', 'state is not a Reel draft');
    const text = JSON.stringify(s);
    if (text.length > DRAFT_MAX_BYTES) return bad(res, 413, 'TOO_LARGE', 'This draft is too big to keep');
    const cover = [s.pickedPhotos[0]?.id, s.pickedVideo[0]?.id].find((x) => typeof x === 'string' && UUID_OK.test(x)) ?? null;
    const title = typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 200) : null;
    const made = typeof s.madeId === 'string' && UUID_OK.test(s.madeId) ? s.madeId : null;
    const count = s.kind === 'video' ? s.pickedVideo.length : s.pickedPhotos.length;
    await d.db.query(
      `INSERT INTO reel_drafts (id, state, title, step, photo_count, cover_asset_id, made_id, created_by)
       VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET state = $2::jsonb, title = $3, step = $4, photo_count = $5, cover_asset_id = $6, made_id = $7, updated_at = NOW()`,
      [id, text, title, s.step, count, cover, made, req.user?.oid ?? 'unknown']
    );
    res.json({ data: { id } });
  }));

  router.delete('/reel-drafts/:id', team, wrap(async (req, res) => {
    if (!DRAFT_ID.test(req.params.id)) return bad(res, 404, 'NOT_FOUND', 'Draft not found');
    await d.db.query('DELETE FROM reel_drafts WHERE id = $1', [req.params.id]);
    res.status(204).send();
  }));

  return router;
}
