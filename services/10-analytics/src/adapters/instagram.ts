// Instagram feed posts and Reels. `impressions` is gone since Graph v22 (error 100), so it is not asked for.
// Reel-only metrics were never probed (no Reel existed): the batch-then-split call turns a bad name into an 'na' row.
import type { NativeObs } from '../core/types.js';
import { classifyMeta, fetchMetrics, nextFetch, readItem, SETTLING_HOURS } from './meta-common.js';
import type { PlatformAdapter } from './types.js';

const COMMON = ['views', 'reach', 'likes', 'comments', 'shares', 'saved', 'total_interactions'];
export const FEED_METRICS = [...COMMON, 'follows', 'profile_visits'];
export const REEL_METRICS = [...COMMON, 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'reels_skip_rate'];

export const instagram: PlatformAdapter = {
  platform: 'instagram',
  side: 'organic',
  // The daily budget is 4800 x the account's impressions (design 7). Ours is far below it.
  rateLimit: { maxCallsPerRun: 40, stopAtUsagePct: 60 },
  settlingHours: SETTLING_HOURS,
  schedule: ({ objectType, ageHours, stage }) => nextFetch(objectType, ageHours, stage),
  classify: classifyMeta,

  async fetchObject(obj, g) {
    const token = await g.pageToken(process.env.META_PAGE_ID ?? '');
    const raw: unknown[] = [];
    const read = (item: any) => readItem(item, g);
    const path = `/${obj.platformObjectId}/insights`;
    const reel = obj.objectType === 'short_video';
    const obs: NativeObs[] = await fetchMetrics(g, { path, token, metrics: reel ? REEL_METRICS : FEED_METRICS }, read, raw);
    // Link taps need their own call: a breakdown cannot share a call with plain metrics.
    if (!reel) {
      obs.push(...(await fetchMetrics(g, { path, token, metrics: ['profile_activity'], query: { breakdown: 'action_type', metric_type: 'total_value' } }, read, raw)));
    }
    return { obs, raw };
  },
};
