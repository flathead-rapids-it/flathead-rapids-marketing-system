// Whole-account reach (design: .review/measure-reach-design-build.md). Reach counts each person once, so a number for a
// window of days is NOT the sum of its days. Meta computes the window itself; we ask once per window and store that number.
// Stored on the platform's `account` object as native name `account_reach`, dim_key `window=<days>`, period `window`,
// period_start = the last day of the window. GET only. Read-only calls: one per window, once a day, per platform.
import { dimKey } from '../core/availability.js';
import type { NativeObs } from '../core/types.js';
import { GraphError, type Graph } from './graph.js';
import { classifyMeta, unavailable } from './meta-common.js';

/** Windows we keep. 1, 7 and 28 are the ones Meta itself offers on Facebook (day, week, days_28) and the portal's 7 and 28 day chips. */
export const REACH_WINDOWS = [1, 7, 28] as const;
export const NATIVE = 'account_reach';
export const windowKey = (days: number): string => dimKey({ window: String(days) });

const DAY_S = 86_400;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** An account is read once a day, forever. Its stage only counts the reads. */
export const accountSchedule = (stage: number) => ({ delayHours: 24, nextStage: stage + 1 });

function row(days: number, value: number | null, end: string, v: string, why?: { availability: 'na' | 'restricted'; reason: string }): NativeObs {
  const dim = windowKey(days);
  if (value === null) return { ...unavailable(NATIVE, why?.availability ?? 'na', why?.reason ?? 'empty_response', v), dimKey: dim, period: 'window', periodStart: end };
  return { nativeName: NATIVE, dimKey: dim, period: 'window', periodStart: end, value, availability: 'ok', apiVersion: v };
}

/** A failed window is one empty row, never a failed object: a missing permission must show as such, not stop the daily read. Auth and rate errors still stop the run. */
function failed(err: unknown, days: number, end: string, v: string): NativeObs {
  const kind = classifyMeta(err).kind;
  if (kind === 'auth' || kind === 'rate' || !(err instanceof GraphError)) throw err;
  const perm = err.code === 10 || err.code === 200 || (err.code !== undefined && err.code >= 200 && err.code < 300);
  return row(days, null, end, v, { availability: perm ? 'restricted' : 'na', reason: `error_${err.code ?? 'x'}` });
}

/**
 * Instagram: GET /{ig-user}/insights?metric=reach&metric_type=total_value&period=day&since&until, one call per window.
 * The window ends on the last full UTC day (Meta can lag up to 48 h, so the newest day may still grow).
 * shortcut: since/until are UTC day edges; Instagram cuts days at its own time zone, so a window can be off by hours. Quality 'close'.
 */
export async function instagramAccountReach(accountId: string, token: string, g: Graph, now: Date, raw: unknown[]): Promise<NativeObs[]> {
  const endDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - DAY_S * 1000;
  const end = iso(endDay);
  const out: NativeObs[] = [];
  for (const days of REACH_WINDOWS) {
    const since = Math.floor(endDay / 1000) - (days - 1) * DAY_S;
    const until = Math.floor(endDay / 1000) + DAY_S - 1;
    const query = { metric: 'reach', period: 'day', metric_type: 'total_value', since: String(since), until: String(until) };
    try {
      const j = await g.get(`/${accountId}/insights`, query, token);
      raw.push({ path: `/${accountId}/insights`, query, response: j });
      const v = j?.data?.[0]?.total_value?.value;
      out.push(row(days, typeof v === 'number' && Number.isFinite(v) ? v : null, end, g.version));
    } catch (err) {
      out.push(failed(err, days, end, g.version));
    }
  }
  return out;
}

const FB_PERIOD: Record<number, string> = { 1: 'day', 7: 'week', 28: 'days_28' };

/**
 * Facebook Page: GET /{page}/insights?metric=page_total_media_view_unique&period=day|week|days_28 (Meta's own unique viewers for the window;
 * page_impressions_unique is gone since June 2025). The last value's end_time is the end of the window; minus 12 h it falls on its last day.
 */
export async function facebookAccountReach(pageId: string, token: string, g: Graph, raw: unknown[]): Promise<NativeObs[]> {
  const out: NativeObs[] = [];
  for (const days of REACH_WINDOWS) {
    const query = { metric: 'page_total_media_view_unique', period: FB_PERIOD[days] };
    const fallbackEnd = iso(Date.now() - DAY_S * 1000);
    try {
      const j = await g.get(`/${pageId}/insights`, query, token);
      raw.push({ path: `/${pageId}/insights`, query, response: j });
      const vals: any[] = Array.isArray(j?.data?.[0]?.values) ? j.data[0].values : [];
      // Newest value whose window has already ended (a value stamped in the future would be a partial day).
      const last = [...vals].reverse().find((x) => Date.parse(String(x?.end_time ?? '')) <= Date.now());
      const t = Date.parse(String(last?.end_time ?? ''));
      const v = last?.value;
      out.push(row(days, typeof v === 'number' && Number.isFinite(v) && Number.isFinite(t) ? v : null, Number.isFinite(t) ? iso(t - 12 * 3_600_000) : fallbackEnd, g.version));
    } catch (err) {
      out.push(failed(err, days, fallbackEnd, g.version));
    }
  }
  return out;
}
