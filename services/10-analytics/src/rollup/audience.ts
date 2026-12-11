// Who we reached: followers, reach rate, and followers vs new people. Pure: rows in, numbers out.
// Never adds across channels, days or posts. Each number is one channel's own, for one window.
import { addDays, daysBetween } from './dates.js';
import type { Scope } from './index.js';
import { platformReach, REACH_LAG_DAYS, REACH_WINDOW_DAYS, type WindowRow } from './reach.js';

/** Windows with a follower split (Instagram `follow_type` breakdown). */
export const SPLIT_WINDOW_DAYS = [7, 28];
/** One stored part of the split: `part` is follower, non_follower or unknown. Each is Meta's own unique count for that group and window. */
export interface SplitRow { platform: string; day: string; window: number; part: string; value: number | null; availability: string }
/** One stored follower count (account object, metric followers, one per day). */
export interface FollowerRow { platform: string; day: string; value: number | null; availability: string }

export interface Audience {
  platform: string;
  window: number | null;
  reach: Scope;
  followers: { value: number; as_of: string } | null;
  /** Reach divided by followers, in percent, one decimal. Only when both numbers are ok. A ratio of two numbers, not a unique count. */
  reach_rate: number | null;
  /** Followers and new people (non followers) among the people reached. Instagram only. */
  split: { followers: number; new_people: number; unknown: number; share_followers: number; share_new_people: number; as_of: string } | null;
  /** Why there is no split: facebook_views_only, no_window, no_data. */
  split_reason: string | null;
}

/** Parses dim_key `follow_type=follower;window=7`. */
export const splitOf = (dimKey: string): { window: number; part: string } | null => {
  const m = /^follow_type=([a-z_]+);window=(\d+)$/.exec(dimKey);
  return m ? { part: m[1], window: Number(m[2]) } : null;
};

/**
 * Per platform: the reach for the range (Meta's own number), the followers at the end, reach rate, and for Instagram the
 * split into followers and new people. Facebook has no reach split: its follower split exists for views only
 * (is_from_followers), so none is invented.
 */
export function audience(windows: WindowRow[], split: SplitRow[], followers: FollowerRow[], from: string, to: string): Audience[] {
  const n = daysBetween(from, to) + 1;
  const near = (day: string) => day <= to && day >= addDays(to, -REACH_LAG_DAYS);
  const names = [...new Set([...windows.map((r) => r.platform), ...followers.map((r) => r.platform)])].sort();
  return names.map((platform) => {
    const reach = platformReach(windows, platform, from, to);
    const f = followers.filter((r) => r.platform === platform && r.availability === 'ok' && r.value !== null && near(r.day)).sort((a, b) => (a.day < b.day ? 1 : -1))[0];
    const fol = f ? { value: f.value as number, as_of: f.day } : null;
    const rate = reach.value !== null && fol && fol.value > 0 ? Math.round((reach.value / fol.value) * 1000) / 10 : null;
    let part: Audience['split'] = null;
    let why: string | null = null;
    if (platform !== 'instagram') why = 'facebook_views_only';
    else if (!SPLIT_WINDOW_DAYS.includes(n)) why = 'no_window';
    else {
      const mine = split.filter((r) => r.platform === platform && r.window === n && near(r.day));
      for (const day of [...new Set(mine.map((r) => r.day))].sort().reverse()) {
        const at = (p: string) => mine.find((r) => r.day === day && r.part === p && r.availability === 'ok' && r.value !== null)?.value ?? null;
        const a = at('follower');
        const b = at('non_follower');
        if (a === null || b === null) continue;
        const u = at('unknown') ?? 0;
        // Share of the people in this one split: followers over the disjoint groups of one channel and one window. Not a total across anything.
        const all = a + b + u || 1;
        part = { followers: a, new_people: b, unknown: u, share_followers: Math.round((a / all) * 1000) / 10, share_new_people: Math.round((b / all) * 1000) / 10, as_of: day };
        break;
      }
      if (!part) why = 'no_data';
    }
    return { platform, window: REACH_WINDOW_DAYS.includes(n) ? n : null, reach, followers: fol, reach_rate: rate, split: part, split_reason: part ? null : why };
  });
}
