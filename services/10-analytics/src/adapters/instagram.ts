// Instagram feed posts and Reels. `impressions` is gone since Graph v22 (error 100), so it is not asked for.
// Reel-only metrics were never probed (no Reel existed): the batch-then-split call turns a bad name into an 'na' row.
import type { NativeObs } from '../core/types.js';
import { accountSchedule, instagramAccountReach, instagramFollowers, instagramReachSplit } from './account-reach.js';
import { classifyMeta, fetchMetrics, listPaged, nextFetch, parseDate, readItem, SETTLING_HOURS } from './meta-common.js';
import type { DiscoveredObject, PlatformAdapter } from './types.js';

const COMMON = ['views', 'reach', 'likes', 'comments', 'shares', 'saved', 'total_interactions'];
export const FEED_METRICS = [...COMMON, 'follows', 'profile_visits'];
export const REEL_METRICS = [...COMMON, 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'reels_skip_rate'];

const TYPE: Record<string, string> = { REELS: 'short_video', STORY: 'story' };
const clip = (t: unknown): string | undefined => (typeof t === 'string' && t.trim() ? t.trim().replace(/\s+/g, ' ').slice(0, 140) : undefined);

function toObject(m: any, story: boolean): DiscoveredObject {
  const mt = String(m.media_type ?? '');
  const type = story ? 'story' : TYPE[String(m.media_product_type ?? '')] ?? (mt === 'CAROUSEL_ALBUM' ? 'carousel' : mt === 'VIDEO' ? 'video' : 'image');
  return { platformObjectId: String(m.id), objectType: type, publishedAt: parseDate(m.timestamp), title: clip(m.caption), permalink: typeof m.permalink === 'string' ? m.permalink : undefined, attrs: { source: 'platform', media_product_type: m.media_product_type, media_type: mt } };
}

export const instagram: PlatformAdapter = {
  platform: 'instagram',
  side: 'organic',
  // The daily budget is 4800 x the account's impressions (design 7). Ours is far below it.
  rateLimit: { maxCallsPerRun: 40, stopAtUsagePct: 60 },
  settlingHours: SETTLING_HOURS,
  schedule: ({ objectType, ageHours, stage }) => (objectType === 'account' ? accountSchedule(stage) : nextFetch(objectType, ageHours, stage)),
  classify: classifyMeta,

  /**
   * All media of the account since `since` (feed images, videos, carousels, Reels), then the Stories live right now.
   * Verified read-only on 2026-12-04 (Graph v23.0): /media with `since` lists feed images and carousels.
   * Unverified: Reels in the list (the account had none), and Stories (none were live). A Story lives 24 hours,
   * so the daily run sees only those still up; it cannot backfill them. Carousel children are not listed.
   */
  async discover(account, since, g, scope = 'all', opts = {}) {
    const token = await g.pageToken(process.env.META_PAGE_ID ?? '');
    const id = account.platformAccountId;
    const stamp = (m: any) => parseDate(m?.timestamp);
    const media = scope === 'stories' ? [] : await listPaged(g, { token, path: `/${id}/media`, limit: opts.pageSize ?? 50, since: Math.floor(since.getTime() / 1000), sinceDate: since, ...(opts.until ? { until: Math.floor(opts.until.getTime() / 1000), untilDate: opts.until } : {}), dateOf: stamp, fields: 'id,media_product_type,media_type,timestamp,permalink,caption', minimalFields: 'id,media_type,timestamp,permalink' }, 25, opts.stopAtUsagePct ?? 60, opts.maxCalls ?? 60);
    const stories = scope === 'posts' ? [] : await listPaged(g, { token, path: `/${id}/stories`, limit: 50, sinceDate: since, dateOf: stamp, fields: 'id,media_type,timestamp,permalink', minimalFields: 'id,timestamp' });
    const out = new Map<string, DiscoveredObject>();
    for (const m of media) out.set(String(m.id), toObject(m, false));
    for (const m of stories) if (!out.has(String(m.id))) out.set(String(m.id), toObject(m, true));
    return [...out.values()];
  },

  async fetchObject(obj, g) {
    const token = await g.pageToken(process.env.META_PAGE_ID ?? '');
    const raw: unknown[] = [];
    if (obj.objectType === 'account') {
      const now = new Date();
      const id = obj.platformObjectId;
      return { obs: [...(await instagramAccountReach(id, token, g, now, raw)), await instagramFollowers(id, token, g, now, raw), ...(await instagramReachSplit(id, token, g, now, raw))], raw };
    }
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
