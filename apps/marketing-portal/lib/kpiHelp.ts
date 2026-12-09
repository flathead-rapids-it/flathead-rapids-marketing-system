// KPI help: why each KPI fits an objective, and a suggested target worked out from past posts.
// Pure functions, so they test in node. The numbers come from GET /analytics/v1/baselines.
//
// How a target is worked out (the same words are in .review/kpi-help-build.md):
//   per post: median (typical), 25th percentile (low) and 75th percentile (stretch) of what past organic posts got,
//             by platform and kind (photo post or Reel), only posts older than 7 days.
//   per week: the same three numbers for the sum of the posts published in one week (weeks with a post).
//   Whole objective with planned posts: add up the per-post number of each planned post on each channel.
//   Whole objective with no planned posts yet: per-week number times the weeks between the start and end date.
//   Per week / per month KPI: the per-week number (a month is 4.35 weeks).
//   Fewer than 5 past posts (or weeks) in a group: "not enough history", a starter range that is a guess.
//   Signups: no history exists, so no suggestion.

import type { Channel, ItemKind } from './objectives';

export const MIN_HISTORY = 5;
const WEEKS_PER_MONTH = 4.35;

export interface Spread { p25: number; median: number; p75: number; n: number }
export interface BaselineGroup { platform: string; kind: 'photo' | 'reel'; n_posts: number; first: string; last: string; metrics: Record<string, Spread | null> }
export interface BaselineWeek { platform: string; n_weeks: number; first: string; last: string; metrics: Record<string, Spread | null> }
export interface Baselines { as_of: string; n_posts: number; per_post: BaselineGroup[]; per_week: BaselineWeek[] }

export interface PlannedItem { kind: ItemKind; channels: Channel[] }
export interface Plan { start_date: string; end_date: string | null; items: PlannedItem[] }

export type Suggestion =
  | { type: 'none'; reason: string }
  | { type: 'range'; low: number; typical: number; stretch: number; basis: string; guess: boolean };

const PLATFORM_NAME: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram' };
const KIND_NAME: Record<string, string> = { photo: 'photo post', reel: 'Reel' };

/** Why a KPI fits a template: one line, shown beside the KPI. */
export const KPI_REASON: Record<string, Record<string, string>> = {
  mindshare: {
    reach: 'Reach counts how many different people saw the club. That is what mindshare means.',
    views: 'Views show how often posts were played or shown. Compare it with reach to see repeat looks.',
    likes: 'Likes are a quick sign that people liked what they saw.',
  },
  signups: {
    signups: 'Signups are the result this objective exists for.',
    link_clicks: 'Link clicks show how many people tapped through to the signup page. Only counted where you use the tracked link.',
  },
  engagement: {
    likes: 'Likes are the easiest way for people to respond. The main number here.',
    comments: 'Comments show people care enough to write something.',
    shares: 'Shares carry a post to families who do not follow the club yet.',
    saves: 'Saves mean a post was useful enough to come back to.',
  },
  event: {
    signups: 'Signups tell you whether the event is filling.',
    reach: 'Reach shows how many families heard about the event.',
    link_clicks: 'Link clicks show how many people went to the event page.',
  },
};

/** Starter ranges per post when history is too thin. A guess, based on the club's own medians in Dec 2026 and rounded down. */
const STARTER: Record<string, [number, number, number]> = {
  reach: [100, 250, 500], views: [250, 500, 1000], likes: [5, 10, 20], comments: [0, 1, 3], shares: [0, 1, 3], saves: [0, 1, 3],
  interactions_std: [5, 12, 25], link_clicks: [2, 5, 15],
};

export const NO_SIGNUP_HISTORY = 'Nothing has been counted for signups yet, so there is no past number to base a target on. Set the number you need, for example how many places the program has.';

/** Two significant figures for big numbers, whole numbers for small ones. */
export function nice(n: number): number {
  if (n < 10) return Math.round(n);
  const mag = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / mag) * mag;
}

const monthName = (d: string) => new Date(`${d.slice(0, 7)}-15T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const span = (a: string, b: string) => (monthName(a) === monthName(b) ? monthName(a) : `${monthName(a)} to ${monthName(b)}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function weeksBetween(start: string, end: string): number {
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400_000) + 1;
  return Math.max(1, Math.ceil(days / 7));
}

function starter(metric: string, count: number, what: string): Suggestion {
  const s = STARTER[metric];
  if (!s) return { type: 'none', reason: 'There is no past number for this yet. Set a target if you have one in mind, or just track it.' };
  return { type: 'range', low: s[0] * count, typical: s[1] * count, stretch: s[2] * count, guess: true, basis: `Not enough history (fewer than ${MIN_HISTORY} past ${what}). This is a starter guess.` };
}

function round3(metric: string, low: number, typical: number, stretch: number, basis: string): Suggestion {
  const note = metric === 'reach' ? ' Reach adds each post\'s own reach, so a person who saw two posts counts twice.' : '';
  return { type: 'range', low: nice(low), typical: nice(typical), stretch: nice(stretch), basis: basis + note, guess: false };
}

/** The suggested target for one KPI. `baselines` null means the numbers could not be loaded. */
export function suggestTarget(metric: string, period: 'objective' | 'week' | 'month', plan: Plan, baselines: Baselines | null): Suggestion {
  if (metric === 'signups') return { type: 'none', reason: NO_SIGNUP_HISTORY };
  // Meta reports no link clicks for feed posts or Reels (only the "clicks" total), so there is no history for this one.
  const history = metric !== 'link_clicks';
  const perItem = period === 'objective' && plan.items.length > 0;
  if (perItem) {
    const pairs = plan.items.flatMap((i) => i.channels.map((c) => ({ platform: c as string, kind: i.kind === 'reel' ? ('reel' as const) : ('photo' as const) })));
    if (pairs.length === 0) return { type: 'none', reason: 'Choose a channel for the posts to get a suggestion.' };
    const groups = pairs.map((p) => baselines?.per_post.find((g) => g.platform === p.platform && g.kind === p.kind) ?? null);
    const spreads = groups.map((g) => (history ? g?.metrics[metric] ?? null : null));
    const thin = spreads.findIndex((s) => !s || s.n < MIN_HISTORY);
    if (thin >= 0) {
      const p = pairs[thin];
      return starter(metric, pairs.length, `${PLATFORM_NAME[p.platform] ?? p.platform} ${KIND_NAME[p.kind]}s with this number`);
    }
    const sum = (k: 'p25' | 'median' | 'p75') => spreads.reduce((a, s) => a + s![k], 0);
    if (sum('p75') <= 1) return { type: 'none', reason: 'Past posts mostly got none of this, so a target would say little. Track it, or set your own.' };
    const used = [...new Map(groups.map((g) => [`${g!.platform}/${g!.kind}`, g!])).values()];
    const from = used.map((g) => g.first).sort()[0];
    const to = used.map((g) => g.last).sort().pop()!;
    const n = used.reduce((a, g) => a + (g.metrics[metric]?.n ?? 0), 0);
    return round3(metric, sum('p25'), sum('median'), sum('p75'), `Based on ${plural(n, 'past post')}, ${span(from, to)} (${used.map((g) => `${PLATFORM_NAME[g.platform] ?? g.platform} ${KIND_NAME[g.kind]}s`).join(', ')}), times ${plural(pairs.length, 'planned post')}.`);
  }
  // Per week.
  let weeks: number;
  if (period === 'week') weeks = 1;
  else if (period === 'month') weeks = WEEKS_PER_MONTH;
  else if (plan.end_date) weeks = weeksBetween(plan.start_date, plan.end_date);
  else return { type: 'none', reason: 'This objective has no end date and no planned posts yet. Set an end date, add posts, or count it per week to get a suggestion.' };
  const rows = (baselines?.per_week ?? []).filter((w) => history && (w.metrics[metric]?.n ?? 0) >= MIN_HISTORY);
  if (rows.length === 0) return starter(metric, Math.max(1, Math.round(weeks)) * 2, 'weeks with posts');
  const sum = (k: 'p25' | 'median' | 'p75') => rows.reduce((a, w) => a + w.metrics[metric]![k], 0) * weeks;
  if (sum('p75') <= 1) return { type: 'none', reason: 'Past weeks mostly got none of this, so a target would say little. Track it, or set your own.' };
  const n = rows.reduce((a, w) => a + w.metrics[metric]!.n, 0);
  const from = rows.map((w) => w.first).sort()[0];
  const to = rows.map((w) => w.last).sort().pop()!;
  const per = period === 'week' ? 'a week' : period === 'month' ? 'a month' : plural(Math.round(weeks), 'week');
  return round3(metric, sum('p25'), sum('median'), sum('p75'), `Based on ${plural(n, 'past week')} with posts on ${rows.map((w) => PLATFORM_NAME[w.platform] ?? w.platform).join(' and ')}, ${span(from, to)}, for ${per}.`);
}
