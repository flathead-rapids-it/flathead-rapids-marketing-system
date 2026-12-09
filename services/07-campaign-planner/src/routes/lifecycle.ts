import type { RequestHandler, Router, Response } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
import { STALE_FIRING_SQL } from '../schedule-rules.js';
import { h, notFound, wrongState, type Deps } from './campaigns.js';

interface Helpers {
  deps: Deps;
  load: (id: string, user: AuthUser) => Promise<any>;
  whyNot: (res: Response, id: string, user: AuthUser, what: string) => Promise<unknown>;
}

const conflict = (res: Response, code: string, message: string) => res.status(409).json({ code, message });

/** Not safe to leave approved while any of these hold: a post may be live or about to be. */
const UNSAFE_PUBLISH = ['in_flight', 'unknown'];

export function registerLifecycle(router: Router, team: RequestHandler[], managers: RequestHandler[], { deps, load, whyNot }: Helpers): void {
  const { db } = deps;
  const COLS = 'id, name, objective, status, media_type, budget_total::float8 AS budget_total, budget_spent::float8 AS budget_spent, flight_start::text AS flight_start, flight_end::text AS flight_end, target_audience, goal_metric, goal_value::float8 AS goal_value, caption, targets, post_kind, created_by, approved_by, rejected_reason, publish_attempts, publish_state, publish_result, posted_at, created_at, updated_at';

  const event = (campaignId: string, action: string, actor: string, reason?: string) =>
    db.query('INSERT INTO campaign_events (campaign_id, action, actor, reason) VALUES ($1, $2, $3, $4)', [campaignId, action, actor, reason ?? null]);

  // A schedule whose fire was cut off stays 'firing'. After 5 minutes (30 for a Reel job) it is 'unknown' (same rule as schedule.ts).
  const settle = async (id: string) => {
    await db.query(
      `UPDATE campaign_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW()
       WHERE campaign_id = $1 AND ${STALE_FIRING_SQL}`,
      [id]
    );
    // Extra posts (campaign_post_schedules): the same rule.
    await db.query(
      `UPDATE campaign_post_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW()
       WHERE campaign_id = $1 AND post_id <> campaign_id AND ${STALE_FIRING_SQL}`,
      [id]
    );
  };
  const unsettled = async (id: string) =>
    (await db.query(
      `SELECT channel, state FROM campaign_schedules WHERE campaign_id = $1 AND state IN ('firing', 'unknown')
       UNION ALL
       SELECT channel, state FROM campaign_post_schedules WHERE campaign_id = $1 AND post_id <> campaign_id AND state IN ('firing', 'unknown')`,
      [id]
    )).rows;

  const LIVE_MSG = 'A channel has already been posted for real, so this campaign cannot be revised. Create a new campaign for the changes';
  const liveDone = async (id: string) =>
    (await db.query(
      `SELECT 1 FROM campaign_schedules WHERE campaign_id = $1 AND state = 'done' AND dry_run = FALSE
       UNION ALL
       SELECT 1 FROM campaign_post_schedules WHERE campaign_id = $1 AND post_id <> campaign_id AND state = 'done' AND dry_run = FALSE`,
      [id]
    )).rows.length > 0;

  // Back to draft. From a rejection, or from an approval (then the content must be approved again).
  router.post('/:id/revise', ...managers, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (!['rejected', 'approved'].includes(c.status)) return wrongState(res, c.status, 'only a rejected or approved campaign can be revised');

    if (c.status === 'approved') {
      if (UNSAFE_PUBLISH.includes(c.publish_state)) {
        // shortcut: a stale in_flight (Lambda cut off) is not auto-cleared here. Post now owns the 120 s stale rule; revise stays on the safe side.
        return c.publish_state === 'unknown'
          ? conflict(res, 'UNKNOWN_OUTCOME', 'A post for this campaign may have gone out. Check the Page first')
          : conflict(res, 'IN_PROGRESS', 'A post for this campaign is in progress. If it was cut off more than 2 minutes ago, press Post now once to settle it, then try again. Check the Page first');
      }
      await settle(c.id);
      const busy = await unsettled(c.id);
      if (busy.length) {
        return conflict(res, busy.some((r) => r.state === 'unknown') ? 'UNKNOWN_OUTCOME' : 'IN_PROGRESS', 'A scheduled post is posting now or may have gone out. Check the Page first');
      }
      // A channel already posted for real cannot be taken back, so the campaign cannot return to draft.
      if (await liveDone(c.id)) return conflict(res, 'ALREADY_POSTED', LIVE_MSG);
      // Database first: a fire that still arrives finds no 'scheduled' row and does nothing.
      const cancelled = await db.query(
        `UPDATE campaign_schedules SET state = 'cancelled', updated_at = NOW()
         WHERE campaign_id = $1 AND state IN ('scheduled', 'failed') RETURNING channel`,
        [c.id]
      );
      // A fire may have claimed a row just before the cancel. Look again before changing anything else.
      const raced = await unsettled(c.id);
      if (raced.length) return conflict(res, 'IN_PROGRESS', 'A scheduled post is posting now. Try again in a minute');
      // Extra posts: same order, database first.
      const cancelledExtra = await db.query(
        `UPDATE campaign_post_schedules SET state = 'cancelled', updated_at = NOW()
         WHERE campaign_id = $1 AND post_id <> campaign_id AND state IN ('scheduled', 'failed') RETURNING post_id, channel`,
        [c.id]
      );
      if (deps.scheduler) {
        for (const r of cancelled.rows) await deps.scheduler.remove(c.id, r.channel);
        for (const r of cancelledExtra.rows) await deps.scheduler.remove(c.id, r.channel, r.post_id);
      } else if (cancelled.rows.length || cancelledExtra.rows.length) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up; cannot remove the timers' });
    }

    // The WHERE repeats every rule, so a change since the read above is refused here.
    const { rows } = await db.query(
      `UPDATE campaigns SET status = 'draft', approved_by = NULL, updated_at = NOW()
       WHERE id = $1 AND status IN ('rejected', 'approved')
         AND COALESCE(publish_state, '') NOT IN ('in_flight', 'unknown')
         AND NOT EXISTS (SELECT 1 FROM campaign_schedules WHERE campaign_id = $1 AND state IN ('firing', 'unknown', 'scheduled') OR campaign_id = $1 AND state = 'done' AND dry_run = FALSE)
         AND NOT EXISTS (SELECT 1 FROM campaign_post_schedules WHERE campaign_id = $1 AND post_id <> campaign_id AND (state IN ('firing', 'unknown', 'scheduled') OR state = 'done' AND dry_run = FALSE))
       RETURNING ${COLS}`,
      [c.id]
    );
    if (!rows[0]) {
      const now = await load(c.id, req.user);
      if (now && now.status === 'approved' && (await liveDone(c.id))) return conflict(res, 'ALREADY_POSTED', LIVE_MSG);
      if (now && ['rejected', 'approved'].includes(now.status)) return conflict(res, 'IN_PROGRESS', 'A post or a new schedule appeared while revising. The campaign was not changed; check it and try again');
      return whyNot(res, c.id, req.user, 'only a rejected or approved campaign can be revised');
    }
    await event(c.id, 'revised', req.user.oid, c.status === 'rejected' ? 'from rejected' : 'from approved');
    console.log(JSON.stringify({ message: 'campaign revised', campaign: c.id, from: c.status, by: req.user.oid, via: req.user.via ?? 'user' }));
    return res.json(rows[0]);
  }));

  // Pull a submission back before anyone decides on it.
  router.post('/:id/withdraw', ...managers, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    const { rows } = await db.query(
      `UPDATE campaigns SET status = 'draft', updated_at = NOW() WHERE id = $1 AND status = 'pending_approval' RETURNING ${COLS}`,
      [c.id]
    );
    if (!rows[0]) return whyNot(res, c.id, req.user, 'only a pending campaign can be withdrawn');
    await event(c.id, 'withdrawn', req.user.oid);
    return res.json(rows[0]);
  }));

  // Both audit tables, oldest first. actor is an object id, not a name.
  router.get('/:id/history', ...team, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    const { rows } = await db.query(
      `SELECT action, actor, reason, created_at FROM (
         SELECT action, actor, reason, created_at FROM campaign_approvals WHERE campaign_id = $1
         UNION ALL
         SELECT action, actor, reason, created_at FROM campaign_events WHERE campaign_id = $1
       ) AS h ORDER BY created_at, action`,
      [c.id]
    );
    return res.json({ data: rows });
  }));
}
