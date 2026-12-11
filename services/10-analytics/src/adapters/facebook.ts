// Facebook Page posts and Reels. Metric names are the ones the read-only probe of 2026-12-04 got answers for
// (design section 2.1). Removed names (all *impressions*) are not asked for.
import type { NativeObs } from '../core/types.js';
import { accountSchedule, facebookAccountReach, facebookFollowers } from './account-reach.js';
import { classifyMeta, fetchMetrics, listPaged, nextFetch, parseDate, readItem, SETTLING_HOURS } from './meta-common.js';
import type { DiscoveredObject, PlatformAdapter } from './types.js';

export const POST_METRICS = ['post_media_view', 'post_total_media_view_unique', 'post_reactions_by_type_total', 'post_clicks_by_type'];

/** Breakdown metrics get one extra row with the sum of their parts (the '' total the dashboard reads). */
const TOTALS = { post_reactions_by_type_total: 'post_reactions_total', post_clicks_by_type: 'post_clicks_total' };
const CURVES = ['post_video_retention_graph'];

const FB = 'https://www.facebook.com';
/**
 * Absolute link to a post. Graph answers with a path like /1602183631906357/videos/<id>, where the first number is not the
 * Page (Graph says that object does not exist). The Page's own id in that spot opens the same post (checked 2026-12-06,
 * redirects to the canonical link), so the Page id is put there.
 */
export const absolute = (u: unknown, pageId?: string): string | undefined => {
  if (typeof u !== 'string' || !u) return undefined;
  const full = u.startsWith('http') ? u : `${FB}${u.startsWith('/') ? '' : '/'}${u}`;
  return pageId && /^\d+$/.test(pageId) ? full.replace(/^(https:\/\/www\.facebook\.com\/)\d+(\/(?:posts|videos|reel)\/)/, `$1${pageId}$2`) : full;
};
const clip = (t: unknown): string | undefined => (typeof t === 'string' && t.trim() ? t.trim().replace(/\s+/g, ' ').slice(0, 140) : undefined);

export const facebook: PlatformAdapter = {
  platform: 'facebook',
  side: 'organic',
  rateLimit: { maxCallsPerRun: 60, stopAtUsagePct: 60 },
  settlingHours: SETTLING_HOURS,
  schedule: ({ objectType, ageHours, stage }) => (objectType === 'account' ? accountSchedule(stage) : nextFetch(objectType, ageHours, stage)),
  classify: classifyMeta,

  /**
   * Everything the Page shows since `since`, from three lists (verified by a read-only call on 2026-12-04, Graph v23.0):
   *  - published_posts: photo and album posts, and text or link posts. A post whose attachment is a video is skipped:
   *    the video or Reel list below already holds it, and counting both would double the numbers.
   *  - video_reels: Reels (`since` does not filter this edge, so rows are filtered by created_time).
   *  - videos: every Page video, Reels included. A video that is also a Reel is listed once, as a Reel.
   * Unverified: how a video post made in the Facebook app shows in published_posts (none existed in the window).
   */
  async discover(account, since, g, scope = 'all', opts = {}) {
    if (scope === 'stories') return []; // the Page has no Stories edge
    const token = await g.pageToken(account.platformAccountId);
    const page = `/${account.platformAccountId}`;
    const created = (r: any) => parseDate(r?.created_time);
    const unix = Math.floor(since.getTime() / 1000);
    const common = { token, limit: opts.pageSize ?? 100, sinceDate: since, dateOf: created, ...(opts.until ? { untilDate: opts.until } : {}) };
    const until = opts.until ? { until: Math.floor(opts.until.getTime() / 1000) } : {};
    const paged = (c: Parameters<typeof listPaged>[1]) => listPaged(g, c, 25, opts.stopAtUsagePct ?? 60, opts.maxCalls ?? 60);
    const posts = await paged({ ...common, ...until, path: `${page}/published_posts`, since: unix, fields: 'id,created_time,message,permalink_url,status_type,attachments{media_type,type,target{id}}', minimalFields: 'id,created_time,message,permalink_url' });
    const reels = await paged({ ...common, path: `${page}/video_reels`, fields: 'id,created_time,description,permalink_url,length', minimalFields: 'id,created_time' });
    const videos = await paged({ ...common, path: `${page}/videos`, fields: 'id,created_time,description,permalink_url,length', minimalFields: 'id,created_time' });

    const out = new Map<string, DiscoveredObject>();
    const reelIds = new Set(reels.map((r) => String(r.id)));
    const videoIds = new Set([...reelIds, ...videos.map((v) => String(v.id))]);
    for (const r of reels) {
      out.set(String(r.id), { platformObjectId: String(r.id), objectType: 'short_video', publishedAt: created(r), title: clip(r.description), permalink: absolute(r.permalink_url, account.platformAccountId), durationS: Number(r.length) || undefined, attrs: { source: 'platform' } });
    }
    for (const v of videos) {
      if (reelIds.has(String(v.id))) continue;
      out.set(String(v.id), { platformObjectId: String(v.id), objectType: 'video', publishedAt: created(v), title: clip(v.description), permalink: absolute(v.permalink_url, account.platformAccountId), durationS: Number(v.length) || undefined, attrs: { source: 'platform' } });
    }
    for (const p of posts) {
      const att: any[] = Array.isArray(p.attachments?.data) ? p.attachments.data : [];
      const isVideo = att.some((a) => /video/i.test(String(a.media_type ?? a.type ?? '')) || videoIds.has(String(a.target?.id ?? '')));
      if (isVideo) continue;
      const kind = String(att[0]?.media_type ?? '').toLowerCase();
      out.set(String(p.id), { platformObjectId: String(p.id), objectType: kind === 'photo' ? 'image' : kind === 'album' ? 'carousel' : 'post', publishedAt: created(p), title: clip(p.message), permalink: absolute(p.permalink_url, account.platformAccountId), attrs: { source: 'platform', status_type: p.status_type } });
    }
    return [...out.values()];
  },

  async fetchObject(obj, g) {
    const pageId = process.env.META_PAGE_ID ?? '';
    const token = await g.pageToken(pageId);
    const raw: unknown[] = [];
    if (obj.objectType === 'account') return { obs: [...(await facebookAccountReach(obj.platformObjectId, token, g, raw)), await facebookFollowers(obj.platformObjectId, token, g, new Date(), raw)], raw };
    const curves: { curve: string; points: [number, number][] }[] = [];
    const read = (item: any) => readItem(item, g, { totalNames: TOTALS, curveNames: CURVES, curves });
    let obs: NativeObs[];
    if (obj.objectType === 'short_video' || obj.objectType === 'video') {
      // Reels (and other Page videos, unverified: no map rules, so their numbers are stored native only): the endpoint returns its own list of metrics. Their units are not verified, so the map file keeps them hidden.
      obs = await fetchMetrics(g, { path: `/${obj.platformObjectId}/video_insights`, token, metrics: [] }, read, raw);
    } else {
      obs = await fetchMetrics(g, { path: `/${obj.platformObjectId}/insights`, token, metrics: POST_METRICS }, read, raw);
    }
    return { obs, curves, raw };
  },
};
