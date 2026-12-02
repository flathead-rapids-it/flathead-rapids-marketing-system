import type { RequestHandler, Router, Response } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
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
  const COLS = 'id, name, objective, status, media_type, budget_total::float8 AS budget_total, budget_spent::float8 AS budget_spent, flight_start::text AS flight_start, flight_end::text AS flight_end, target_audience, goal_metric, goal_value::float8 AS goal_value, caption, targets, created_by, approved_by, rejected_reason, publish_attempts, publish_state, publish_result, posted_at, created_at, updated_at';

  const event = (campaignId: string, action: string, actor: string, reason?: string) =>
    db.query('INSERT INTO campaign_events (campaign_id, action, actor, reason) VALUES ($1, $2, $3, $4)', [campaignId, action, actor, reason ?? null]);

  // A schedule whose fire was cut off stays 'firing'. After 5 minutes it is 'unknown' (same rule as schedule.ts).
  const settle = (id: string) =>
    db.query(
      `UPDATE campaign_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW()
       WHERE campaign_id = $1 AND state = 'firing' AND fired_at < NOW() - INTERVAL '5 minutes'`,
      [id]
    );
  const unsettled = async (id: string) =>
    (await db.query(`SELECT channel, state FROM campaign_schedules WHERE campaign_id = $1 AND state IN ('firing', 'unknown')`, [id])).rows;

  // Back to draft. From a rejection, or from an approval (then the content must be approved again).
  router.post('/:id/revise', ...managers, h(async (req, res) => {
    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (!['rejected', 'approved'].includes(c.status)) return wrongState(res, c.status, 'only a rejected or approved campaign can be revised');

    if (c.status === 'approved') {
      if (UNSAFE_PUBLISH.includes(c.publish_state)) {
        return conflict(res, c.publish_state === 'unknown' ? 'UNKNOWN_OUTCOME' : 'IN_PROGRESS', 'A post for this campaign is in progress or may have gone out. Check the Page first');
      }
      await settle(c.id);
      const busy = await unsettled(c.id);
      if (busy.length) {
        return conflict(res, busy.some((r) => r.state === 'unknown') ? 'UNKNOWN_OUTCOME' : 'IN_PROGRESS', 'A scheduled post is posting now or may have gone out. Check the Page first');
      }
      // Database first: a fire that still arrives finds no 'scheduled' row and does nothing.
      const cancelled = await db.query(
        `UPDATE campaign_schedules SET state = 'cancelled', updated_at = NOW()
         WHERE campaign_id = $1 AND state IN ('scheduled', 'failed') RETURNING channel`,
        [c.id]
      );
      // A fire may have claimed a row just before the cancel. Look again before changing anything else.
      const raced = await unsettled(c.id);
      if (raced.length) return conflict(res, 'IN_PROGRESS', 'A scheduled post is posting now. Try again in a minute');
      if (deps.scheduler) for (const r of cancelled.rows) await deps.scheduler.remove(c.id, r.channel);
      else if (cancelled.rows.length) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up; cannot remove the timers' });
    }

    // The WHERE repeats every rule, so a change since the read above is refused here.
    const { rows } = await db.query(
      `UPDATE campaigns SET status = 'draft', approved_by = NULL, updated_at = NOW()
       WHERE id = $1 AND status IN ('rejected', 'approved')
         AND COALESCE(publish_state, '') NOT IN ('in_flight', 'unknown')
         AND NOT EXISTS (SELECT 1 FROM campaign_schedules WHERE campaign_id = $1 AND state IN ('firing', 'unknown'))
       RETURNING ${COLS}`,
      [c.id]
    );
    if (!rows[0]) {
      const now = await load(c.id, req.user);
      if (now && ['rejected', 'approved'].includes(now.status)) return conflict(res, 'IN_PROGRESS', 'A post started while revising. Nothing was changed; check the campaign and try again');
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
