// What runs when a schedule's time comes. Same safety as Post now (approved check, one claim,
// idempotency key), for ONE channel. It never throws: a thrown error would make the caller retry.
import type { Db } from '@frys/db';
import { mintServiceToken } from '@frys/auth-middleware';
import type { PublisherClient, StudioClient } from './clients.js';
import type { SchedulerPort } from './scheduler.js';
import { hasContent, isReel, reelFields } from './reel.js';

export interface FireDeps {
  db: Pick<Db, 'query'>;
  studio: StudioClient;
  publisher: PublisherClient;
  /** SCHEDULER_SERVICE_KEY. With the schedule's owner it forms the token the other services accept. */
  serviceKey: string;
  /** Used to put a timer back when one fires early. */
  scheduler?: SchedulerPort;
  /** Lambda time left, in ms. Under MIN_TIME_LEFT_MS before calling out, the post is given up cleanly. */
  remainingMs?: () => number;
  /** A person pressed Post now: use their own token for the other services instead of minting one. */
  authorization?: string;
}

const MIN_TIME_LEFT_MS = 8000;

export type FireResult =
  | 'posted'
  | 'dry_run_done'
  | 'processing' // a Reel: the Publisher is making it and settles the row later
  | 'failed'
  | 'unknown'
  | 'skipped:not_scheduled' // cancelled, already fired, or no such schedule: a repeat fire lands here
  | 'skipped:not_approved'
  | 'skipped:too_early' // an old timer firing after the time was changed
  | 'skipped:error';

// A timer may fire a little early or late, never by minutes. Anything earlier is a stale timer.
const EARLY_GRACE_SECONDS = 120;

// Logs name the campaign, channel and `via`, never a token or key.
const log = (message: string, extra: Record<string, unknown>) => console.log(JSON.stringify({ message, via: 'scheduler', ...extra }));

/**
 * The campaign is 'posted' once every channel of its own post, and of every extra post, has posted for real.
 * `targets` are the channels of the campaign's own post.
 */
export async function markPostedIfAllDone(db: Pick<Db, 'query'>, id: string, targets: string[]): Promise<void> {
  const done = await db.query(`SELECT COUNT(*) AS n FROM campaign_schedules WHERE campaign_id = $1 AND state = 'done' AND dry_run = FALSE`, [id]);
  if (Number(done.rows[0]?.n) < targets.length) return;
  const open = await db.query(
    `SELECT 1 FROM campaign_posts p
      WHERE p.campaign_id = $1 AND p.id <> p.campaign_id
        AND jsonb_array_length(p.channels) > (SELECT COUNT(*) FROM campaign_post_schedules s WHERE s.post_id = p.id AND s.state = 'done' AND s.dry_run = FALSE)
      LIMIT 1`,
    [id]
  );
  if (!open.rows.length) {
    await db.query(`UPDATE campaigns SET status = 'posted', posted_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'approved'`, [id]);
  }
}

export async function fireScheduledPost(deps: FireDeps, event: { campaign_id?: unknown; channel?: unknown; post_id?: unknown }): Promise<FireResult> {
  const { db, studio, publisher } = deps;
  const id = String(event.campaign_id ?? '');
  const channel = String(event.channel ?? '');
  // No post_id (every timer made before posts existed) or post_id = campaign_id: the campaign's own post, whose
  // schedule row, content and idempotency key are the legacy ones. Any other post_id is an extra post.
  const postId = event.post_id === undefined || event.post_id === null ? id : String(event.post_id).toLowerCase();
  const extra = postId !== id;
  // Table and key column are constants chosen here, never taken from the event.
  const S = extra ? { table: 'campaign_post_schedules', key: 'post_id' } : { table: 'campaign_schedules', key: 'campaign_id' };
  const tag = extra ? { campaign: id, post: postId, channel } : { campaign: id, channel };
  try {
    const sched = (await db.query(`SELECT * FROM ${S.table} WHERE ${S.key} = $1 AND channel = $2`, [postId, channel])).rows[0];
    if (!sched || sched.state !== 'scheduled') {
      log('scheduled post skipped: not scheduled', { ...tag, state: sched?.state ?? null });
      return 'skipped:not_scheduled';
    }
    if (new Date(sched.scheduled_at).getTime() > Date.now() + EARLY_GRACE_SECONDS * 1000) {
      // The timer was lost or moved without the row (a failed write). Put it back so the post still happens.
      await deps.scheduler?.set(id, channel, new Date(sched.scheduled_at), extra ? postId : undefined).catch(() => undefined);
      log('scheduled post skipped: too early, timer set again', { ...tag, scheduled_at: sched.scheduled_at });
      return 'skipped:too_early';
    }
    const c = (await db.query('SELECT id, status, caption, targets, publish_state, post_kind FROM campaigns WHERE id = $1', [id])).rows[0];
    // What is posted: the campaign's own fields for its own post, or the extra post's own caption, channels and kind.
    let content = c;
    if (extra && c) {
      const p = (await db.query('SELECT id, kind, caption, channels FROM campaign_posts WHERE id = $1 AND campaign_id = $2', [postId, id])).rows[0];
      content = p ? { ...c, caption: p.caption, targets: p.channels, post_kind: p.kind } : null;
    }
    if (!c || !content || c.status !== 'approved' || !(content.targets ?? []).includes(channel)) {
      await db.query(
        `UPDATE ${S.table} SET state = 'cancelled', result = $3::jsonb, updated_at = NOW()
         WHERE ${S.key} = $1 AND channel = $2 AND state = 'scheduled'`,
        [postId, channel, JSON.stringify({ code: 'NOT_APPROVED', message: `Campaign is ${c?.status ?? 'missing'}; nothing was posted` })]
      );
      log('scheduled post skipped: campaign is not approved', { ...tag, status: c?.status ?? null });
      return 'skipped:not_approved';
    }

    // One statement claims it. Two fires at once cannot both win. A previous unknown outcome
    // reuses the attempt number, so the Publisher sees the same key and cannot post twice.
    const claim = await db.query(
      `UPDATE ${S.table} SET
         state = 'firing', fired_at = NOW(), updated_at = NOW(),
         attempts = CASE WHEN reuse_key THEN attempts ELSE attempts + 1 END
       WHERE ${S.key} = $1 AND channel = $2 AND state = 'scheduled'
       RETURNING attempts, dry_run, scheduled_by`,
      [postId, channel]
    );
    const mine = claim.rows[0];
    if (!mine) return 'skipped:not_scheduled';
    const attempt: number = mine.attempts;

    const settle = (state: 'done' | 'failed' | 'unknown', result: unknown) =>
      db.query(
        `UPDATE ${S.table} SET state = $3, reuse_key = $4, result = $5::jsonb, updated_at = NOW()
         WHERE ${S.key} = $1 AND channel = $2 AND state = 'firing'`,
        [postId, channel, state, state === 'unknown', result === undefined ? null : JSON.stringify(result)]
      );

    // A Post now that is mid-flight or ended 'unknown' uses a different Publisher key, so a scheduled
    // post could repeat it. Refuse; a person checks the Page first. Dry runs post nothing and may go on.
    if (!extra && !mine.dry_run && ['in_flight', 'unknown'].includes(c.publish_state)) {
      await settle('failed', { code: 'BLOCKED', message: 'An earlier Post now may or may not have gone out. Check the Page, then schedule again. Nothing was posted.' });
      log('scheduled post blocked: earlier Post now unsettled', { ...tag, publish_state: c.publish_state });
      return 'failed';
    }

    // A token for this one campaign, good for 5 minutes. The key itself never leaves this Lambda.
    const authorization = deps.authorization ?? `Bearer ${mintServiceToken(mine.scheduled_by, id, deps.serviceKey)}`;
    const outOfTime = () => deps.remainingMs !== undefined && deps.remainingMs() < MIN_TIME_LEFT_MS;
    const giveUp = async () => {
      await settle('failed', { code: 'TIMEOUT', message: 'Ran out of time before posting. Nothing was posted.' });
      log('scheduled post failed: out of time', tag);
      return 'failed' as const;
    };
    const reel = isReel(content);
    const assets = reel
      ? { rows: [] as { asset_variant_id: string }[] }
      : extra
        ? await db.query('SELECT asset_variant_id FROM campaign_post_assets WHERE post_id = $1 ORDER BY position, added_at', [postId])
        : await db.query('SELECT asset_variant_id FROM campaign_assets WHERE campaign_id = $1 ORDER BY added_at', [id]);
    const has = reel
      ? extra
        ? (await db.query('SELECT 1 FROM campaign_post_reels WHERE post_id = $1', [postId])).rows.length > 0
        : await hasContent(db, c)
      : assets.rows.length > 0;
    if (!has || !content.caption?.trim()) {
      await settle('failed', { code: 'INCOMPLETE', message: 'Campaign has no assets (or reel) or caption' });
      log('scheduled post failed: incomplete', tag);
      return 'failed';
    }
    const variants: { variant_id: string; image_url: string; storage_key: string }[] = [];
    for (const a of assets.rows) {
      if (outOfTime()) return giveUp();
      const r = await studio.viewUrl(a.asset_variant_id, authorization);
      if (!r.ok) {
        await settle('failed', { code: 'VARIANT_UNAVAILABLE', message: `${r.message} (${a.asset_variant_id})` });
        log('scheduled post failed: image unavailable', { ...tag, kind: r.kind });
        return 'failed';
      }
      variants.push({ variant_id: a.asset_variant_id, image_url: r.url, storage_key: r.storage_key });
    }
    let reelPart: Record<string, unknown> = {};
    if (reel) {
      if (outOfTime()) return giveUp();
      const f = await reelFields(db, studio, postId, authorization, extra);
      if (!f.ok) {
        await settle('failed', { code: 'VARIANT_UNAVAILABLE', message: f.message });
        log('scheduled post failed: reel unavailable', tag);
        return 'failed';
      }
      reelPart = { kind: f.kind, reel: f.reel };
    }
    const payload = { campaign_id: id, ...(extra ? { post_id: postId } : {}), caption: content.caption, variants, targets: [channel], ...reelPart };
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
        log('scheduled dry run failed', { ...tag, status: out.status });
        return 'failed';
      }
      await settle('done', out.body);
      log('scheduled dry run done', tag);
      return 'dry_run_done';
    }

    let out;
    try {
      out = await publisher.publish({ ...payload, dry_run: false, idempotency_key: `${postId}:${channel}:${attempt}` }, authorization);
    } catch {
      await settle('unknown', { code: 'PUBLISH_UNKNOWN', message: 'Publisher did not answer. The post may or may not have gone out.' });
      log('scheduled post outcome unknown', tag);
      return 'unknown';
    }
    // 202: the Publisher is making the Reel. The row stays 'firing', marked reel_job (30 minutes
    // before it counts as unknown). The Publisher settles it through POST /internal/schedules/.../settle.
    if (reel && out.status === 202 && out.body?.status === 'processing') {
      await db.query(
        `UPDATE ${S.table} SET result = $3::jsonb, updated_at = NOW() WHERE ${S.key} = $1 AND channel = $2 AND state = 'firing'`,
        [postId, channel, JSON.stringify({ reel_job: true, publish: out.body })]
      );
      log('scheduled reel handed to the Publisher', tag);
      return 'processing';
    }
    const posts: { status?: string }[] = Array.isArray(out.body?.posts) ? out.body.posts : [];
    const answered = [200, 201, 409].includes(out.status) && posts.length > 0 && out.body?.dry_run !== true;
    if (answered && posts.some((p) => p.status === 'published')) {
      await settle('done', out.body);
      await markPostedIfAllDone(db, id, (c.targets ?? []) as string[]);
      log('scheduled post published', tag);
      return 'posted';
    }
    const definite = [400, 401, 403].includes(out.status) || (answered && posts.every((p) => p.status === 'failed'));
    await settle(definite ? 'failed' : 'unknown', out.body);
    // Safe to log: the Publisher scrubs its messages.
    log('scheduled post not completed', { ...tag, status: out.status, code: out.body?.code, error: out.body?.message });
    return definite ? 'failed' : 'unknown';
  } catch (err) {
    // A database error can carry connection details: log the message only.
    log('scheduled post error', { ...tag, error: String((err as Error)?.message ?? err) });
    // If the claim was made, do not leave the row stuck in 'firing'. Unknown keeps the key for a retry.
    await db
      .query(`UPDATE ${S.table} SET state = 'unknown', reuse_key = TRUE, updated_at = NOW() WHERE ${S.key} = $1 AND channel = $2 AND state = 'firing'`, [postId, channel])
      .catch(() => undefined);
    return 'skipped:error';
  }
}
