// Schedule and Post now for a media item. Rows live in media_item_schedules, keyed (item, channel). Post now is a
// schedule row for this moment, fired through the same claim, key and state machine as a timer, so Post now and a
// timer can never both post a channel: the row is the lock. Real posting needs an explicit dry_run: false.
import type { Response, Router } from 'express';
import { bad, conflict, fbRequired, h, itemNotFound, objNotFound, UUID_RE } from './common.js';
import { fireItem, itemReelFields, POSTABLE, STALE_ITEM_FIRING_SQL } from './item-fire.js';
import { parseSchedule } from '../schedule-rules.js';
import { facebookFirst, instagramWithoutFacebook } from './validate.js';
import type { Ctx } from './router.js';

export { STALE_ITEM_FIRING_SQL };

/** Fire results that let Instagram go on: Facebook is live, planned (dry run) or being made by the Publisher (a Reel). */
const FB_OK = ['posted', 'dry_run_done', 'processing'];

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
    if (instagramWithoutFacebook(t.p.channels)) return fbRequired(res, 409); // saved before the Facebook-first rule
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
    if (parsed.times.instagram && parsed.times.facebook && parsed.times.instagram < parsed.times.facebook) return bad(res, 'Instagram cannot be scheduled before Facebook. Facebook posts first.');
    const existing = new Map((await list(p.id)).map((r) => [r.channel, r]));
    for (const channel of p.channels as string[]) {
      const row = existing.get(channel);
      if (row?.state === 'firing') return conflict(res, 'IN_PROGRESS', `${channel} is posting right now`);
      if (row?.state === 'unknown') return conflict(res, 'UNKNOWN_OUTCOME', `It is not known if ${channel} went out. Check the Page first`);
      if (row?.state === 'done' && !row.dry_run) return conflict(res, 'ALREADY_POSTED', `${channel} was already posted`);
    }
    for (const channel of facebookFirst(p.channels)) {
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

  // Clear a stale 'failed' or 'unknown' row off Today. It marks the row cancelled and never posts or calls Meta.
  // A channel with a live or pending published_posts row is refused: that post exists, so the row is not stale.
  router.post('/:id/items/:itemId/schedule/dismiss', ...asManager, h(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const only = req.body?.channel;
    if (only !== undefined && only !== 'facebook' && only !== 'instagram') return bad(res, 'channel must be facebook or instagram');
    const params: unknown[] = [t.p.id];
    if (only) params.push(only);
    const { rows } = await db.query(
      `UPDATE media_item_schedules s
          SET state = 'cancelled', reuse_key = FALSE, updated_at = NOW(),
              result = jsonb_build_object('dismissed', TRUE, 'was', s.state, 'was_result', s.result)
        WHERE s.item_id = $1${only ? ' AND s.channel = $2' : ''} AND s.state IN ('failed', 'unknown')
          AND NOT EXISTS (SELECT 1 FROM published_posts p WHERE p.post_id = s.item_id AND p.channel = s.channel AND p.status IN ('published', 'pending'))
        RETURNING s.channel`,
      params
    );
    if (!rows.length) {
      const now = await list(t.p.id);
      if (now.some((r) => r.state === 'firing')) return conflict(res, 'IN_PROGRESS', 'A channel is posting right now');
      return conflict(res, 'NOTHING_TO_DISMISS', 'No failed or unknown post here, or a live post exists for it');
    }
    await event(t.o.id, t.p.id, 'schedule_dismissed', req.user.oid);
    console.log(JSON.stringify({ message: 'schedule dismissed', objective: t.o.id, item: t.p.id, by: req.user.oid, channels: rows.map((r) => r.channel) }));
    return res.json({ data: await list(t.p.id) });
  }));

  // "Does Instagram accept the music?" One practice container at Meta (the Publisher's dry_run "container", admin only).
  // It is never published: no media_publish, no schedule row, nothing is saved here. The container expires by itself.
  router.post('/:id/items/:itemId/music-check', ...asManager, h(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const { o, p } = t;
    if (p.kind !== 'reel') return conflict(res, 'INVALID_STATE', 'Only a Reel has music');
    if (!p.channels.includes('instagram')) return conflict(res, 'INVALID_STATE', 'Music is only used on Instagram. This Reel does not go to Instagram');
    if (!p.caption?.trim()) return conflict(res, 'INCOMPLETE', 'The Reel needs a caption first');
    const authorization = req.headers.authorization!;
    const f = await itemReelFields(db, deps.studio, p.id, authorization);
    if (!f.ok) return conflict(res, 'INCOMPLETE', f.message);
    if (!f.reel.audio) return conflict(res, 'NO_MUSIC', 'No music is chosen for this Reel, so there is nothing to check');
    let out;
    try {
      out = await deps.publisher.publish({ campaign_id: o.id, item_id: p.id, caption: p.caption, variants: [], targets: ['instagram'], kind: 'reel', reel: f.reel, dry_run: 'container' }, authorization);
    } catch {
      return res.status(502).json({ code: 'PUBLISHER_UNREACHABLE', message: 'The Publisher did not answer. Nothing was posted.' });
    }
    const c = out.body?.container;
    if (out.status === 200 && c) {
      const accepted = c.status_code === 'FINISHED';
      const waiting = c.status_code === 'IN_PROGRESS';
      return res.json({
        accepted: waiting ? null : accepted,
        status_code: c.status_code ?? null,
        message: accepted ? 'Music accepted by Instagram. Nothing was posted.'
          : waiting ? 'Instagram is still checking. Run the check again in a minute. Nothing was posted.'
          : `Instagram did not accept this Reel (${c.status_code}${c.status ? `: ${c.status}` : ''}). Nothing was posted.`,
        audio_configuration: c.audio_configuration ?? null,
        copyright_check_status: c.copyright_check_status ?? null,
      });
    }
    const message = typeof out.body?.message === 'string' ? out.body.message : `The Publisher answered ${out.status}`;
    return res.status(out.status === 403 ? 403 : 502).json({ code: out.status === 403 ? 'FORBIDDEN' : 'MUSIC_REFUSED', message: `${message}${out.status === 403 ? '' : ' Nothing was posted.'}` });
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
    for (const channel of facebookFirst(p.channels)) {
      // Facebook first. If Facebook did not post (or is not being made), Instagram is not even scheduled.
      if (channel === 'instagram' && results.facebook && !FB_OK.includes(results.facebook)) { results[channel] = 'skipped:facebook_not_posted'; continue; }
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

  // Retry ONE channel whose row is 'failed' (a definite failure: nothing went out). A new attempt number means a new Publisher
  // key. An 'unknown' row is never retried: that post may exist. Retrying Instagram never touches Facebook. Retrying Facebook
  // and getting it live re-opens an Instagram row that was held because Facebook did not post.
  router.post('/:id/items/:itemId/retry', ...asManager, h(async (req, res) => {
    const channel = req.body?.channel;
    if (channel !== 'facebook' && channel !== 'instagram') return bad(res, 'channel must be facebook or instagram');
    const requested = req.body?.dry_run;
    if (requested !== undefined && typeof requested !== 'boolean') return bad(res, 'dry_run must be true or false');
    const dryRun = requested !== false;
    const t = await target(req, res);
    if (!t) return;
    const { o, p } = t;
    if (postable(res, t)) return;
    if (!(p.channels as string[]).includes(channel)) return conflict(res, 'INVALID_STATE', `This post does not go to ${channel}`);
    const now = await list(p.id);
    if (now.some((r) => r.channel === channel && r.state === 'unknown')) return conflict(res, 'UNKNOWN_OUTCOME', `It is not known if ${channel} went out. Check the Page first`);
    const reopen = (c: string, held: boolean) => db.query(
      `UPDATE media_item_schedules SET scheduled_at = NOW(), state = 'scheduled', ${held ? '' : 'dry_run = $3, scheduled_by = $4,'} fired_at = NULL, result = NULL, reuse_key = FALSE, updated_at = NOW()
        WHERE item_id = $1 AND channel = $2 AND ${held ? `state = 'cancelled' AND result->>'code' = 'FB_NOT_POSTED'` : `state = 'failed'`} RETURNING dry_run`,
      held ? [p.id, c] : [p.id, c, dryRun, req.user.oid]
    );
    const { rows } = await reopen(channel, false);
    if (!rows[0]) return conflict(res, 'NOT_FAILED', `${channel} did not fail, so there is nothing to retry`);
    await event(o.id, p.id, 'retry', req.user.oid);
    const fireDeps = { db, studio: deps.studio, publisher: deps.publisher, serviceKey: '', scheduler: deps.scheduler, authorization: req.headers.authorization };
    const results: Record<string, string> = {};
    results[channel] = await fireItem(fireDeps, { campaign_id: o.id, item_id: p.id, channel });
    if (channel === 'facebook' && FB_OK.includes(results.facebook)) {
      const held = await reopen('instagram', true);
      if (held.rows[0]) results.instagram = await fireItem(fireDeps, { campaign_id: o.id, item_id: p.id, channel: 'instagram' });
    }
    return res.json({ results, data: await list(p.id) });
  }));
}
