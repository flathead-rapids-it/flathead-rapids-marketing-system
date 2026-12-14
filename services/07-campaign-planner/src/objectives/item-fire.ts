// What runs when a media item's schedule time comes, or when someone presses Post now. One channel at a time, with
// the same safety as the old fire: approved check, one claim statement, idempotency key. It never throws: a thrown
// error would make the caller retry. The Publisher key is `<item id>:<channel>:<attempt>` and the Publisher stores the
// item id as published_posts.post_id and the objective id as campaign_id.
import type { Db } from '@frys/db';
import { mintServiceToken } from '@frys/auth-middleware';
import type { PublisherClient, ReelPayload, StudioClient } from '../clients.js';
import type { SchedulerPort } from '../scheduler.js';
import { ITEM_REEL_COLS } from './item-store.js';

export interface ItemFireDeps {
  db: Pick<Db, 'query'>;
  studio: StudioClient;
  publisher: PublisherClient;
  serviceKey: string;
  scheduler?: SchedulerPort;
  remainingMs?: () => number;
  /** A person pressed Post now: use their own token instead of minting one. */
  authorization?: string;
}

export type FireResult =
  | 'posted'
  | 'dry_run_done'
  | 'processing' // a Reel: the Publisher is making it and settles the row later
  | 'failed'
  | 'unknown'
  | 'skipped:not_scheduled' // cancelled, already fired, or no such schedule: a repeat fire lands here
  | 'skipped:not_approved'
  | 'skipped:too_early' // an old timer firing after the time was changed
  | 'waiting:facebook' // Instagram is due but Facebook has not posted yet: the timer was moved a few minutes on
  | 'skipped:facebook_not_posted' // Instagram held: Facebook did not post (cancelled with held: true, code FB_NOT_POSTED)
  | 'skipped:error';

const MIN_TIME_LEFT_MS = 8000;
/** Instagram waits for Facebook at most this long past its own time, checking every few minutes. A Reel can take up to 30 minutes. */
const FB_WAIT_MAX_MS = 90 * 60_000;
const FB_WAIT_RECHECK_MS = 3 * 60_000;
const EARLY_GRACE_SECONDS = 120;
/** Objective states that allow posting. A paused, ended or archived objective posts nothing. */
export const POSTABLE = ['draft', 'active'];
const log = (message: string, extra: Record<string, unknown>) => console.log(JSON.stringify({ message, via: 'scheduler', ...extra }));

/** A 'firing' row whose fire was cut off is 'unknown' after 5 minutes (30 for a Reel job). */
export const STALE_ITEM_FIRING_SQL = `state = 'firing' AND fired_at < NOW() - CASE WHEN result->>'reel_job' = 'true' THEN INTERVAL '30 minutes' ELSE INTERVAL '5 minutes' END`;

/** The item is 'posted' once every one of its channels has posted for real. */
export async function markItemPostedIfAllDone(db: Pick<Db, 'query'>, itemId: string): Promise<void> {
  await db.query(
    `UPDATE media_items SET state = 'posted', updated_at = NOW()
      WHERE id = $1 AND state = 'approved'
        AND jsonb_array_length(channels) <= (SELECT COUNT(*) FROM media_item_schedules s WHERE s.item_id = $1 AND s.state = 'done' AND s.dry_run = FALSE)`,
    [itemId]
  );
}

/** The Publisher fields for a Reel item: the saved row plus a fresh signed link for the file. */
export async function itemReelFields(db: Pick<Db, 'query'>, studio: StudioClient, itemId: string, authorization: string):
  Promise<{ ok: true; reel: ReelPayload } | { ok: false; message: string }> {
  const row = (await db.query(`SELECT ${ITEM_REEL_COLS} FROM media_item_reels WHERE item_id = $1`, [itemId])).rows[0];
  if (!row) return { ok: false, message: 'Post has no reel' };
  const r = await studio.reelViewUrl(row.render_id, authorization);
  if (!r.ok) return { ok: false, message: `${r.message} (${row.render_id})` };
  const reel: ReelPayload = { render_id: row.render_id, video_url: r.url, storage_key: r.storage_key, share_to_feed: row.share_to_feed, is_ai_generated: row.is_ai_generated };
  if (row.cover_ms !== null) reel.cover_ms = row.cover_ms;
  if (row.audio_id) reel.audio = { audio_id: row.audio_id, audio_volume: row.audio_volume, video_volume: row.video_volume };
  return { ok: true, reel };
}

export async function fireItem(deps: ItemFireDeps, event: { campaign_id?: unknown; item_id?: unknown; channel?: unknown }): Promise<FireResult> {
  const { db, studio, publisher } = deps;
  const objectiveId = String(event.campaign_id ?? '').toLowerCase();
  const itemId = String(event.item_id ?? '').toLowerCase();
  const channel = String(event.channel ?? '');
  const tag = { objective: objectiveId, item: itemId, channel };
  try {
    const sched = (await db.query('SELECT * FROM media_item_schedules WHERE item_id = $1 AND channel = $2 AND objective_id = $3', [itemId, channel, objectiveId])).rows[0];
    if (!sched || sched.state !== 'scheduled') {
      log('scheduled item skipped: not scheduled', { ...tag, state: sched?.state ?? null });
      return 'skipped:not_scheduled';
    }
    if (new Date(sched.scheduled_at).getTime() > Date.now() + EARLY_GRACE_SECONDS * 1000) {
      // The timer was lost or moved without the row. Put it back so the post still happens.
      await deps.scheduler?.set(objectiveId, channel, new Date(sched.scheduled_at), itemId, true).catch(() => undefined);
      log('scheduled item skipped: too early, timer set again', { ...tag, scheduled_at: sched.scheduled_at });
      return 'skipped:too_early';
    }
    const item = (await db.query(
      `SELECT i.id, i.kind, i.caption, i.channels, i.state, o.status AS objective_status
         FROM media_items i JOIN objectives o ON o.id = i.objective_id WHERE i.id = $1 AND i.objective_id = $2`,
      [itemId, objectiveId]
    )).rows[0];
    if (!item || item.state !== 'approved' || !POSTABLE.includes(item.objective_status) || !(item.channels ?? []).includes(channel)) {
      // A post that is fine but due while its objective is paused is held, not dropped: still 'cancelled' (no new state),
      // but marked so a person can see it and post or reschedule it. Resume never posts it by itself.
      // shortcut: the row stays 'cancelled', so Resume does not re-arm it; the Today list (P-3) shows held rows.
      const held = !!item && item.state === 'approved' && item.objective_status === 'paused' && (item.channels ?? []).includes(channel);
      const result = held
        ? { code: 'PAUSED', held: true, message: 'Held while paused. Nothing was posted.' }
        : { code: 'NOT_APPROVED', message: `Post is ${item?.state ?? 'missing'} and objective is ${item?.objective_status ?? 'missing'}; nothing was posted` };
      await db.query(
        `UPDATE media_item_schedules SET state = 'cancelled', result = $3::jsonb, updated_at = NOW() WHERE item_id = $1 AND channel = $2 AND state = 'scheduled'`,
        [itemId, channel, JSON.stringify(result)]
      );
      log(held ? 'scheduled item held: objective paused' : 'scheduled item skipped: not approved or objective not active', { ...tag, state: item?.state ?? null, objective: item?.objective_status ?? null });
      return 'skipped:not_approved';
    }

    // Facebook first. Instagram fires only when the Facebook row of the same item is done (or is a Reel the Publisher is making:
    // its poller then holds Instagram back until Facebook is live). Facebook still due: wait and look again. Anything else: hold.
    if (channel === 'instagram') {
      const holdIg = async (code: string, message: string) => {
        await db.query(
          `UPDATE media_item_schedules SET state = 'cancelled', result = $3::jsonb, updated_at = NOW() WHERE item_id = $1 AND channel = $2 AND state = 'scheduled'`,
          [itemId, channel, JSON.stringify({ code, held: true, message })]
        );
        log('scheduled item held: facebook did not post', { ...tag, code });
        return 'skipped:facebook_not_posted' as const;
      };
      if (!(item.channels ?? []).includes('facebook')) return holdIg('FB_REQUIRED', 'Instagram posts only after Facebook, and this post is not set for Facebook. Nothing was posted.');
      const fb = (await db.query(`SELECT state, dry_run, result FROM media_item_schedules WHERE item_id = $1 AND channel = 'facebook'`, [itemId])).rows[0];
      const fbOk = !!fb && ((fb.state === 'done' && (sched.dry_run || !fb.dry_run)) || (fb.state === 'firing' && item.kind === 'reel' && fb.result?.reel_job === true));
      if (!fbOk) {
        const waited = Date.now() - new Date(sched.scheduled_at).getTime();
        if (fb && ['scheduled', 'firing'].includes(fb.state) && waited < FB_WAIT_MAX_MS) {
          await deps.scheduler?.set(objectiveId, channel, new Date(Date.now() + FB_WAIT_RECHECK_MS), itemId, true).catch(() => undefined);
          log('scheduled item waits for facebook', { ...tag, facebook: fb.state });
          return 'waiting:facebook';
        }
        return holdIg('FB_NOT_POSTED', fb && ['scheduled', 'firing'].includes(fb.state)
          ? 'Facebook has not posted yet, so Instagram was held. Nothing was posted on Instagram.'
          : 'Facebook did not post, so Instagram was held. Nothing was posted on Instagram.');
      }
    }

    // One statement claims it. Two fires at once cannot both win. A previous unknown outcome reuses the attempt
    // number, so the Publisher sees the same key and cannot post twice.
    const claim = await db.query(
      `UPDATE media_item_schedules SET state = 'firing', fired_at = NOW(), updated_at = NOW(), attempts = CASE WHEN reuse_key THEN attempts ELSE attempts + 1 END
       WHERE item_id = $1 AND channel = $2 AND state = 'scheduled' RETURNING attempts, dry_run, scheduled_by`,
      [itemId, channel]
    );
    const mine = claim.rows[0];
    if (!mine) return 'skipped:not_scheduled';
    const attempt: number = mine.attempts;
    const settle = (state: 'done' | 'failed' | 'unknown', result: unknown) =>
      db.query(
        `UPDATE media_item_schedules SET state = $3, reuse_key = $4, result = $5::jsonb, updated_at = NOW() WHERE item_id = $1 AND channel = $2 AND state = 'firing'`,
        [itemId, channel, state, state === 'unknown', result === undefined ? null : JSON.stringify(result)]
      );

    // A token for this one objective, good for 5 minutes. The key itself never leaves this Lambda.
    const authorization = deps.authorization ?? `Bearer ${mintServiceToken(mine.scheduled_by, objectiveId, deps.serviceKey)}`;
    const outOfTime = () => deps.remainingMs !== undefined && deps.remainingMs() < MIN_TIME_LEFT_MS;
    const giveUp = async () => {
      await settle('failed', { code: 'TIMEOUT', message: 'Ran out of time before posting. Nothing was posted.' });
      log('scheduled item failed: out of time', tag);
      return 'failed' as const;
    };
    const reel = item.kind === 'reel';
    const assets = reel ? { rows: [] as { asset_variant_id: string }[] } : await db.query('SELECT asset_variant_id FROM media_item_assets WHERE item_id = $1 ORDER BY position, added_at', [itemId]);
    const has = reel ? (await db.query('SELECT 1 FROM media_item_reels WHERE item_id = $1', [itemId])).rows.length > 0 : assets.rows.length > 0;
    if (!has || !item.caption?.trim()) {
      await settle('failed', { code: 'INCOMPLETE', message: 'Post has no photo (or reel) or caption' });
      log('scheduled item failed: incomplete', tag);
      return 'failed';
    }
    const variants: { variant_id: string; image_url: string; storage_key: string }[] = [];
    for (const a of assets.rows) {
      if (outOfTime()) return giveUp();
      const r = await studio.viewUrl(a.asset_variant_id, authorization);
      if (!r.ok) {
        await settle('failed', { code: 'VARIANT_UNAVAILABLE', message: `${r.message} (${a.asset_variant_id})` });
        log('scheduled item failed: image unavailable', { ...tag, kind: r.kind });
        return 'failed';
      }
      variants.push({ variant_id: a.asset_variant_id, image_url: r.url, storage_key: r.storage_key });
    }
    let reelPart: Record<string, unknown> = {};
    if (reel) {
      if (outOfTime()) return giveUp();
      const f = await itemReelFields(db, studio, itemId, authorization);
      if (!f.ok) {
        await settle('failed', { code: 'VARIANT_UNAVAILABLE', message: f.message });
        log('scheduled item failed: reel unavailable', tag);
        return 'failed';
      }
      reelPart = { kind: 'reel', reel: f.reel };
    }
    const payload = { campaign_id: objectiveId, item_id: itemId, caption: item.caption, variants, targets: [channel], ...reelPart };
    if (outOfTime()) return giveUp();

    if (mine.dry_run) {
      let out;
      try {
        out = await publisher.publish({ ...payload, dry_run: true }, authorization);
      } catch {
        await settle('failed', { code: 'PUBLISHER_UNREACHABLE', message: 'Publisher did not answer' });
        return 'failed';
      }
      if (out.status !== 200) {
        await settle('failed', { code: 'PUBLISH_FAILED', message: `Publisher answered ${out.status}`, publish: out.body });
        log('scheduled item dry run failed', { ...tag, status: out.status });
        return 'failed';
      }
      await settle('done', out.body);
      log('scheduled item dry run done', tag);
      return 'dry_run_done';
    }

    let out;
    try {
      out = await publisher.publish({ ...payload, dry_run: false, idempotency_key: `${itemId}:${channel}:${attempt}` }, authorization);
    } catch {
      await settle('unknown', { code: 'PUBLISH_UNKNOWN', message: 'Publisher did not answer. The post may or may not have gone out.' });
      log('scheduled item outcome unknown', tag);
      return 'unknown';
    }
    // 202: the Publisher is making the Reel. The row stays 'firing', marked reel_job (30 minutes before it counts as unknown).
    if (reel && out.status === 202 && out.body?.status === 'processing') {
      await db.query(`UPDATE media_item_schedules SET result = $3::jsonb, updated_at = NOW() WHERE item_id = $1 AND channel = $2 AND state = 'firing'`, [itemId, channel, JSON.stringify({ reel_job: true, publish: out.body })]);
      log('scheduled reel handed to the Publisher', tag);
      return 'processing';
    }
    const posts: { status?: string }[] = Array.isArray(out.body?.posts) ? out.body.posts : [];
    const answered = [200, 201, 409].includes(out.status) && posts.length > 0 && out.body?.dry_run !== true;
    if (answered && posts.some((p) => p.status === 'published')) {
      await settle('done', out.body);
      await markItemPostedIfAllDone(db, itemId);
      log('scheduled item published', tag);
      return 'posted';
    }
    // 503 NOT_CONFIGURED is thrown by the Publisher before it saves an attempt or calls Meta, so nothing was sent.
    // shortcut: this is the only 5xx treated as definite; any other 5xx stays unknown until the Publisher says more.
    // 409 FB_REQUIRED and IG_LIMIT are refusals before anything is saved or sent.
    const notSent = (out.status === 503 && out.body?.code === 'NOT_CONFIGURED') || (out.status === 409 && ['FB_REQUIRED', 'IG_LIMIT'].includes(out.body?.code));
    const definite = notSent || [400, 401, 403].includes(out.status) || (answered && posts.every((p) => p.status === 'failed'));
    const result = notSent ? { ...out.body, message: /Nothing was posted/.test(String(out.body.message)) ? out.body.message : `${out.body.message ?? 'The Publisher is not configured.'} Nothing was posted.` } : out.body;
    await settle(definite ? 'failed' : 'unknown', result);
    log('scheduled item not completed', { ...tag, status: out.status, code: out.body?.code, error: out.body?.message });
    return definite ? 'failed' : 'unknown';
  } catch (err) {
    log('scheduled item error', { ...tag, error: String((err as Error)?.message ?? err) });
    // If the claim was made, do not leave the row stuck in 'firing'. Unknown keeps the key for a retry.
    await db.query(`UPDATE media_item_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW() WHERE item_id = $1 AND channel = $2 AND state = 'firing'`, [itemId, channel]).catch(() => undefined);
    return 'skipped:error';
  }
}
