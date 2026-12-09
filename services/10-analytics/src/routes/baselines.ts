// GET /baselines: what past posts achieved, to help a person pick a KPI target. Read only. No new table: it reads the daily
// numbers that /best-times reads. Pure maths is in `summarize` so it can be tested without a database.
import express from 'express';
import type { AppDeps } from '../app.js';
import { loadDaily } from '../queries/index.js';
import { addDays, todayDenver } from '../rollup/dates.js';
import { buildObjects } from '../rollup/index.js';
import { ah, cacheable } from './http.js';

export const BASELINE_METRICS = ['reach', 'views', 'likes', 'comments', 'shares', 'saves', 'interactions_std'] as const;
/** A post younger than this may still change (Meta settles in up to 48 h; a week is a safe margin). */
export const SETTLE_DAYS = 7;
const WINDOW_DAYS = 730;

export type Kind = 'photo' | 'reel';
/** Reels are short videos and videos. Everything else a post can be (image, carousel, post) is a photo post. */
export const kindOf = (objectType: string): Kind | null =>
  objectType === 'short_video' || objectType === 'video' ? 'reel' : ['image', 'carousel', 'post'].includes(objectType) ? 'photo' : null;

export interface Spread { p25: number; median: number; p75: number }

/** Linear-interpolated quantile of a sorted list. */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (pos - lo);
}

export function spread(values: number[]): Spread | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return { p25: quantile(s, 0.25), median: quantile(s, 0.5), p75: quantile(s, 0.75) };
}

export interface PostNumbers { platform: string; kind: Kind; publishedAt: string; values: Record<string, number> }

/** Monday of the week (UTC) of a timestamp, as YYYY-MM-DD. */
export function weekOf(iso: string): string {
  const d = new Date(iso);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
}

export function summarize(posts: PostNumbers[]) {
  const key = (p: PostNumbers) => `${p.platform}|${p.kind}`;
  const groups = new Map<string, PostNumbers[]>();
  for (const p of posts) groups.set(key(p), [...(groups.get(key(p)) ?? []), p]);
  const per_post = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, list]) => {
    const [platform, kind] = k.split('|');
    const dates = list.map((p) => p.publishedAt).sort();
    const metrics: Record<string, (Spread & { n: number }) | null> = {};
    for (const m of BASELINE_METRICS) {
      const v = list.map((p) => p.values[m]).filter((x): x is number => typeof x === 'number');
      const s = spread(v);
      metrics[m] = s ? { ...s, n: v.length } : null;
    }
    return { platform, kind, n_posts: list.length, first: dates[0].slice(0, 10), last: dates[dates.length - 1].slice(0, 10), metrics };
  });
  // Per week, per platform: the sum of what the posts published that week reached. Weeks with no post are left out, so this
  // answers "in a week when we post, how much do we get", not "per calendar week". Summing reach counts one person twice if they saw two posts.
  const platforms = [...new Set(posts.map((p) => p.platform))].sort();
  const per_week = platforms.map((platform) => {
    const weeks = new Map<string, PostNumbers[]>();
    for (const p of posts.filter((x) => x.platform === platform)) weeks.set(weekOf(p.publishedAt), [...(weeks.get(weekOf(p.publishedAt)) ?? []), p]);
    const metrics: Record<string, (Spread & { n: number }) | null> = {};
    for (const m of BASELINE_METRICS) {
      const v = [...weeks.values()].map((w) => w.map((p) => p.values[m]).filter((x): x is number => typeof x === 'number'))
        .filter((a) => a.length > 0).map((a) => a.reduce((x, y) => x + y, 0));
      const s = spread(v);
      metrics[m] = s ? { ...s, n: v.length } : null;
    }
    const days = [...weeks.keys()].sort();
    return { platform, n_weeks: weeks.size, first: days[0], last: days[days.length - 1], metrics };
  });
  return { per_post, per_week };
}

export function baselineRoutes(deps: AppDeps): express.Router {
  const r = express.Router();
  r.get('/baselines', ah(async (_req, res) => {
    const to = todayDenver();
    const from = addDays(to, -WINDOW_DAYS);
    const settledBefore = Date.now() - SETTLE_DAYS * 86400_000;
    const rows = await loadDaily(deps.db, { from, to, side: 'organic', metrics: [...BASELINE_METRICS.filter((m) => m !== 'interactions_std'), 'reposts', 'quotes'] });
    const info = new Map(rows.map((x) => [x.objectId, x]));
    const posts: PostNumbers[] = [];
    for (const o of buildObjects(rows)) {
      const kind = kindOf(o.objectType);
      const raw = info.get(o.id)?.published_at;
      const at = raw ? new Date(raw).toISOString() : null;
      if (!kind || !at || Date.parse(at) > settledBefore || at.slice(0, 10) < from) continue;
      const values: Record<string, number> = {};
      for (const m of BASELINE_METRICS) { const x = o.readings[m]; if (x?.availability === 'ok' && typeof x.value === 'number') values[m] = x.value; }
      posts.push({ platform: o.platform, kind, publishedAt: at, values });
    }
    cacheable(res);
    res.json({ as_of: to, window_days: WINDOW_DAYS, settle_days: SETTLE_DAYS, n_posts: posts.length, ...summarize(posts) });
  }));
  return r;
}
