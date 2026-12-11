import { randomInt } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { requireAuth } from '@frys/auth-middleware';
import { PICK_MOOD_NAMES, pick, type PickMood } from '@frys/reel-plan';
import { loadPhotoInfo, loadPool } from '../picker-data.js';
import type { Deps } from './variants.js';

/** Seconds a photo link works. Short: these are photos of children. */
export const PICK_LINK_SECONDS = 900;
export const MAX_PICK = 30;
export const DEFAULT_PICK = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (res: Response, code: string, message: string) => res.status(400).json({ code, message });
const isDate = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

/**
 * POST /reels/pick: suggests an ordered set of photos for a Reel mood. It only suggests; a person approves the set.
 * Body: { mood: 'hype'|'joyful'|'calm', count?: 1..30 (default 10), from?: date, to?: date, seed_asset_id?: uuid, seed?: 0..4294967295, avoid?: photo ids }.
 * Each answer is a fresh draw among photos that score near the top (the `seed` is returned, send it back to get the same set).
 * `avoid` lists photos shown recently; they lose points so the next set moves on.
 * Marketing team and admins only. The answer never holds a face id, a name or a face picture (plan R2).
 */
export function createPickerRouter(d: Deps): Router {
  const router = Router();
  const team = requireAuth(d.auth, 'marketing_manager');

  // A browser preflight carries no sign-in: answer it before any auth, so it can never be a 401.
  router.options('/reels/pick', (_req, res) => res.sendStatus(204));

  router.post('/reels/pick', team, (req: Request, res: Response) => {
    const b = req.body ?? {};
    if (!PICK_MOOD_NAMES.includes(b.mood)) return bad(res, 'BAD_MOOD', `mood must be one of ${PICK_MOOD_NAMES.join(', ')}`);
    const count = b.count === undefined ? DEFAULT_PICK : b.count;
    if (!Number.isInteger(count) || count < 1 || count > MAX_PICK) return bad(res, 'BAD_COUNT', `count must be a whole number from 1 to ${MAX_PICK}`);
    if (b.from !== undefined && !isDate(b.from)) return bad(res, 'BAD_DATE', 'from must be a date');
    if (b.to !== undefined && !isDate(b.to)) return bad(res, 'BAD_DATE', 'to must be a date');
    if (b.seed_asset_id !== undefined && !(typeof b.seed_asset_id === 'string' && UUID.test(b.seed_asset_id))) return bad(res, 'BAD_SEED', 'seed_asset_id must be a photo id');
    if (b.seed !== undefined && !(Number.isInteger(b.seed) && b.seed >= 0 && b.seed <= 0xffffffff)) return bad(res, 'BAD_SEED', 'seed must be a whole number from 0 to 4294967295');
    if (b.avoid !== undefined && !(Array.isArray(b.avoid) && b.avoid.length <= 200 && b.avoid.every((x: unknown) => typeof x === 'string' && UUID.test(x)))) return bad(res, 'BAD_AVOID', 'avoid must be a list of up to 200 photo ids');
    // No seed asked for: draw one, so each press differs. It is sent back so a set can be reproduced.
    const seed: number = b.seed ?? randomInt(0, 0xffffffff);

    return (async () => {
      const pool = await loadPool(d, { from: b.from, to: b.to });
      const r = pick({ mood: b.mood as PickMood, count, candidates: pool.candidates, seed_id: b.seed_asset_id, seed, avoid: b.avoid });
      const info = await loadPhotoInfo(d, r.picks.map((p) => p.id));
      const picks = await Promise.all(
        r.picks.map(async (p) => {
          const i = info.get(p.id);
          return { asset_id: p.id, role: p.role, score: p.score, shot: p.shot, reasons: p.reasons, name: i?.name ?? null, thumb_url: i ? await d.sign(d.bucket, i.key, PICK_LINK_SECONDS) : null };
        })
      );
      const dropped = { ...r.dropped, ...(pool.no_features ? { no_features: pool.no_features } : {}) };
      res.json({ data: { mood: r.mood, count, picks, pool_size: pool.candidates.length + pool.no_features, dropped, warnings: r.warnings, seed } });
    })().catch((err) => {
      console.error('studio picker error', { err: String(err) }); // no photo ids, no face ids in logs
      if (!res.headersSent) res.status(500).json({ code: 'INTERNAL', message: 'Could not suggest photos' });
    });
  });

  return router;
}
