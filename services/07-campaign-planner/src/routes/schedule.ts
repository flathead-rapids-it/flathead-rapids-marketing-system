import type { RequestHandler, Router } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
import { bad, h, notFound, type Deps } from './campaigns.js';
import { parseSchedule } from '../schedule-rules.js';

interface Helpers {
  deps: Deps;
  load: (id: string, user: AuthUser) => Promise<any>;
}

const SCHEDULE_COLS = 'campaign_id, channel, scheduled_at, state, dry_run, scheduled_by, attempts, fired_at, result, created_at, updated_at';
const conflict = (res: any, code: string, message: string) => res.status(409).json({ code, message });

export function registerSchedule(router: Router, team: RequestHandler[], managers: RequestHandler[], { deps, load }: Helpers): void {
  const { db } = deps;

  // A fire that was cut off (Lambda timeout) leaves its row 'firing'. After 5 minutes it is 'unknown':
  // the post may have gone out, and a retry reuses the same key.
  const list = async (campaignId: string) => {
    await db.query(
      `UPDATE campaign_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW()
       WHERE campaign_id = $1 AND state = 'firing' AND fired_at < NOW() - INTERVAL '5 minutes'`,
      [campaignId]
    );
    return (await db.query(`SELECT ${SCHEDULE_COLS} FROM campaign_schedules WHERE campaign_id = $1 ORDER BY channel`, [campaignId])).rows;
  };

  router.get('/:id/schedule', ...team, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    return res.json({ data: await list(c.id) });
  }));

  // Set or change the time for every channel of an approved campaign.
  router.put('/:id/schedule', ...managers, h(async (req, res) => {
    if (!deps.scheduler) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up yet' });
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (c.status !== 'approved') return conflict(res, 'INVALID_STATE', `Campaign is ${c.status}; only an approved campaign can be scheduled`);
    const assets = await db.query('SELECT 1 FROM campaign_assets WHERE campaign_id = $1', [c.id]);
    if (!assets.rows.length || !c.targets?.length || !c.caption?.trim()) {
      return conflict(res, 'INCOMPLETE', 'Campaign has no assets, targets or caption');
    }
    const parsed = parseSchedule(req.body, c.targets);
    if (!parsed.ok) return bad(res, parsed.message);

    const existing = new Map((await list(c.id)).map((r) => [r.channel, r]));
    for (const channel of c.targets as string[]) {
      const row = existing.get(channel);
      if (row?.state === 'firing') return conflict(res, 'IN_PROGRESS', `${channel} is posting right now`);
      if (row?.state === 'done' && !row.dry_run) return conflict(res, 'ALREADY_POSTED', `${channel} was already posted`);
    }
    // Post now is mid-flight, or ended unknown. Its Publisher key differs from a scheduled post's, so a schedule could double post.
    if (c.publish_state === 'in_flight') return conflict(res, 'IN_PROGRESS', 'A post for this campaign is in progress');
    if (c.publish_state === 'unknown') return conflict(res, 'UNKNOWN_OUTCOME', 'An earlier Post now may or may not have gone out. Check the Page first');

    for (const channel of c.targets as string[]) {
      const at = parsed.times[channel];
      // Timer first. If the database write then fails, the fire finds no scheduled row and does nothing.
      await deps.scheduler.set(c.id, channel, at);
      const { rows } = await db.query(
        `INSERT INTO campaign_schedules (campaign_id, channel, scheduled_at, state, dry_run, scheduled_by)
         VALUES ($1, $2, $3, 'scheduled', $4, $5)
         ON CONFLICT (campaign_id, channel) DO UPDATE SET
           scheduled_at = EXCLUDED.scheduled_at, state = 'scheduled', dry_run = EXCLUDED.dry_run,
           scheduled_by = EXCLUDED.scheduled_by, fired_at = NULL, result = NULL, updated_at = NOW()
         WHERE campaign_schedules.state <> 'firing'
         RETURNING channel`,
        [c.id, channel, at.toISOString(), parsed.dryRun, req.user.oid]
      );
      if (!rows[0]) return conflict(res, 'IN_PROGRESS', `${channel} is posting right now`);
    }
    console.log(JSON.stringify({ message: 'post scheduled', campaign: c.id, by: req.user.oid, via: req.user.via ?? 'user', dry_run: parsed.dryRun }));
    return res.json({ data: await list(c.id) });
  }));

  // Cancel every channel, or one with ?channel=facebook.
  router.delete('/:id/schedule', ...managers, h(async (req, res) => {
    if (!deps.scheduler) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up yet' });
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    const only = req.query.channel;
    if (only !== undefined && only !== 'facebook' && only !== 'instagram') return bad(res, 'channel must be facebook or instagram');

    // Database first: once the row says cancelled, a fire that still arrives does nothing.
    // An 'unknown' row is never cancelled: the post may be live, and the row is the only record of that.
    await list(c.id); // settles stale 'firing' rows first
    const params: unknown[] = [c.id];
    if (only) params.push(only);
    const { rows } = await db.query(
      `UPDATE campaign_schedules SET state = 'cancelled', updated_at = NOW()
       WHERE campaign_id = $1${only ? ' AND channel = $2' : ''} AND state IN ('scheduled', 'failed')
       RETURNING channel`,
      params
    );
    if (!rows.length) {
      const now = await list(c.id);
      if (now.some((r) => r.state === 'firing')) return conflict(res, 'IN_PROGRESS', 'A channel is posting right now');
      if (now.some((r) => r.state === 'unknown')) {
        return conflict(res, 'UNKNOWN_OUTCOME', 'It is not known if a post went out. Check the Page, then use Change to try again.');
      }
      return res.status(404).json({ code: 'NOT_FOUND', message: 'Nothing is scheduled' });
    }
    for (const r of rows) await deps.scheduler.remove(c.id, r.channel);
    console.log(JSON.stringify({ message: 'schedule cancelled', campaign: c.id, by: req.user.oid, via: req.user.via ?? 'user', channels: rows.map((r) => r.channel) }));
    return res.json({ data: await list(c.id) });
  }));
}
