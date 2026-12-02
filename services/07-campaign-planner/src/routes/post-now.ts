import type { RequestHandler, Router } from 'express';
import type { AuthUser } from '@frys/auth-middleware';
import { hasContent, isReel, reelFields } from '../reel.js';
import { COLS, bad, h, notFound, type Deps } from './campaigns.js';

// A post that has been "in flight" this long is treated as lost (the Lambda is cut at 29 s).
const STALE_IN_FLIGHT_SECONDS = 120;
// A Reel is made in the background by the Publisher (minutes), so one that says reel_job waits 30 minutes.
const STALE_REEL_MINUTES = 30;

interface Helpers {
  deps: Deps;
  load: (id: string, user: AuthUser) => Promise<any>;
  audit: (campaignId: string, action: string, actor: string, reason?: string) => Promise<unknown>;
}

export function registerPostNow(router: Router, guard: RequestHandler[], { deps, load, audit }: Helpers): void {
  const { db, studio, publisher } = deps;

  router.post('/:id/post-now', ...guard, h(async (req, res) => {
    const requested = req.body?.dry_run;
    if (requested !== undefined && typeof requested !== 'boolean') return bad(res, 'dry_run must be true or false');
    // Real posting needs an explicit false. Anything else is a dry run.
    const dryRun = requested !== false;

    const c = await load(req.params.id, req.user);
    if (!c) return notFound(res);
    if (c.status !== 'approved') {
      return res.status(409).json({ code: 'INVALID_STATE', message: `Campaign is ${c.status}; only an approved campaign can be posted` });
    }
    const reel = isReel(c);
    const assets = reel ? { rows: [] as { asset_variant_id: string }[] } : await db.query('SELECT asset_variant_id FROM campaign_assets WHERE campaign_id = $1 ORDER BY added_at', [c.id]);
    if (!(reel ? await hasContent(db, c) : assets.rows.length > 0) || !c.targets?.length || !c.caption?.trim()) {
      return res.status(409).json({ code: 'INCOMPLETE', message: 'Campaign has no assets (or reel), targets or caption' });
    }

    // A real post must not run beside a schedule: it could post a channel twice.
    if (!dryRun) {
      const sched = await db.query(
        `SELECT channel FROM campaign_schedules WHERE campaign_id = $1 AND (state IN ('scheduled', 'firing', 'unknown') OR (state = 'done' AND dry_run = FALSE))`,
        [c.id]
      );
      if (sched.rows.length) {
        return res.status(409).json({ code: 'SCHEDULED', message: 'This campaign has a schedule, or a scheduled post whose result is not known. Cancel it or check the Page first, then post now.' });
      }
    }

    // The caller's own token goes to both services.
    const authorization = req.headers.authorization!;
    const variants: { variant_id: string; image_url: string; storage_key: string }[] = [];
    for (const a of assets.rows) {
      const r = await studio.viewUrl(a.asset_variant_id, authorization);
      if (!r.ok) {
        return res.status(r.kind === 'error' ? 502 : r.kind === 'forbidden' ? 403 : 409).json({ code: 'VARIANT_UNAVAILABLE', message: `${r.message} (${a.asset_variant_id})` });
      }
      variants.push({ variant_id: a.asset_variant_id, image_url: r.url, storage_key: r.storage_key });
    }
    // A reel campaign sends a signed link to the video instead of images. The Publisher answers 202 for a real post.
    let reelPart: Record<string, unknown> = {};
    if (reel) {
      const f = await reelFields(db, studio, c.id, authorization);
      if (!f.ok) return res.status(f.status).json({ code: f.code, message: f.message });
      reelPart = { kind: f.kind, reel: f.reel };
    }
    const payload = { campaign_id: c.id, caption: c.caption, variants, targets: c.targets, ...reelPart };

    if (dryRun) {
      let out;
      try {
        out = await publisher.publish({ ...payload, dry_run: true }, authorization);
      } catch {
        return res.status(502).json({ code: 'PUBLISHER_UNREACHABLE', message: 'Publisher did not answer' });
      }
      if (out.status !== 200) return res.status(502).json({ code: 'PUBLISH_FAILED', message: `Publisher answered ${out.status}`, publish: out.body });
      return res.json({ campaign: c, publish: out.body });
    }

    // Claim an attempt number in one statement. Two calls at once cannot both win, and a call
    // while a post is in flight gets 409. A definite failure moves to the next number. An
    // unknown outcome (or a stale in-flight) reuses the SAME number, so the Publisher sees the
    // same idempotency key and cannot post twice.
    const stale = `publish_state = 'in_flight' AND publish_started_at < NOW() - CASE WHEN publish_result->>'reel_job' = 'true' THEN INTERVAL '${STALE_REEL_MINUTES} minutes' ELSE INTERVAL '${STALE_IN_FLIGHT_SECONDS} seconds' END`;
    const claim = await db.query(
      `UPDATE campaigns SET
         publish_attempts = CASE WHEN publish_state = 'unknown' OR (${stale}) THEN publish_attempts ELSE publish_attempts + 1 END,
         publish_state = 'in_flight', publish_started_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND status = 'approved'
         AND (publish_state IS NULL OR publish_state IN ('failed', 'unknown') OR (${stale}))
       RETURNING publish_attempts`,
      [c.id]
    );
    if (!claim.rows[0]) {
      return res.status(409).json({ code: 'IN_PROGRESS', message: 'A post for this campaign is already in progress or done' });
    }
    const attempt: number = claim.rows[0].publish_attempts;
    await audit(c.id, 'post_attempted', req.user.oid, `attempt ${attempt}`);

    const settle = (state: 'failed' | 'unknown', result: unknown) =>
      db.query(
        `UPDATE campaigns SET publish_state = $3, publish_result = COALESCE($4::jsonb, publish_result), updated_at = NOW()
         WHERE id = $1 AND publish_attempts = $2 AND publish_state = 'in_flight'`,
        [c.id, attempt, state, result === undefined || result === null ? null : JSON.stringify(result)]
      );

    let out;
    try {
      out = await publisher.publish({ ...payload, dry_run: false, idempotency_key: `${c.id}:${attempt}` }, authorization);
    } catch {
      // No answer: the post may have gone out. Keep the number so a retry reuses the key.
      await settle('unknown', undefined);
      return res.status(504).json({ code: 'PUBLISH_UNKNOWN', message: 'Publisher did not answer. The post may or may not have gone out. Retrying is safe.' });
    }

    // 202: the Publisher is making the Reel. Stay in_flight; the Publisher settles through
    // POST /internal/schedules/:id/post_now/settle (see routes/internal.ts), or the 30 minute rule ends it.
    if (reel && out.status === 202 && out.body?.status === 'processing') {
      await db.query(
        `UPDATE campaigns SET publish_result = $3::jsonb, updated_at = NOW()
         WHERE id = $1 AND publish_attempts = $2 AND publish_state = 'in_flight'`,
        [c.id, attempt, JSON.stringify({ reel_job: true, publish: out.body })]
      );
      return res.status(202).json({ campaign: { ...c, publish_state: 'in_flight' }, publish: out.body });
    }
    const posts: { status?: string }[] = Array.isArray(out.body?.posts) ? out.body.posts : [];
    const answered = [200, 201, 409].includes(out.status) && posts.length > 0 && out.body?.dry_run !== true;
    if (answered && posts.some((p) => p.status === 'published')) {
      // At least one channel is live. The stored result keeps each channel's status.
      const { rows } = await db.query(
        `UPDATE campaigns SET status = 'posted', publish_state = NULL, publish_result = $3::jsonb, posted_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND publish_attempts = $2 AND publish_state = 'in_flight' RETURNING ${COLS}`,
        [c.id, attempt, JSON.stringify(out.body)]
      );
      return res.json({ campaign: rows[0] ?? { ...c, status: 'posted' }, publish: out.body });
    }
    const definiteFailure = [400, 401, 403].includes(out.status) || (answered && posts.every((p) => p.status === 'failed'));
    await settle(definiteFailure ? 'failed' : 'unknown', out.body);
    // Safe to log: the Publisher scrubs its messages. Only the code and message are kept.
    console.log(JSON.stringify({ message: 'publish not completed', campaign: c.id, attempt, status: out.status, code: out.body?.code, error: out.body?.message }));
    return res.status(502).json({
      code: definiteFailure ? 'PUBLISH_FAILED' : 'PUBLISH_UNKNOWN',
      message: definiteFailure
        ? 'Nothing was posted. The campaign is still approved.'
        : 'The outcome is not known. The campaign is still approved; retrying reuses the same key.',
      publish: out.body,
    });
  }));
}
