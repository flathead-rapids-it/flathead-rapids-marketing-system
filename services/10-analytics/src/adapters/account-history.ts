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

// ---- a date range (action account_backfill with from/to). GET only, only days that have no stored row. ----
// shortcut: Instagram time_series is asked in 28 day pieces and Facebook in 80 day pieces. Meta's page states no span for Instagram
// and 90 days for Pages; if Instagram refuses a piece, that piece is skipped and shows as missing (never as 0).

const DAY_MS = DAY_S * 1000;
const FB_PIECE_DAYS = 80;
const IG_PIECE_DAYS = 28;
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
/** Stored day rows to skip: `${kind}|${day}` where kind is window=N or followers. */
export type Have = Set<string>;

export interface RangeCtx { g: Graph; now: Date; raw: unknown[]; have: Have; maxCalls: number; deadline: number; pause: () => Promise<void> }

const stop = (c: RangeCtx) => c.g.calls >= c.maxCalls || Date.now() > c.deadline;

/** Instagram: each day's own reach (time_series, pieces), then the 7 and 28 day number ending on each day of the range. */
export async function instagramRange(accountId: string, token: string, from: string, to: string, c: RangeCtx): Promise<{ obs: NativeObs[]; stopped?: string }> {
  const obs: NativeObs[] = [];
  const { g } = c;
  for (let a = dayMs(from); a <= dayMs(to); a += IG_PIECE_DAYS * DAY_MS) {
    if (stop(c)) return { obs, stopped: 'call or time ceiling' };
    const b = Math.min(a + (IG_PIECE_DAYS - 1) * DAY_MS, dayMs(to));
    const query = { metric: 'reach', period: 'day', metric_type: 'time_series', since: String(a / 1000), until: String(Math.min(b / 1000 + 2 * DAY_S, Math.floor(c.now.getTime() / 1000))) }; // a day's value ends the next morning, so ask one day past it; days outside from..to are dropped below
    try {
      const j = await g.get(`/${accountId}/insights`, query, token);
      c.raw.push({ path: `/${accountId}/insights`, query, response: j });
      for (const p of points(j, c.now.getTime())) if (p.day >= from && p.day <= to && !c.have.has(`window=1|${p.day}`)) obs.push(okRow(NATIVE, windowKey(1), 'window', p.day, p.value, g.version));
    } catch (err) { guard(err); }
    await c.pause();
  }
  for (const win of [7, 28]) {
    for (let e = dayMs(from); e <= dayMs(to); e += DAY_MS) {
      const day = iso(e);
      if (c.have.has(`window=${win}|${day}`)) continue;
      if (stop(c)) return { obs, stopped: 'call or time ceiling' };
      const o = await instagramWindow(accountId, token, g, e, win, c.raw);
      if (o.availability === 'ok') obs.push(o);
      await c.pause();
    }
  }
  return { obs };
}

/** Facebook: windows 1, 7, 28 and followers, each in pieces of 80 days (Meta allows 90 per call). */
export async function facebookRange(pageId: string, token: string, from: string, to: string, c: RangeCtx): Promise<{ obs: NativeObs[]; stopped?: string }> {
  const obs: NativeObs[] = [];
  const { g } = c;
  const series: { metric: string; period: string; kind: string; native: string; dim: string; per: string }[] = [
    ...Object.entries(FB_PERIOD).map(([win, period]) => ({ metric: 'page_total_media_view_unique', period, kind: `window=${win}`, native: NATIVE, dim: windowKey(Number(win)), per: 'window' })),
    { metric: 'page_follows', period: 'day', kind: 'followers', native: FOLLOWERS, dim: dimKey({}), per: 'day' },
  ];
  for (const s of series) {
    for (let a = dayMs(from); a <= dayMs(to); a += FB_PIECE_DAYS * DAY_MS) {
      if (stop(c)) return { obs, stopped: 'call or time ceiling' };
      const b = Math.min(a + (FB_PIECE_DAYS - 1) * DAY_MS, dayMs(to));
      const query = { metric: s.metric, period: s.period, since: String(a / 1000), until: String(Math.min(b / 1000 + 2 * DAY_S, Math.floor(c.now.getTime() / 1000))) };
      try {
        const j = await g.get(`/${pageId}/insights`, query, token);
        c.raw.push({ path: `/${pageId}/insights`, query, response: j });
        for (const p of points(j, c.now.getTime())) if (p.day >= from && p.day <= to && !c.have.has(`${s.kind}|${p.day}`)) obs.push(okRow(s.native, s.dim, s.per, p.day, p.value, g.version));
      } catch (err) { guard(err); }
      await c.pause();
    }
  }
  return { obs };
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
