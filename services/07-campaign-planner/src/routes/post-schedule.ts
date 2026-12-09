// Schedule and Post now for an EXTRA post (a post whose id is not the campaign id). Rows live in
// campaign_post_schedules, keyed (post, channel). The campaign's own post keeps /schedule and /post-now on the old
// tables, and its timers and Publisher keys are unchanged. Firing is shared: see fire.ts (post_id in the event).
import type { RequestHandler, Response, Router } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
import { bad, h, notFound, UUID_RE, type Deps } from './campaigns.js';
import { fireScheduledPost } from '../fire.js';
import { parseSchedule } from '../schedule-rules.js';

interface Helpers {
  deps: Deps;
  load: (id: string, user: AuthUser) => Promise<any>;
}

const COLS = 'post_id, campaign_id, channel, scheduled_at, state, dry_run, scheduled_by, attempts, fired_at, result, created_at, updated_at';
const conflict = (res: Response, code: string, message: string) => res.status(409).json({ code, message });
// Same staleness rule as schedule-rules.ts STALE_FIRING_SQL, for this table.
const STALE = `state = 'firing' AND fired_at < NOW() - CASE WHEN result->>'reel_job' = 'true' THEN INTERVAL '30 minutes' ELSE INTERVAL '5 minutes' END`;

export function registerPostSchedule(router: Router, team: RequestHandler[], managers: RequestHandler[], { deps, load }: Helpers): void {
  const { db } = deps;

  const list = async (postId: string) => {
    await db.query(`UPDATE campaign_post_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW() WHERE post_id = $1 AND ${STALE}`, [postId]);
    return (await db.query(`SELECT ${COLS} FROM campaign_post_schedules WHERE post_id = $1 ORDER BY channel`, [postId])).rows;
  };

  /** The campaign and one of its extra posts with its content, or an answer already sent. */
  async function target(req: any, res: Response) {
    const c = await load(req.params.id, req.user);
    if (!c) { notFound(res); return null; }
    if (!UUID_RE.test(req.params.postId)) { res.status(404).json({ code: 'NOT_FOUND', message: 'Post not found' }); return null; }
    const postId = String(req.params.postId).toLowerCase();
    if (postId === c.id) {
      res.status(409).json({ code: 'LEGACY_POST', message: "This post is the campaign itself. Use the campaign's own /schedule and /post-now" });
      return null;
    }
    const p = (await db.query('SELECT id, kind, caption, channels FROM campaign_posts WHERE id = $1 AND campaign_id = $2', [postId, c.id])).rows[0];
    if (!p) { res.status(404).json({ code: 'NOT_FOUND', message: 'Post not found' }); return null; }
    const has = p.kind === 'reel'
      ? (await db.query('SELECT 1 FROM campaign_post_reels WHERE post_id = $1', [p.id])).rows.length > 0
      : (await db.query('SELECT 1 FROM campaign_post_assets WHERE post_id = $1', [p.id])).rows.length > 0;
    return { c, p, complete: has && !!p.caption?.trim() && p.channels.length > 0 };
  }

  router.get('/:id/posts/:postId/schedule', ...team, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    // The campaign's own post reads the old schedule table, which is where it is kept.
    if (String(req.params.postId).toLowerCase() === c.id) {
      return res.json({ data: (await db.query('SELECT campaign_id AS post_id, campaign_id, channel, scheduled_at, state, dry_run, scheduled_by, attempts, fired_at, result, created_at, updated_at FROM campaign_schedules WHERE campaign_id = $1 ORDER BY channel', [c.id])).rows });
    }
    const t = await target(req, res);
    if (t) return res.json({ data: await list(t.p.id) });
  }));

  router.put('/:id/posts/:postId/schedule', ...managers, h(async (req, res) => {
    if (!deps.scheduler) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up yet' });
    const t = await target(req, res);
    if (!t) return;
    const { c, p } = t;
    if (c.status !== 'approved') return conflict(res, 'INVALID_STATE', `Campaign is ${c.status}; only an approved campaign can be scheduled`);
    if (!t.complete) return conflict(res, 'INCOMPLETE', 'Post has no photo (or reel), channels or caption');
    const parsed = parseSchedule(req.body, p.channels);
    if (!parsed.ok) return bad(res, parsed.message);
    const existing = new Map((await list(p.id)).map((r) => [r.channel, r]));
    for (const channel of p.channels as string[]) {
      const row = existing.get(channel);
      if (row?.state === 'firing') return conflict(res, 'IN_PROGRESS', `${channel} is posting right now`);
      if (row?.state === 'unknown') return conflict(res, 'UNKNOWN_OUTCOME', `It is not known if ${channel} went out. Check the Page first`);
      if (row?.state === 'done' && !row.dry_run) return conflict(res, 'ALREADY_POSTED', `${channel} was already posted`);
    }
    for (const channel of p.channels as string[]) {
      const at = parsed.times[channel];
      // Timer first. If the database write then fails, the fire finds no scheduled row and does nothing.
      await deps.scheduler.set(c.id, channel, at, p.id);
      const { rows } = await db.query(
        `INSERT INTO campaign_post_schedules (post_id, channel, campaign_id, scheduled_at, state, dry_run, scheduled_by)
         VALUES ($1, $2, $3, $4, 'scheduled', $5, $6)
         ON CONFLICT (post_id, channel) DO UPDATE SET
           scheduled_at = EXCLUDED.scheduled_at, state = 'scheduled', dry_run = EXCLUDED.dry_run,
           scheduled_by = EXCLUDED.scheduled_by, fired_at = NULL, result = NULL, updated_at = NOW()
         WHERE campaign_post_schedules.state NOT IN ('firing', 'unknown')
         RETURNING channel`,
        [p.id, channel, c.id, at.toISOString(), parsed.dryRun, req.user.oid]
      );
      if (!rows[0]) return conflict(res, 'IN_PROGRESS', `${channel} is posting right now`);
    }
    console.log(JSON.stringify({ message: 'post scheduled', campaign: c.id, post: p.id, by: req.user.oid, via: req.user.via ?? 'user', dry_run: parsed.dryRun }));
    return res.json({ data: await list(p.id) });
  }));

  router.delete('/:id/posts/:postId/schedule', ...managers, h(async (req, res) => {
    if (!deps.scheduler) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up yet' });
    const t = await target(req, res);
    if (!t) return;
    const only = req.query.channel;
    if (only !== undefined && only !== 'facebook' && only !== 'instagram') return bad(res, 'channel must be facebook or instagram');
    await list(t.p.id);
    const params: unknown[] = [t.p.id];
    if (only) params.push(only);
    // Database first: once the row says cancelled, a fire that still arrives does nothing. An 'unknown' row is never cancelled.
    const { rows } = await db.query(
      `UPDATE campaign_post_schedules SET state = 'cancelled', updated_at = NOW()
       WHERE post_id = $1${only ? ' AND channel = $2' : ''} AND state IN ('scheduled', 'failed') RETURNING channel`,
      params
    );
    if (!rows.length) {
      const now = await list(t.p.id);
      if (now.some((r) => r.state === 'firing')) return conflict(res, 'IN_PROGRESS', 'A channel is posting right now');
      if (now.some((r) => r.state === 'unknown')) return conflict(res, 'UNKNOWN_OUTCOME', 'It is not known if a post went out. Check the Page first.');
      return res.status(404).json({ code: 'NOT_FOUND', message: 'Nothing is scheduled' });
    }
    for (const r of rows) await deps.scheduler.remove(t.c.id, r.channel, t.p.id);
    return res.json({ data: await list(t.p.id) });
  }));

  // Post now for an extra post = a schedule row for this moment, fired through the same claim, key and state machine
  // as a timer. So Post now and a timer can never both post a channel: the row is the lock.
  router.post('/:id/posts/:postId/post-now', ...managers, h(async (req, res) => {
    const requested = req.body?.dry_run;
    if (requested !== undefined && typeof requested !== 'boolean') return bad(res, 'dry_run must be true or false');
    const dryRun = requested !== false; // a real post needs an explicit false
    const t = await target(req, res);
    if (!t) return;
    const { c, p } = t;
    if (c.status !== 'approved') return conflict(res, 'INVALID_STATE', `Campaign is ${c.status}; only an approved campaign can be posted`);
    if (!t.complete) return conflict(res, 'INCOMPLETE', 'Post has no photo (or reel), channels or caption');
    const existing = new Map((await list(p.id)).map((r) => [r.channel, r]));
    for (const channel of p.channels as string[]) {
      const row = existing.get(channel);
      if (row && ['scheduled', 'firing', 'unknown'].includes(row.state)) {
        return conflict(res, 'SCHEDULED', 'This post has a schedule, or a post whose result is not known. Cancel it or check the Page first, then post now.');
      }
      if (row?.state === 'done' && !row.dry_run) return conflict(res, 'ALREADY_POSTED', `${channel} was already posted`);
    }
    const results: Record<string, string> = {};
    for (const channel of p.channels as string[]) {
      const { rows } = await db.query(
        `INSERT INTO campaign_post_schedules (post_id, channel, campaign_id, scheduled_at, state, dry_run, scheduled_by)
         VALUES ($1, $2, $3, NOW(), 'scheduled', $4, $5)
         ON CONFLICT (post_id, channel) DO UPDATE SET
           scheduled_at = NOW(), state = 'scheduled', dry_run = EXCLUDED.dry_run, scheduled_by = EXCLUDED.scheduled_by,
           fired_at = NULL, result = NULL, reuse_key = FALSE, updated_at = NOW()
         WHERE campaign_post_schedules.state NOT IN ('scheduled', 'firing', 'unknown') AND NOT (campaign_post_schedules.state = 'done' AND campaign_post_schedules.dry_run = FALSE)
         RETURNING channel`,
        [p.id, channel, c.id, dryRun, req.user.oid]
      );
      if (!rows[0]) return conflict(res, 'IN_PROGRESS', `${channel} changed while posting. Nothing more was sent`);
      results[channel] = await fireScheduledPost(
        { db, studio: deps.studio, publisher: deps.publisher, serviceKey: '', scheduler: deps.scheduler, authorization: req.headers.authorization },
        { campaign_id: c.id, post_id: p.id, channel }
      );
    }
    return res.json({ results, data: await list(p.id) });
  }));
}
