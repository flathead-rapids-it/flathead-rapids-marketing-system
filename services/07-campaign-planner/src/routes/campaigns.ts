import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAuth, type AuthUser } from '@frys/auth-middleware';
import type { Db } from '@frys/db';
import type { PublisherClient, StudioClient } from '../clients.js';
import { parseInput, OBJECTIVES, STATUSES, CHANNELS } from '../validate.js';
import { registerPostNow } from './post-now.js';
import { registerSchedule } from './schedule.js';
import { registerLifecycle } from './lifecycle.js';
import { registerReel } from './reel.js';
import { registerPosts } from './posts.js';
import { registerPostSchedule } from './post-schedule.js';
import { dropPostsOf, incompleteReasons, mirrorLegacyPost, readPosts } from '../posts.js';
import { hasContent, isReel, reelFields } from '../reel.js';
import type { SchedulerPort } from '../scheduler.js';

export interface Deps {
  db: Pick<Db, 'query'>;
  studio: StudioClient;
  publisher: PublisherClient;
  authConfig: { tenantId: string; clientId: string };
  /** The timer service. Unset: schedule routes answer 503. */
  scheduler?: SchedulerPort;
}

const MAX_LIMIT = 100;
// Same limits the Publisher checks at post time.
const IG_MIN_RATIO = 0.8;
const IG_MAX_RATIO = 1.91;
/** A message when the size is outside Instagram's range, else undefined. A size that is unknown passes. */
export function instagramRatioProblem(width?: number, height?: number): string | undefined {
  if (!width || !height) return undefined;
  const ratio = width / height;
  if (ratio >= IG_MIN_RATIO && ratio <= IG_MAX_RATIO) return undefined;
  return `Instagram feed photos need a ratio from 4:5 to 1.91:1. This image is ${width}x${height} (${ratio.toFixed(2)}). Tall 9:16 images are for Reels and Stories, which this system cannot post yet. Pick another size or remove Instagram.`;
}
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Dates and numbers come back as text and numbers, not Date objects and strings.
export const COLS = `id, name, objective, status, media_type, budget_total::float8 AS budget_total,
  budget_spent::float8 AS budget_spent, flight_start::text AS flight_start, flight_end::text AS flight_end,
  target_audience, goal_metric, goal_value::float8 AS goal_value, caption, targets, post_kind, created_by, approved_by,
  rejected_reason, publish_attempts, publish_state, publish_result, posted_at, created_at, updated_at`;

export const isManager = (u: AuthUser) => u.roles.includes('marketing_manager') || u.roles.includes('admin');

export type AuthedRequest = Request & { user: AuthUser };
type Handler = (req: AuthedRequest, res: Response) => Promise<unknown>;
export const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) =>
  fn(req as AuthedRequest, res).catch((err) => {
    // Log the message only: errors from the database client can carry connection details.
    console.error('campaign-planner error', { path: req.path, err: String((err as Error)?.message ?? err) });
    if (!res.headersSent) res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
    else next(err);
  });

export const bad = (res: Response, message: string) => res.status(400).json({ code: 'BAD_REQUEST', message });
export const notFound = (res: Response) => res.status(404).json({ code: 'NOT_FOUND', message: 'Campaign not found' });
export const wrongState = (res: Response, status: string, what: string) =>
  res.status(409).json({ code: 'INVALID_STATE', message: `Campaign is ${status}; ${what}` });

export function createCampaignsRouter(deps: Deps): Router {
  const { db, studio, authConfig } = deps;
  const router = Router();

  // A browser preflight carries no sign-in. API Gateway adds the CORS headers; this only has to answer 2xx before auth.
  router.use((req, res, next) => (req.method === 'OPTIONS' ? res.sendStatus(204) : next()));

  // Volunteers may read. Campaigns are made and changed by marketing_manager or admin only: Asset Studio
  // is manager-only too, so a volunteer could never attach an image. A guest (no known role) may not read.
  const auth = requireAuth(authConfig);
  const team = (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user as AuthUser | undefined;
    if (!user || !user.roles.some((r) => ['volunteer', 'marketing_manager', 'admin'].includes(r))) {
      return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    }
    next();
  };
  // Approve, reject and post-now: marketing_manager or admin only.
  const managers = (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user as AuthUser | undefined;
    if (!user || !isManager(user)) return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    next();
  };
  const asTeam = [auth, team];
  const asManager = [auth, managers];

  /** A volunteer sees only their own campaigns. Managers and admins see all. */
  const scope = (user: AuthUser, params: unknown[]): string => {
    if (isManager(user)) return '';
    params.push(user.oid);
    return ` AND created_by = $${params.length}`;
  };

  async function load(id: string, user: AuthUser) {
    if (!UUID_RE.test(id)) return null;
    const params: unknown[] = [id];
    const { rows } = await db.query(`SELECT ${COLS} FROM campaigns WHERE id = $1${scope(user, params)}`, params);
    return rows[0] ?? null;
  }

  /** A guarded UPDATE matched nothing: say why. */
  async function whyNot(res: Response, id: string, user: AuthUser, what: string) {
    const c = await load(id, user);
    return c ? wrongState(res, c.status, what) : notFound(res);
  }

  const audit = (campaignId: string, action: string, actor: string, reason?: string) =>
    db.query('INSERT INTO campaign_approvals (campaign_id, action, actor, reason) VALUES ($1, $2, $3, $4)', [
      campaignId,
      action,
      actor,
      reason ?? null,
    ]);

  // ---- campaigns --------------------------------------------------------------------------

  router.post('/', ...asManager, h(async (req, res) => {
    const parsed = parseInput(req.body, false);
    if ('error' in parsed) return bad(res, parsed.error);
    const v = parsed.values;
    if ((v.flight_start as string) > (v.flight_end as string)) return bad(res, 'flight_end must not be before flight_start');
    const cols = Object.keys(v);
    const { rows } = await db.query(
      `INSERT INTO campaigns (${cols.join(', ')}, created_by)
       VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}, $${cols.length + 1})
       RETURNING ${COLS}`,
      [...Object.values(v), req.user.oid]
    );
    await mirrorLegacyPost(db, rows[0].id);
    return res.status(201).json(rows[0]);
  }));

  router.get('/', ...asTeam, h(async (req, res) => {
    const { status, objective, limit = '20', offset = '0' } = req.query as Record<string, string>;
    if (status !== undefined && !STATUSES.includes(status)) return bad(res, 'status is not valid');
    if (objective !== undefined && !OBJECTIVES.includes(objective)) return bad(res, 'objective is not valid');
    const lim = Number(limit);
    const off = Number(offset);
    if (!Number.isInteger(lim) || lim < 1 || !Number.isInteger(off) || off < 0) return bad(res, 'limit and offset must be whole numbers');
    const params: unknown[] = [];
    let where = 'WHERE TRUE';
    if (status) where += ` AND status = $${params.push(status)}`;
    if (objective) where += ` AND objective = $${params.push(objective)}`;
    where += scope(req.user, params);
    const total = await db.query(`SELECT COUNT(*) AS total FROM campaigns ${where}`, params);
    const { rows } = await db.query(
      `SELECT ${COLS} FROM campaigns ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, Math.min(lim, MAX_LIMIT), off]
    );
    return res.json({ data: rows, total: Number(total.rows[0]?.total ?? 0) });
  }));

  router.get('/:id', ...asTeam, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    return c ? res.json(c) : notFound(res);
  }));

  router.patch('/:id', ...asManager, h(async (req, res) => {
    const parsed = parseInput(req.body, true);
    if ('error' in parsed) return bad(res, parsed.error);
    const v = parsed.values;
    const cols = Object.keys(v);
    if (!cols.length) return bad(res, 'Nothing to update');
    const current = await load(req.params.id, req.user);
    if (!current) return notFound(res);
    if (current.status !== 'draft') return wrongState(res, current.status, 'only a draft can be changed');
    // The kind cannot change once content is attached: a reel campaign has a reel, an image campaign has images.
    if (v.post_kind !== undefined && isReel({ post_kind: v.post_kind as string }) !== isReel(current)) {
      const other = await db.query(
        isReel(current) ? 'SELECT 1 FROM campaign_reels WHERE campaign_id = $1' : 'SELECT 1 FROM campaign_assets WHERE campaign_id = $1',
        [current.id]
      );
      if (other.rows.length) return res.status(409).json({ code: 'INVALID_STATE', message: 'Remove the campaign content before changing its kind' });
    }
    // Adding Instagram to a campaign that already has images: every image that goes to it must fit.
    if ((JSON.parse(String(v.targets ?? '[]')) as string[]).includes('instagram')) {
      const attached = await db.query('SELECT asset_variant_id, channels FROM campaign_assets WHERE campaign_id = $1', [current.id]);
      for (const a of attached.rows) {
        if (Array.isArray(a.channels) && a.channels.length && !a.channels.includes('instagram')) continue;
        const found = await studio.viewUrl(a.asset_variant_id, req.headers.authorization!);
        if (!found.ok) {
          if (found.kind === 'forbidden') return res.status(403).json({ code: 'FORBIDDEN', message: found.message });
          return res.status(found.kind === 'error' ? 502 : 422).json({
            code: found.kind === 'error' ? 'STUDIO_ERROR' : 'IMAGE_UNAVAILABLE',
            message: `Cannot check image ${a.asset_variant_id} for Instagram: ${found.message}`,
          });
        }
        const problem = instagramRatioProblem(found.width, found.height);
        if (problem) return res.status(422).json({ code: 'INSTAGRAM_RATIO', message: problem });
      }
    }
    const start = (v.flight_start ?? current.flight_start) as string;
    const end = (v.flight_end ?? current.flight_end) as string;
    if (start > end) return bad(res, 'flight_end must not be before flight_start');

    const params: unknown[] = [req.params.id, ...Object.values(v)];
    const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
    const { rows } = await db.query(
      `UPDATE campaigns SET ${sets}, updated_at = NOW()
       WHERE id = $1 AND status = 'draft'${scope(req.user, params)}
       RETURNING ${COLS}`,
      params
    );
    if (!rows[0]) return whyNot(res, req.params.id, req.user, 'only a draft can be changed');
    await mirrorLegacyPost(db, rows[0].id);
    return res.json(rows[0]);
  }));

  router.delete('/:id', ...asManager, h(async (req, res) => {
    if (!UUID_RE.test(req.params.id)) return notFound(res);
    const params: unknown[] = [req.params.id];
    const { rows } = await db.query(
      `DELETE FROM campaigns WHERE id = $1 AND status = 'draft'${scope(req.user, params)} RETURNING id`,
      params
    );
    if (!rows[0]) return whyNot(res, req.params.id, req.user, 'only a draft can be deleted');
    await db.query('DELETE FROM campaign_assets WHERE campaign_id = $1', [req.params.id]);
    await db.query('DELETE FROM campaign_reels WHERE campaign_id = $1', [req.params.id]);
    await dropPostsOf(db, req.params.id);
    return res.status(204).end();
  }));

  // ---- assets -----------------------------------------------------------------------------

  router.get('/:id/assets', ...asTeam, h(async (req, res) => {
    if (!(await load(req.params.id, req.user))) return notFound(res);
    const { rows } = await db.query(
      'SELECT campaign_id, asset_variant_id, caption, channels, added_by, added_at FROM campaign_assets WHERE campaign_id = $1 ORDER BY added_at',
      [req.params.id]
    );
    return res.json({ data: rows });
  }));

  router.post('/:id/assets', ...asManager, h(async (req, res) => {
    const { asset_variant_id: variantId, caption, channels } = req.body ?? {};
    if (typeof variantId !== 'string' || !UUID_RE.test(variantId)) return bad(res, 'asset_variant_id must be a UUID');
    if (caption !== undefined && (typeof caption !== 'string' || caption.length > 2200)) return bad(res, 'caption must be text of at most 2200 characters');
    if (channels !== undefined && !(Array.isArray(channels) && channels.every((c) => CHANNELS.includes(c)))) {
      return bad(res, 'channels must be facebook and/or instagram');
    }
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (c.status !== 'draft') return wrongState(res, c.status, 'assets can only change on a draft');
    if (isReel(c)) return res.status(409).json({ code: 'INVALID_STATE', message: 'A reel campaign has a reel, not image assets. Use PUT /campaigns/:id/reel' });

    // The variant must exist and be finished in Asset Studio.
    const found = await studio.viewUrl(variantId, req.headers.authorization!);
    if (!found.ok) {
      if (found.kind === 'forbidden') return res.status(403).json({ code: 'FORBIDDEN', message: found.message });
      return found.kind === 'error'
        ? res.status(502).json({ code: 'STUDIO_ERROR', message: found.message })
        : bad(res, found.kind === 'not_found' ? 'Variant does not exist' : 'Variant is not complete yet');
    }
    // Instagram takes 4:5 to 1.91:1. Say so now, not at post time. A variant with no size is let through.
    const onInstagram = (channels?.length ? channels : c.targets ?? []).includes('instagram');
    const problem = onInstagram ? instagramRatioProblem(found.width, found.height) : undefined;
    if (problem) return res.status(422).json({ code: 'INSTAGRAM_RATIO', message: problem });

    // The EXISTS guard keeps a campaign that was just submitted from gaining assets.
    const { rows } = await db.query(
      `INSERT INTO campaign_assets (campaign_id, asset_variant_id, caption, channels, added_by)
       SELECT $1, $2, $3, $4, $5 WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = $1 AND status = 'draft')
       ON CONFLICT (campaign_id, asset_variant_id) DO UPDATE SET caption = EXCLUDED.caption, channels = EXCLUDED.channels
       RETURNING campaign_id, asset_variant_id, caption, channels, added_by, added_at`,
      [req.params.id, variantId, caption ?? null, JSON.stringify(channels ?? []), req.user.oid]
    );
    if (!rows[0]) return whyNot(res, req.params.id, req.user, 'assets can only change on a draft');
    await mirrorLegacyPost(db, req.params.id);
    return res.status(201).json(rows[0]);
  }));

  router.delete('/:id/assets/:variantId', ...asManager, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (c.status !== 'draft') return wrongState(res, c.status, 'assets can only change on a draft');
    const missing = () => res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not in campaign' });
    if (!UUID_RE.test(req.params.variantId)) return missing();
    const { rows } = await db.query(
      'DELETE FROM campaign_assets WHERE campaign_id = $1 AND asset_variant_id = $2 RETURNING asset_variant_id',
      [req.params.id, req.params.variantId]
    );
    if (!rows[0]) return missing();
    await mirrorLegacyPost(db, req.params.id);
    return res.status(204).end();
  }));

  // ---- approval ---------------------------------------------------------------------------

  router.post('/:id/submit', ...asManager, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (c.status !== 'draft') return wrongState(res, c.status, 'only a draft can be submitted');
    const missing: string[] = [];
    if (isReel(c)) {
      // A complete reel: saved, and its render still finished in Asset Studio. Reels skip the Instagram ratio rule (the render is 9:16).
      const found = (await hasContent(db, c)) ? await reelFields(db, studio, c.id, req.headers.authorization!) : null;
      if (!found) missing.push('a reel');
      else if (!found.ok) return res.status(found.status === 403 ? 403 : found.status === 502 ? 502 : 409).json({ code: found.status === 409 ? 'INCOMPLETE' : found.code, message: found.status === 409 ? `Campaign needs a complete reel before it can be submitted. ${found.message}` : found.message });
    } else if (!(await hasContent(db, c))) missing.push('at least one asset');
    if (!c.caption?.trim()) missing.push('a caption');
    if (!c.targets?.length) missing.push('at least one target channel');
    // Extra posts (not the campaign's own) must be complete too. Approval covers every post.
    for (const p of await readPosts(db, c)) {
      if (p.legacy) continue;
      const lacks = incompleteReasons(p);
      if (lacks.length) missing.push(`post ${p.id} to have ${lacks.join(', ')}`);
    }
    if (missing.length) return res.status(409).json({ code: 'INCOMPLETE', message: `Campaign needs ${missing.join(', ')} before it can be submitted` });

    const { rows } = await db.query(
      `UPDATE campaigns SET status = 'pending_approval', updated_at = NOW() WHERE id = $1 AND status = 'draft' RETURNING ${COLS}`,
      [c.id]
    );
    if (!rows[0]) return whyNot(res, c.id, req.user, 'only a draft can be submitted');
    await audit(c.id, 'submitted', req.user.oid);
    return res.json(rows[0]);
  }));

  router.post('/:id/approve', ...asManager, h(async (req, res) => {
    if (!UUID_RE.test(req.params.id)) return notFound(res);
    // approved_by is always the caller's token. Anything in the body is ignored.
    const { rows } = await db.query(
      `UPDATE campaigns SET status = 'approved', approved_by = $2, rejected_reason = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'pending_approval' RETURNING ${COLS}`,
      [req.params.id, req.user.oid]
    );
    if (!rows[0]) return whyNot(res, req.params.id, req.user, 'only a pending campaign can be approved');
    // Hardening: approval starts clean. A stray 'scheduled' row from a race must not fire on new content.
    const stray = await db.query(
      `UPDATE campaign_schedules SET state = 'cancelled', updated_at = NOW() WHERE campaign_id = $1 AND state = 'scheduled' RETURNING channel`,
      [req.params.id]
    );
    if (deps.scheduler) for (const r of stray.rows) await deps.scheduler.remove(req.params.id, r.channel).catch(() => undefined);
    await audit(req.params.id, 'approved', req.user.oid);
    return res.json(rows[0]);
  }));

  router.post('/:id/reject', ...asManager, h(async (req, res) => {
    const reason = req.body?.reason;
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) return bad(res, 'reason is required (up to 1000 characters)');
    if (!UUID_RE.test(req.params.id)) return notFound(res);
    const { rows } = await db.query(
      `UPDATE campaigns SET status = 'rejected', rejected_reason = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'pending_approval' RETURNING ${COLS}`,
      [req.params.id, reason.trim()]
    );
    if (!rows[0]) return whyNot(res, req.params.id, req.user, 'only a pending campaign can be rejected');
    await audit(req.params.id, 'rejected', req.user.oid, reason.trim());
    return res.json(rows[0]);
  }));

  registerReel(router, asTeam, asManager, { deps, load });
  registerPosts(router, asTeam, asManager, { deps, load });
  registerPostSchedule(router, asTeam, asManager, { deps, load });
  registerPostNow(router, asManager, { deps, load, audit });
  registerSchedule(router, asTeam, asManager, { deps, load });
  registerLifecycle(router, asTeam, asManager, { deps, load, whyNot });

  return router;
}
