// Facebook Page posts and Reels. Metric names are the ones the read-only probe of 2026-12-04 got answers for
// (design section 2.1). Removed names (all *impressions*) are not asked for.
import type { NativeObs } from '../core/types.js';
import { classifyMeta, fetchMetrics, nextFetch, readItem, SETTLING_HOURS } from './meta-common.js';
import type { PlatformAdapter } from './types.js';

export const POST_METRICS = ['post_media_view', 'post_total_media_view_unique', 'post_reactions_by_type_total', 'post_clicks_by_type'];

/** Breakdown metrics get one extra row with the sum of their parts (the '' total the dashboard reads). */
const TOTALS = { post_reactions_by_type_total: 'post_reactions_total', post_clicks_by_type: 'post_clicks_total' };
const CURVES = ['post_video_retention_graph'];

export const facebook: PlatformAdapter = {
  platform: 'facebook',
  side: 'organic',
  rateLimit: { maxCallsPerRun: 60, stopAtUsagePct: 60 },
  settlingHours: SETTLING_HOURS,
  schedule: ({ objectType, ageHours, stage }) => nextFetch(objectType, ageHours, stage),
  classify: classifyMeta,

  async fetchObject(obj, g) {
    const pageId = process.env.META_PAGE_ID ?? '';
    const token = await g.pageToken(pageId);
    const raw: unknown[] = [];
    const curves: { curve: string; points: [number, number][] }[] = [];
    const read = (item: any) => readItem(item, g, { totalNames: TOTALS, curveNames: CURVES, curves });
    let obs: NativeObs[];
    if (obj.objectType === 'short_video') {
      // Reels: the endpoint returns its own list of metrics. Their units are not verified, so the map file keeps them hidden.
      obs = await fetchMetrics(g, { path: `/${obj.platformObjectId}/video_insights`, token, metrics: [] }, read, raw);
    } else {
      obs = await fetchMetrics(g, { path: `/${obj.platformObjectId}/insights`, token, metrics: POST_METRICS }, read, raw);
    }
    return { obs, curves, raw };
  },
};
