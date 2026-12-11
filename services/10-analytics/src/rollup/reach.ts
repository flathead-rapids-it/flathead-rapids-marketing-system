// Reach, the two honest ways (design: .review/measure-reach-design-build.md). Pure: rows in, numbers out.
//  1. Whole-account reach for a window of days: ONE number Meta computed for that window, per platform. Never a sum of days or posts.
//  2. Reach per post: the typical (median) post, the best post, and by post type. Never added into a total.
import { addDays, daysBetween, weekStart } from './dates.js';
import { median, type Scope } from './index.js';

/** Windows with a stored Meta number. Other ranges have none, and the page says so instead of adding days. */
export const REACH_WINDOW_DAYS = [1, 7, 28];
/** A window read is used when it ends at most this many days before the range ends (Meta lags up to 2 days; reads are daily). */
export const REACH_LAG_DAYS = 3;

/** One stored window number (meas_obs_daily row of an account object, dim_key window=N). `day` is the last day of the window. */
export interface WindowRow { platform: string; day: string; window: number; value: number | null; availability: string }

export const windowOf = (dimKey: string): number => {
  const m = /^window=(\d+)$/.exec(dimKey);
  return m ? Number(m[1]) : 0;
};

const empty = (reason: string, over: Partial<Scope> = {}): Scope => ({ value: null, availability: 'na', n_ok: 0, n_na: 0, n_pending: 0, reason, ...over });

/** Reach of one platform for the range, or why there is none. */
export function platformReach(rows: WindowRow[], platform: string, from: string, to: string): Scope {
  const n = daysBetween(from, to) + 1;
  if (!REACH_WINDOW_DAYS.includes(n)) return empty('no_window');
  const mine = rows.filter((r) => r.platform === platform && r.window === n && r.day <= to && r.day >= addDays(to, -REACH_LAG_DAYS)).sort((a, b) => (a.day < b.day ? 1 : -1));
  const ok = mine.find((r) => r.availability === 'ok' && r.value !== null);
  if (ok) return { value: ok.value, availability: 'ok', n_ok: 1, n_na: 0, n_pending: 0, as_of: ok.day, basis: `window_${n}d` };
  if (!mine.length) return empty('no_data');
  return empty(mine[0].availability === 'restricted' ? 'no_permission' : 'not_available', { n_na: 1 });
}

export interface ReachNumbers { current: Scope; by_platform: Record<string, Scope> }

/**
 * The Reach card. With one platform chosen: that platform's number. With none: no total, because a person on both Facebook and
 * Instagram would count twice and Meta gives no joint number; the per-platform numbers are returned instead (reason by_platform).
 */
export function accountReach(rows: WindowRow[], from: string, to: string, platform?: string): ReachNumbers {
  const names = [...new Set(rows.map((r) => r.platform))].sort();
  const by_platform = Object.fromEntries(names.map((p) => [p, platformReach(rows, p, from, to)]));
  if (platform) return { current: by_platform[platform] ?? empty('no_data'), by_platform };
  const oks = Object.values(by_platform).filter((s) => s.availability === 'ok').length;
  if (oks) return { current: empty('by_platform', { n_ok: oks }), by_platform };
  const first = Object.values(by_platform)[0];
  return { current: first ? { ...first } : empty(REACH_WINDOW_DAYS.includes(daysBetween(from, to) + 1) ? 'no_data' : 'no_window'), by_platform };
}

/** The sparkline of the reach card: each day's own (1 day) reach for one platform. Empty without a platform: days of two platforms are not added. */
export function dailyReach(rows: WindowRow[], platform: string | undefined, days: string[]): { day: string; value: number | null }[] {
  const at = new Map(rows.filter((r) => r.platform === platform && r.window === 1 && r.availability === 'ok').map((r) => [r.day, r.value]));
  return days.map((day) => ({ day, value: platform ? at.get(day) ?? null : null }));
}

/** Trend points for one platform: day grain = each day's own reach; week grain = the 7 day number of the week's last stored day. */
export function reachSeries(rows: WindowRow[], platform: string, periods: string[], grain: 'day' | 'week'): ({ period: string } & Scope)[] {
  const win = grain === 'week' ? 7 : 1;
  const best = new Map<string, WindowRow>();
  for (const r of rows) {
    if (r.platform !== platform || r.window !== win || r.availability !== 'ok' || r.value === null) continue;
    const key = grain === 'week' ? weekStart(r.day) : r.day;
    const cur = best.get(key);
    if (!cur || r.day > cur.day) best.set(key, r);
  }
  return periods.map((period) => {
    const r = best.get(period);
    return { period, ...(r ? { value: r.value, availability: 'ok' as const, n_ok: 1, n_na: 0, n_pending: 0, as_of: r.day } : empty('no_data')) };
  });
}

// ---- reach per post ----------------------------------------------------------------------------------------------

export interface PostReach { id: string; title: string | null; platform: string; type: string; value: number; published_at: string | null; settling: boolean }
export interface Group { key: string; n: number; median: number; average: number }

const round = (n: number) => Math.round(n);
const group = (key: string, xs: PostReach[]): Group => ({ key, n: xs.length, median: median(xs.map((x) => x.value)) as number, average: round(xs.reduce((s, x) => s + x.value, 0) / xs.length) });
const groupsBy = (xs: PostReach[], f: (x: PostReach) => string): Group[] => {
  const m = new Map<string, PostReach[]>();
  for (const x of xs) m.set(f(x), [...(m.get(f(x)) ?? []), x]);
  return [...m.entries()].map(([k, v]) => group(k, v)).sort((a, b) => b.median - a.median || (a.key < b.key ? -1 : 1));
};

/**
 * Per-post reach of the posts in the list. Numbers describe a typical post (median, average), never a total.
 * Only posts with an ok reach are counted; the rest are returned as `without` so a gap is not read as a small number.
 */
export function reachPerPost(posts: PostReach[], withoutReach: number) {
  const best = [...posts].sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1))[0] ?? null;
  return {
    n_posts: posts.length,
    without: withoutReach,
    n_settling: posts.filter((p) => p.settling).length,
    median: posts.length ? (median(posts.map((p) => p.value)) as number) : null,
    average: posts.length ? round(posts.reduce((s, p) => s + p.value, 0) / posts.length) : null,
    best,
    by_type: groupsBy(posts, (p) => p.type),
    by_platform: groupsBy(posts, (p) => p.platform),
  };
}
