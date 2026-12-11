// One-off history for the account numbers (action account_backfill). GET only, a handful of calls per platform.
//  Instagram: one time_series call gives every day's own reach (window=1). 7 day windows ending each 7th day back and one 28 day
//    window ending 28 days back come from the same call the daily read uses (total_value), so each number is Meta's own unique count.
//  Facebook: since/until on the same metric returns a value for every day, for period day, week and days_28 (rolling windows).
//    page_follows (followers over the Page's life, per day) gives follower history; Instagram gives no follower totals for past days.
import { dimKey } from '../core/availability.js';
import type { NativeObs } from '../core/types.js';
import { FOLLOWERS, instagramWindow, NATIVE, windowKey } from './account-reach.js';
import { classifyMeta } from './meta-common.js';
import { GraphError, type Graph } from './graph.js';

const DAY_S = 86_400;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const FB_PERIOD: Record<number, string> = { 1: 'day', 7: 'week', 28: 'days_28' };

/** Day a Meta value belongs to: its end_time minus 12 hours (end_time is the end of the day, in UTC or in Pacific time). */
export const dayOfEnd = (endTime: unknown): string | null => {
  const t = Date.parse(String(endTime ?? ''));
  return Number.isFinite(t) ? iso(t - 12 * 3_600_000) : null;
};

const okRow = (nativeName: string, dim: string, period: string, day: string, value: number, v: string): NativeObs => ({ nativeName, dimKey: dim, period, periodStart: day, value, availability: 'ok', apiVersion: v });

/** Values of a time series that are real numbers and whose day has ended. */
function points(j: any, now: number): { day: string; value: number }[] {
  const vals: any[] = Array.isArray(j?.data?.[0]?.values) ? j.data[0].values : [];
  const out: { day: string; value: number }[] = [];
  for (const x of vals) {
    const day = dayOfEnd(x?.end_time);
    if (day && Date.parse(String(x.end_time)) <= now && typeof x.value === 'number' && Number.isFinite(x.value)) out.push({ day, value: x.value });
  }
  return out;
}

const guard = (err: unknown) => {
  const kind = classifyMeta(err).kind;
  if (kind === 'auth' || kind === 'rate' || !(err instanceof GraphError)) throw err;
};

/** Instagram: the last `days` days of window=1, the 7 day windows ending 7, 14, 21, 28 days before the last full day, and the 28 day window ending 28 days before. */
export async function instagramReachHistory(accountId: string, token: string, g: Graph, now: Date, days: number, raw: unknown[]): Promise<NativeObs[]> {
  const endDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - DAY_S * 1000;
  const out: NativeObs[] = [];
  const query = { metric: 'reach', period: 'day', metric_type: 'time_series', since: String(Math.floor(endDay / 1000) - (days - 1) * DAY_S), until: String(Math.floor(endDay / 1000) + DAY_S - 1) };
  try {
    const j = await g.get(`/${accountId}/insights`, query, token);
    raw.push({ path: `/${accountId}/insights`, query, response: j });
    for (const p of points(j, now.getTime())) out.push(okRow(NATIVE, windowKey(1), 'window', p.day, p.value, g.version));
  } catch (err) { guard(err); }
  for (const back of [7, 14, 21, 28].filter((b) => b <= days)) {
    const o = await instagramWindow(accountId, token, g, endDay - back * DAY_S * 1000, 7, raw);
    if (o.availability === 'ok') out.push(o);
  }
  if (days >= 28) {
    const o = await instagramWindow(accountId, token, g, endDay - 28 * DAY_S * 1000, 28, raw);
    if (o.availability === 'ok') out.push(o);
  }
  return out;
}

/** Facebook: one call per window length (1, 7, 28), each returning a rolling value for every day in the range. Plus follower history from page_follows. */
export async function facebookHistory(pageId: string, token: string, g: Graph, now: Date, days: number, raw: unknown[]): Promise<NativeObs[]> {
  const out: NativeObs[] = [];
  const until = Math.floor(now.getTime() / 1000);
  const since = until - days * DAY_S;
  for (const [win, period] of Object.entries(FB_PERIOD)) {
    const query = { metric: 'page_total_media_view_unique', period, since: String(since), until: String(until) };
    try {
      const j = await g.get(`/${pageId}/insights`, query, token);
      raw.push({ path: `/${pageId}/insights`, query, response: j });
      for (const p of points(j, now.getTime())) out.push(okRow(NATIVE, windowKey(Number(win)), 'window', p.day, p.value, g.version));
    } catch (err) { guard(err); }
  }
  const q = { metric: 'page_follows', period: 'day', since: String(since), until: String(until) };
  try {
    const j = await g.get(`/${pageId}/insights`, q, token);
    raw.push({ path: `/${pageId}/insights`, query: q, response: j });
    for (const p of points(j, now.getTime())) out.push(okRow(FOLLOWERS, dimKey({}), 'day', p.day, p.value, g.version));
  } catch (err) { guard(err); }
  return out;
}
