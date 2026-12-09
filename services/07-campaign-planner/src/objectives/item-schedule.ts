// Schedule and Post now for a media item. Rows live in media_item_schedules, keyed (item, channel). Post now is a
// schedule row for this moment, fired through the same claim, key and state machine as a timer, so Post now and a
// timer can never both post a channel: the row is the lock. Real posting needs an explicit dry_run: false.
import type { Response, Router } from 'express';
import { bad, conflict, h, itemNotFound, objNotFound, UUID_RE } from './common.js';
import { fireItem, POSTABLE, STALE_ITEM_FIRING_SQL } from './item-fire.js';
import { parseSchedule } from '../schedule-rules.js';
import type { Ctx } from './router.js';

export { STALE_ITEM_FIRING_SQL };

const COLS = 'item_id, objective_id, channel, scheduled_at, state, dry_run, scheduled_by, attempts, fired_at, result, created_at, updated_at';

export function registerItemSchedule(router: Router, { deps, asTeam, asManager, load, event }: Ctx): void {
  const { db } = deps;

  const list = async (itemId: string) => {
    await db.query(`UPDATE media_item_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW() WHERE item_id = $1 AND ${STALE_ITEM_FIRING_SQL}`, [itemId]);
    return (await db.query(`SELECT ${COLS} FROM media_item_schedules WHERE item_id = $1 ORDER BY channel`, [itemId])).rows;
  };

  /** The objective and one of its items with a view of whether it is complete, or an answer already sent. */
  async function target(req: any, res: Response) {
    const o = await load(req.params.id);
    if (!o) { objNotFound(res); return null; }
    if (!UUID_RE.test(req.params.itemId)) { itemNotFound(res); return null; }
    const p = (await db.query('SELECT id, kind, caption, channels, state FROM media_items WHERE id = $1 AND objective_id = $2', [req.params.itemId.toLowerCase(), o.id])).rows[0];
    if (!p) { itemNotFound(res); return null; }
    const has = p.kind === 'reel'
      ? (await db.query('SELECT 1 FROM media_item_reels WHERE item_id = $1', [p.id])).rows.length > 0
      : (await db.query('SELECT 1 FROM media_item_assets WHERE item_id = $1', [p.id])).rows.length > 0;
    return { o, p, complete: has && !!p.caption?.trim() && p.channels.length > 0 };
  }
  const postable = (res: Response, t: { o: any; p: any; complete: boolean }) => {
    if (t.p.state !== 'approved') return conflict(res, 'INVALID_STATE', `Post is ${t.p.state}; only an approved post can be scheduled or posted`);
    if (!POSTABLE.includes(t.o.status)) return conflict(res, 'INVALID_STATE', `Objective is ${t.o.status}; nothing can be posted`);
    if (!t.complete) return conflict(res, 'INCOMPLETE', 'Post has no photo (or reel), channels or caption');
    return null;
  };

  router.get('/:id/items/:itemId/schedule', ...asTeam, h(async (req, res) => {
    const t = await target(req, res);
    if (t) return res.json({ data: await list(t.p.id) });
  }));

  router.put('/:id/items/:itemId/schedule', ...asManager, h(async (req, res) => {
    if (!deps.scheduler) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up yet' });
    const t = await target(req, res);
    if (!t) return;
    const { o, p } = t;
    if (postable(res, t)) return;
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
      await deps.scheduler.set(o.id, channel, at, p.id, true);
      const { rows } = await db.query(
        `INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by)
         VALUES ($1, $2, $3, $4, 'scheduled', $5, $6)
         ON CONFLICT (item_id, channel) DO UPDATE SET
           scheduled_at = EXCLUDED.scheduled_at, state = 'scheduled', dry_run = EXCLUDED.dry_run,
           scheduled_by = EXCLUDED.scheduled_by, fired_at = NULL, result = NULL, updated_at = NOW()
         WHERE media_item_schedules.state NOT IN ('firing', 'unknown')
         RETURNING channel`,
        [p.id, channel, o.id, at.toISOString(), parsed.dryRun, req.user.oid]
      );
      if (!rows[0]) return conflict(res, 'IN_PROGRESS', `${channel} is posting right now`);
    }
    await event(o.id, p.id, parsed.dryRun ? 'scheduled_dry_run' : 'scheduled', req.user.oid);
    console.log(JSON.stringify({ message: 'item scheduled', objective: o.id, item: p.id, by: req.user.oid, via: req.user.via ?? 'user', dry_run: parsed.dryRun }));
    return res.json({ data: await list(p.id) });
  }));

  router.delete('/:id/items/:itemId/schedule', ...asManager, h(async (req, res) => {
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
      `UPDATE media_item_schedules SET state = 'cancelled', updated_at = NOW() WHERE item_id = $1${only ? ' AND channel = $2' : ''} AND state IN ('scheduled', 'failed') RETURNING channel`,
      params
    );
    if (!rows.length) {
      const now = await list(t.p.id);
      if (now.some((r) => r.state === 'firing')) return conflict(res, 'IN_PROGRESS', 'A channel is posting right now');
      if (now.some((r) => r.state === 'unknown')) return conflict(res, 'UNKNOWN_OUTCOME', 'It is not known if a post went out. Check the Page first.');
      return res.status(404).json({ code: 'NOT_FOUND', message: 'Nothing is scheduled' });
    }
    for (const r of rows) await deps.scheduler.remove(t.o.id, r.channel, t.p.id);
    await event(t.o.id, t.p.id, 'schedule_cancelled', req.user.oid);
    return res.json({ data: await list(t.p.id) });
  }));

  router.post('/:id/items/:itemId/post-now', ...asManager, h(async (req, res) => {
    const requested = req.body?.dry_run;
    if (requested !== undefined && typeof requested !== 'boolean') return bad(res, 'dry_run must be true or false');
    const dryRun = requested !== false; // a real post needs an explicit false
    const t = await target(req, res);
    if (!t) return;
    const { o, p } = t;
    if (postable(res, t)) return;
    const existing = new Map((await list(p.id)).map((r) => [r.channel, r]));
    for (const channel of p.channels as string[]) {
      const row = existing.get(channel);
      if (row && ['scheduled', 'firing', 'unknown'].includes(row.state)) {
        return conflict(res, 'SCHEDULED', 'This post has a schedule, or a post whose result is not known. Cancel it or check the Page first, then post now.');
      }
      if (row?.state === 'done' && !row.dry_run) return conflict(res, 'ALREADY_POSTED', `${channel} was already posted`);
    }
    await event(o.id, p.id, dryRun ? 'post_now_dry_run' : 'post_now', req.user.oid);
    const results: Record<string, string> = {};
    for (const channel of p.channels as string[]) {
      const { rows } = await db.query(
        `INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by)
         VALUES ($1, $2, $3, NOW(), 'scheduled', $4, $5)
         ON CONFLICT (item_id, channel) DO UPDATE SET
           scheduled_at = NOW(), state = 'scheduled', dry_run = EXCLUDED.dry_run, scheduled_by = EXCLUDED.scheduled_by,
           fired_at = NULL, result = NULL, reuse_key = FALSE, updated_at = NOW()
         WHERE media_item_schedules.state NOT IN ('scheduled', 'firing', 'unknown') AND NOT (media_item_schedules.state = 'done' AND media_item_schedules.dry_run = FALSE)
         RETURNING channel`,
        [p.id, channel, o.id, dryRun, req.user.oid]
      );
      if (!rows[0]) return conflict(res, 'IN_PROGRESS', `${channel} changed while posting. Nothing more was sent`);
      results[channel] = await fireItem(
        { db, studio: deps.studio, publisher: deps.publisher, serviceKey: '', scheduler: deps.scheduler, authorization: req.headers.authorization },
        { campaign_id: o.id, item_id: p.id, channel }
      );
    }
    return res.json({ results, data: await list(p.id) });
  }));
}
