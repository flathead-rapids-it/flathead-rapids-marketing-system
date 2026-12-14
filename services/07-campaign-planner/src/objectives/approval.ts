// Approval of one media item. A manager submits, an ADMIN approves or rejects. The objective itself needs no approval.
import type { Response, Router } from 'express';
import { bad, conflict, fbRequired, h, itemNotFound, objNotFound, UUID_RE } from './common.js';
import { ITEM_COLS, incompleteReasons, readItems } from './item-store.js';
import { STALE_ITEM_FIRING_SQL } from './item-fire.js';
import { instagramWithoutFacebook } from './validate.js';
import type { Ctx } from './router.js';

const CLOSED = ['ended', 'archived'];

export function registerApproval(router: Router, { deps, asTeam, asManager, asAdmin, load, event }: Ctx): void {
  const { db, studio } = deps;

  async function find(req: any, res: Response) {
    const o = await load(req.params.id);
    if (!o) { objNotFound(res); return null; }
    if (!UUID_RE.test(req.params.itemId)) { itemNotFound(res); return null; }
    const item = (await db.query(`SELECT ${ITEM_COLS} FROM media_items WHERE id = $1 AND objective_id = $2`, [req.params.itemId.toLowerCase(), o.id])).rows[0];
    if (!item) { itemNotFound(res); return null; }
    return { o, item };
  }
  const wrong = (res: Response, state: string, what: string) => conflict(res, 'INVALID_STATE', `Post is ${state}; ${what}`);
  const whyNot = async (res: Response, itemId: string, what: string) => wrong(res, (await db.query('SELECT state FROM media_items WHERE id = $1', [itemId])).rows[0]?.state ?? 'missing', what);

  router.post('/:id/items/:itemId/submit', ...asManager, h(async (req, res) => {
    const f = await find(req, res);
    if (!f) return;
    if (f.item.state !== 'draft') return wrong(res, f.item.state, 'only a draft can be submitted');
    if (CLOSED.includes(f.o.status)) return conflict(res, 'INVALID_STATE', `Objective is ${f.o.status}`);
    if (instagramWithoutFacebook(f.item.channels)) return fbRequired(res, 409);
    const [view] = await readItems(db, f.o, f.item.id);
    const missing = incompleteReasons(view);
    if (missing.length) return conflict(res, 'INCOMPLETE', `Post needs ${missing.join(', ')} before it can be submitted`);
    if (view.kind === 'reel') {
      // The render must still be finished in Asset Studio.
      const r = await studio.reelViewUrl(view.reel.render_id, req.headers.authorization!);
      if (!r.ok) return res.status(r.kind === 'forbidden' ? 403 : r.kind === 'error' ? 502 : 409).json({ code: r.kind === 'error' ? 'STUDIO_ERROR' : r.kind === 'forbidden' ? 'FORBIDDEN' : 'INCOMPLETE', message: `The Reel is not ready. ${r.message}` });
    }
    const { rows } = await db.query(`UPDATE media_items SET state = 'pending_approval', updated_at = NOW() WHERE id = $1 AND state = 'draft' RETURNING id`, [f.item.id]);
    if (!rows[0]) return whyNot(res, f.item.id, 'only a draft can be submitted');
    await event(f.o.id, f.item.id, 'submitted', req.user.oid);
    return res.json((await readItems(db, f.o, f.item.id))[0]);
  }));

  // Admin only. approved_by is always the caller's token; anything in the body is ignored.
  router.post('/:id/items/:itemId/approve', ...asAdmin, h(async (req, res) => {
    const f = await find(req, res);
    if (!f) return;
    if (CLOSED.includes(f.o.status)) return conflict(res, 'INVALID_STATE', `Objective is ${f.o.status}`);
    if (instagramWithoutFacebook(f.item.channels)) return fbRequired(res, 409);
    const { rows } = await db.query(
      `UPDATE media_items SET state = 'approved', approved_by = $2, rejected_reason = NULL, updated_at = NOW()
       WHERE id = $1 AND state = 'pending_approval' RETURNING id`,
      [f.item.id, req.user.oid]
    );
    if (!rows[0]) return whyNot(res, f.item.id, 'only a pending post can be approved');
    // Approval starts clean. A stray 'scheduled' row from a race must not fire on new content.
    const stray = await db.query(`UPDATE media_item_schedules SET state = 'cancelled', updated_at = NOW() WHERE item_id = $1 AND state = 'scheduled' RETURNING channel`, [f.item.id]);
    for (const r of stray.rows) await deps.scheduler?.remove(f.o.id, r.channel, f.item.id).catch(() => undefined);
    await event(f.o.id, f.item.id, 'approved', req.user.oid);
    return res.json((await readItems(db, f.o, f.item.id))[0]);
  }));

  router.post('/:id/items/:itemId/reject', ...asAdmin, h(async (req, res) => {
    const reason = req.body?.reason;
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) return bad(res, 'reason is required (up to 1000 characters)');
    const f = await find(req, res);
    if (!f) return;
    const { rows } = await db.query(
      `UPDATE media_items SET state = 'rejected', rejected_reason = $2, updated_at = NOW() WHERE id = $1 AND state = 'pending_approval' RETURNING id`,
      [f.item.id, reason.trim()]
    );
    if (!rows[0]) return whyNot(res, f.item.id, 'only a pending post can be rejected');
    await event(f.o.id, f.item.id, 'rejected', req.user.oid, reason.trim());
    return res.json((await readItems(db, f.o, f.item.id))[0]);
  }));

  // Pull a submission back before anyone decides on it.
  router.post('/:id/items/:itemId/withdraw', ...asManager, h(async (req, res) => {
    const f = await find(req, res);
    if (!f) return;
    const { rows } = await db.query(`UPDATE media_items SET state = 'draft', updated_at = NOW() WHERE id = $1 AND state = 'pending_approval' RETURNING id`, [f.item.id]);
    if (!rows[0]) return whyNot(res, f.item.id, 'only a pending post can be withdrawn');
    await event(f.o.id, f.item.id, 'withdrawn', req.user.oid);
    return res.json((await readItems(db, f.o, f.item.id))[0]);
  }));

  // Back to draft: from a rejection, or from an approval (then it must be approved again).
  router.post('/:id/items/:itemId/revise', ...asManager, h(async (req, res) => {
    const f = await find(req, res);
    if (!f) return;
    if (!['rejected', 'approved'].includes(f.item.state)) return wrong(res, f.item.state, 'only a rejected or approved post can be revised');
    if (CLOSED.includes(f.o.status)) return conflict(res, 'INVALID_STATE', `Objective is ${f.o.status}`);
    if (f.item.state === 'approved') {
      // A fire that was cut off stays 'firing'. Past the stale time it counts as unknown (same rule as the schedules).
      await db.query(`UPDATE media_item_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW() WHERE item_id = $1 AND ${STALE_ITEM_FIRING_SQL}`, [f.item.id]);
      const busy = (await db.query(`SELECT state FROM media_item_schedules WHERE item_id = $1 AND state IN ('firing', 'unknown')`, [f.item.id])).rows;
      if (busy.length) return conflict(res, busy.some((r) => r.state === 'unknown') ? 'UNKNOWN_OUTCOME' : 'IN_PROGRESS', 'A post is going out now or may have gone out. Check the Page first');
      const live = (await db.query(`SELECT 1 FROM media_item_schedules WHERE item_id = $1 AND state = 'done' AND dry_run = FALSE`, [f.item.id])).rows.length;
      if (live) return conflict(res, 'ALREADY_POSTED', 'A channel has already been posted for real, so this post cannot be revised. Make a new post for the changes');
      // Database first: a fire that still arrives finds no 'scheduled' row and does nothing.
      const cancelled = await db.query(`UPDATE media_item_schedules SET state = 'cancelled', updated_at = NOW() WHERE item_id = $1 AND state IN ('scheduled', 'failed') RETURNING channel`, [f.item.id]);
      if ((await db.query(`SELECT 1 FROM media_item_schedules WHERE item_id = $1 AND state IN ('firing', 'unknown')`, [f.item.id])).rows.length) {
        return conflict(res, 'IN_PROGRESS', 'A post is going out now. Try again in a minute');
      }
      if (cancelled.rows.length && !deps.scheduler) return res.status(503).json({ code: 'NOT_CONFIGURED', message: 'Scheduling is not set up; cannot remove the timers' });
      for (const r of cancelled.rows) await deps.scheduler!.remove(f.o.id, r.channel, f.item.id);
    }
    const { rows } = await db.query(
      `UPDATE media_items SET state = 'draft', approved_by = NULL, updated_at = NOW()
       WHERE id = $1 AND state IN ('rejected', 'approved')
         AND NOT EXISTS (SELECT 1 FROM media_item_schedules WHERE item_id = $1 AND (state IN ('firing', 'unknown', 'scheduled') OR (state = 'done' AND dry_run = FALSE)))
       RETURNING id`,
      [f.item.id]
    );
    if (!rows[0]) return conflict(res, 'IN_PROGRESS', 'A post or a new schedule appeared while revising. The post was not changed; check it and try again');
    await event(f.o.id, f.item.id, 'revised', req.user.oid, f.item.state === 'rejected' ? 'from rejected' : 'from approved');
    return res.json((await readItems(db, f.o, f.item.id))[0]);
  }));

  // Takes a post whose live copy was deleted out of its objective. The row stays (state 'removed') so history keeps it.
  // It refuses while any copy is live or pending, or a schedule is waiting, so it can never hide a live post.
  router.post('/:id/items/:itemId/remove', ...asManager, h(async (req, res) => {
    const f = await find(req, res);
    if (!f) return;
    if (!['posted', 'approved'].includes(f.item.state)) return wrong(res, f.item.state, 'only a posted or approved post can be removed');
    const live = (await db.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'deleted') AS deleted, COUNT(*) FILTER (WHERE status IN ('published', 'pending', 'unknown')) AS live
         FROM published_posts WHERE post_id = $1`, [f.item.id])).rows[0];
    if (Number(live.live) > 0) return conflict(res, 'INVALID_STATE', 'A live copy of this post still exists. Delete it from Facebook or Instagram first');
    if (Number(live.deleted) === 0) return conflict(res, 'INVALID_STATE', 'This post has no deleted live copy. Only a post that was deleted can be removed');
    const open = (await db.query(`SELECT 1 FROM media_item_schedules WHERE item_id = $1 AND state IN ('scheduled', 'firing')`, [f.item.id])).rows.length;
    if (open) return conflict(res, 'INVALID_STATE', 'This post is still scheduled. Cancel the schedule first');
    const { rows } = await db.query(`UPDATE media_items SET state = 'removed', updated_at = NOW() WHERE id = $1 AND state IN ('posted', 'approved') RETURNING id`, [f.item.id]);
    if (!rows[0]) return whyNot(res, f.item.id, 'only a posted or approved post can be removed');
    await event(f.o.id, f.item.id, 'removed', req.user.oid, 'Removed after its live post was deleted');
    return res.json((await readItems(db, f.o, f.item.id))[0]);
  }));

  router.get('/:id/items/:itemId/history', ...asTeam, h(async (req, res) => {
    const f = await find(req, res);
    if (!f) return;
    const { rows } = await db.query(
      `SELECT action, actor, reason, created_at FROM (
         SELECT action, actor, reason, created_at FROM media_item_events WHERE item_id = $1
         UNION ALL
         SELECT 'post_deleted', NULL::uuid, channel, updated_at FROM published_posts WHERE post_id = $1 AND status = 'deleted'
       ) e ORDER BY created_at, action`,
      [f.item.id]
    );
    return res.json({ data: rows });
  }));
}

