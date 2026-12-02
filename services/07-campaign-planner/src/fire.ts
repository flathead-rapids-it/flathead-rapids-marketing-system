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

/** The campaign is 'posted' once every one of its channels has posted for real. */
export async function markPostedIfAllDone(db: Pick<Db, 'query'>, id: string, targets: string[]): Promise<void> {
  const done = await db.query(`SELECT COUNT(*) AS n FROM campaign_schedules WHERE campaign_id = $1 AND state = 'done' AND dry_run = FALSE`, [id]);
  if (Number(done.rows[0]?.n) >= targets.length) {
    await db.query(`UPDATE campaigns SET status = 'posted', posted_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'approved'`, [id]);
  }
}

export async function fireScheduledPost(deps: FireDeps, event: { campaign_id?: unknown; channel?: unknown }): Promise<FireResult> {
  const { db, studio, publisher } = deps;
  const id = String(event.campaign_id ?? '');
  const channel = String(event.channel ?? '');
  const tag = { campaign: id, channel };
  try {
    const sched = (await db.query('SELECT * FROM campaign_schedules WHERE campaign_id = $1 AND channel = $2', [id, channel])).rows[0];
    if (!sched || sched.state !== 'scheduled') {
      log('scheduled post skipped: not scheduled', { ...tag, state: sched?.state ?? null });
      return 'skipped:not_scheduled';
    }
    if (new Date(sched.scheduled_at).getTime() > Date.now() + EARLY_GRACE_SECONDS * 1000) {
      // The timer was lost or moved without the row (a failed write). Put it back so the post still happens.
      await deps.scheduler?.set(id, channel, new Date(sched.scheduled_at)).catch(() => undefined);
      log('scheduled post skipped: too early, timer set again', { ...tag, scheduled_at: sched.scheduled_at });
      return 'skipped:too_early';
    }
    const c = (await db.query('SELECT id, status, caption, targets, publish_state, post_kind FROM campaigns WHERE id = $1', [id])).rows[0];
    if (!c || c.status !== 'approved' || !(c.targets ?? []).includes(channel)) {
      await db.query(
        `UPDATE campaign_schedules SET state = 'cancelled', result = $3::jsonb, updated_at = NOW()
         WHERE campaign_id = $1 AND channel = $2 AND state = 'scheduled'`,
        [id, channel, JSON.stringify({ code: 'NOT_APPROVED', message: `Campaign is ${c?.status ?? 'missing'}; nothing was posted` })]
      );
      log('scheduled post skipped: campaign is not approved', { ...tag, status: c?.status ?? null });
      return 'skipped:not_approved';
    }

    // One statement claims it. Two fires at once cannot both win. A previous unknown outcome
    // reuses the attempt number, so the Publisher sees the same key and cannot post twice.
    const claim = await db.query(
      `UPDATE campaign_schedules SET
         state = 'firing', fired_at = NOW(), updated_at = NOW(),
         attempts = CASE WHEN reuse_key THEN attempts ELSE attempts + 1 END
       WHERE campaign_id = $1 AND channel = $2 AND state = 'scheduled'
       RETURNING attempts, dry_run, scheduled_by`,
      [id, channel]
    );
    const mine = claim.rows[0];
    if (!mine) return 'skipped:not_scheduled';
    const attempt: number = mine.attempts;

    const settle = (state: 'done' | 'failed' | 'unknown', result: unknown) =>
      db.query(
        `UPDATE campaign_schedules SET state = $3, reuse_key = $4, result = $5::jsonb, updated_at = NOW()
         WHERE campaign_id = $1 AND channel = $2 AND state = 'firing'`,
        [id, channel, state, state === 'unknown', result === undefined ? null : JSON.stringify(result)]
      );

    // A Post now that is mid-flight or ended 'unknown' uses a different Publisher key, so a scheduled
    // post could repeat it. Refuse; a person checks the Page first. Dry runs post nothing and may go on.
    if (!mine.dry_run && ['in_flight', 'unknown'].includes(c.publish_state)) {
      await settle('failed', { code: 'BLOCKED', message: 'An earlier Post now may or may not have gone out. Check the Page, then schedule again. Nothing was posted.' });
      log('scheduled post blocked: earlier Post now unsettled', { ...tag, publish_state: c.publish_state });
      return 'failed';
    }

    // A token for this one campaign, good for 5 minutes. The key itself never leaves this Lambda.
    const authorization = `Bearer ${mintServiceToken(mine.scheduled_by, id, deps.serviceKey)}`;
    const outOfTime = () => deps.remainingMs !== undefined && deps.remainingMs() < MIN_TIME_LEFT_MS;
    const giveUp = async () => {
      await settle('failed', { code: 'TIMEOUT', message: 'Ran out of time before posting. Nothing was posted.' });
      log('scheduled post failed: out of time', tag);
      return 'failed' as const;
    };
    const reel = isReel(c);
    const assets = reel ? { rows: [] as { asset_variant_id: string }[] } : await db.query('SELECT asset_variant_id FROM campaign_assets WHERE campaign_id = $1 ORDER BY added_at', [id]);
    if (!(reel ? await hasContent(db, c) : assets.rows.length > 0) || !c.caption?.trim()) {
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
      const f = await reelFields(db, studio, id, authorization);
      if (!f.ok) {
        await settle('failed', { code: 'VARIANT_UNAVAILABLE', message: f.message });
        log('scheduled post failed: reel unavailable', tag);
        return 'failed';
      }
      reelPart = { kind: f.kind, reel: f.reel };
    }
    const payload = { campaign_id: id, caption: c.caption, variants, targets: [channel], ...reelPart };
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
      out = await publisher.publish({ ...payload, dry_run: false, idempotency_key: `${id}:${channel}:${attempt}` }, authorization);
    } catch {
      await settle('unknown', { code: 'PUBLISH_UNKNOWN', message: 'Publisher did not answer. The post may or may not have gone out.' });
      log('scheduled post outcome unknown', tag);
      return 'unknown';
    }
    // 202: the Publisher is making the Reel. The row stays 'firing', marked reel_job (30 minutes
    // before it counts as unknown). The Publisher settles it through POST /internal/schedules/.../settle.
    if (reel && out.status === 202 && out.body?.status === 'processing') {
      await db.query(
        `UPDATE campaign_schedules SET result = $3::jsonb, updated_at = NOW() WHERE campaign_id = $1 AND channel = $2 AND state = 'firing'`,
        [id, channel, JSON.stringify({ reel_job: true, publish: out.body })]
      );
      log('scheduled reel handed to the Publisher', tag);
      return 'processing';
    }
    const posts: { status?: string }[] = Array.isArray(out.body?.posts) ? out.body.posts : [];
    const answered = [200, 201, 409].includes(out.status) && posts.length > 0 && out.body?.dry_run !== true;
    if (answered && posts.some((p) => p.status === 'published')) {
      await settle('done', out.body);
      await markPostedIfAllDone(db, id, c.targets as string[]);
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
      .query(`UPDATE campaign_schedules SET state = 'unknown', reuse_key = TRUE, updated_at = NOW() WHERE campaign_id = $1 AND channel = $2 AND state = 'firing'`, [id, channel])
      .catch(() => undefined);
    return 'skipped:error';
  }
}
