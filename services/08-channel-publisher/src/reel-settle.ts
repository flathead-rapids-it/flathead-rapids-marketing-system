// Tells the Planner how a Reel ended, so its schedule row leaves 'firing' and the item can become 'posted'.
// Planner route: POST /internal/items/:objective/:channel/settle  { item_id, state, result }.
// The Reel is already posted (or already failed) when this runs, so nothing here may throw into the poller,
// and nothing here can post. The Planner only updates a row that is still 'firing' or 'unknown', so a second call is a no-op.
import { mintServiceToken } from '@frys/auth-middleware';
import { log, scrub } from './redact.js';

const TIMEOUT_MS = 10_000;

export interface SettleEnv {
  PLANNER_API_URL?: string;
  SCHEDULER_SERVICE_KEY?: string;
}

const STATE: Record<string, 'done' | 'failed' | 'unknown'> = { published: 'done', failed: 'failed', unknown: 'unknown' };

/** Returns the onSettled hook for the poller. Missing settings give a hook that only logs. */
export function createSettleHook(env: SettleEnv, fetchFn: typeof fetch = globalThis.fetch, now: () => number = Date.now) {
  return async (post: any): Promise<void> => {
    try {
      if (!post) return;
      const state = STATE[post.status];
      if (!state) return;
      const base = env.PLANNER_API_URL?.replace(/\/+$/, '');
      const key = env.SCHEDULER_SERVICE_KEY;
      if (!base || !key) { log('settle skipped: planner url or scheduler key not set', { post: post.id }); return; }
      // A legacy single-post campaign has post_id = campaign_id and no media item: nothing to settle.
      if (!post.post_id || !post.attempted_by || String(post.post_id).toLowerCase() === String(post.campaign_id).toLowerCase()) return;
      const result = state === 'done'
        ? { channel_post_id: post.channel_post_id ?? null, permalink: post.permalink ?? null }
        : { code: state === 'failed' ? 'REEL_FAILED' : 'REEL_UNKNOWN', message: scrub(String(post.error ?? 'The Reel did not post')).slice(0, 500) };
      const url = `${base}/internal/items/${encodeURIComponent(post.campaign_id)}/${encodeURIComponent(post.channel)}/settle`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${mintServiceToken(post.attempted_by, post.campaign_id, key, now())}` },
        body: JSON.stringify({ item_id: post.post_id, state, result }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      log('planner told about reel', { post: post.id, state, status: res.status });
    } catch (err) {
      log('planner settle failed', { post: post?.id, error: scrub((err as Error).message) });
    }
  };
}
