// YouTube videos and Shorts, through the YouTube Analytics API v2 (reports.query). Read only: GET reports, plus the
// OAuth refresh call. The platform is OFF (meas_platform.enabled = false) and no credential exists yet, so nothing here
// has run against the live API. Items marked "unverified" come from the docs only, not from an answer we saw.
//   docs: https://developers.google.com/youtube/analytics/reference/reports/query
//         https://developers.google.com/youtube/analytics/channel_reports
// shortcut: lifetime-to-date totals per video (no day series) and one account per run; add `day` series and
// fetchAccountDay when the dashboard needs daily curves.
import type { NativeObs } from '../core/types.js';
import { okRow, unavailable } from './meta-common.js';
import type { Graph } from './graph.js';
import type { ErrorKind, MeasObject, PlatformAdapter } from './types.js';

export const API_VERSION = 'v2';
const REPORTS_URL = 'https://youtubeanalytics.googleapis.com/v2/reports';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

// Metric groups. Each group is its own call; a 400 splits the group into single-metric calls (design section 6).
export const CORE_METRICS = ['views', 'engagedViews', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage'];
export const ENGAGEMENT_METRICS = ['likes', 'dislikes', 'comments', 'shares', 'subscribersGained', 'subscribersLost', 'videosAddedToPlaylists'];
// Card clicks are not offered for every video (unverified); a 400 turns into an 'na' row.
export const VIDEO_ONLY_METRICS = ['cardClicks'];

// ---- schedule: daily to day 60, then weekly to about day 180 (data arrives by day; design section 6) ----------
const range = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
export const OFFSETS_H = [...range(24, 1440, 24), ...range(1608, 4320, 168)];
export function nextFetch(ageHours: number, stage: number): { delayHours: number; nextStage: number } | null {
  for (let k = stage + 1; k < OFFSETS_H.length; k++) if (OFFSETS_H[k] > ageHours) return { delayHours: OFFSETS_H[k] - ageHours, nextStage: k };
  return null;
}

// ---- errors ---------------------------------------------------------------------------------------------------
export class YtError extends Error {
  constructor(message: string, readonly kind: 'api' | 'auth' | 'network', readonly status?: number, readonly reason?: string, readonly retryAfterS?: number) {
    super(message);
  }
}

const QUOTA_REASONS = new Set(['quotaExceeded', 'rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded']);

export function classifyYoutube(err: unknown): { kind: ErrorKind; retryAfterS?: number } {
  if (!(err instanceof YtError)) return { kind: 'transient' };
  if (err.kind === 'auth' || err.status === 401) return { kind: 'auth' };
  if (err.status === 429 || (err.status === 403 && err.reason && QUOTA_REASONS.has(err.reason))) return { kind: 'rate', retryAfterS: err.retryAfterS ?? 3600 };
  if (err.status === 403) return { kind: 'auth' }; // missing scope or channel access (unverified error shape)
  if (err.status === 404) return { kind: 'permanent' };
  return { kind: 'transient' };
}

// ---- client ---------------------------------------------------------------------------------------------------
export interface YtSecret { client_id: string; client_secret: string; refresh_token: string }
export type FetchFn = typeof fetch;

export interface YtClient {
  report(query: Record<string, string>): Promise<any>;
}

/** Reads the secret JSON, trades the refresh token for an access token once per run, and sends it in the Authorization header. */
export function createYtClient(cfg: { fetch: FetchFn; secretJson: string | undefined; timeoutMs?: number }): YtClient {
  let access: string | undefined;
  const timeout = cfg.timeoutMs ?? 10_000;
  const secret = (): YtSecret => {
    let s: Partial<YtSecret> = {};
    try { s = JSON.parse(cfg.secretJson ?? ''); } catch { /* handled below */ }
    if (!s.client_id || !s.client_secret || !s.refresh_token) throw new YtError('YouTube credentials are not configured', 'auth');
    return s as YtSecret;
  };
  const send = async (url: string, init: RequestInit) => {
    let res: Response;
    try { res = await cfg.fetch(url, { ...init, signal: AbortSignal.timeout(timeout) }); }
    catch (err) { throw new YtError(`YouTube did not answer: ${(err as Error).name}`, 'network'); }
    let json: any;
    try { json = await res.json(); } catch { json = undefined; }
    return { res, json };
  };
  const fail = (res: Response, json: any, what: string): never => {
    const reason = json?.error?.errors?.[0]?.reason ?? (typeof json?.error === 'string' ? json.error : undefined);
    const msg = `${what} error ${json?.error?.code ?? res.status}${reason ? `/${reason}` : ''}: ${String(json?.error?.message ?? json?.error_description ?? 'unknown').slice(0, 200)}`;
    throw new YtError(msg, res.status === 401 || reason === 'invalid_grant' ? 'auth' : 'api', res.status, reason, Number(res.headers?.get?.('retry-after')) || undefined);
  };
  const accessToken = async () => {
    if (access) return access;
    const s = secret();
    const { res, json } = await send(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: s.client_id, client_secret: s.client_secret, refresh_token: s.refresh_token }),
    });
    if (!res.ok || typeof json?.access_token !== 'string') fail(res, json, 'YouTube sign-in');
    access = json.access_token as string;
    return access;
  };
  return {
    async report(query) {
      const token = await accessToken();
      const { res, json } = await send(`${REPORTS_URL}?${new URLSearchParams(query)}`, { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok || json === undefined || json.error) fail(res, json, 'YouTube');
      return json;
    },
  };
}

// ---- reading ----------------------------------------------------------------------------------------------------
const v = API_VERSION;

/** Header names and the first row as { name: number | null }. No rows = empty set (the API omits `rows`). */
export function readRow(j: any): { names: string[]; row: unknown[] | undefined; headers: { name: string; columnType: string }[] } {
  const headers: { name: string; columnType: string }[] = Array.isArray(j?.columnHeaders) ? j.columnHeaders : [];
  return { names: headers.map((h) => h.name), row: Array.isArray(j?.rows) ? j.rows[0] : undefined, headers };
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** One group of metrics: all in one call, one by one when the call is refused with 400. Every metric asked for gets a row. */
async function metricGroup(yt: YtClient, base: Record<string, string>, metrics: string[], g: Pick<Graph, 'calls'>, raw: unknown[]): Promise<NativeObs[]> {
  const ask = async (ms: string[]) => {
    g.calls++;
    const q = { ...base, metrics: ms.join(',') };
    const j = await yt.report(q);
    raw.push({ query: q, response: j });
    return j;
  };
  const answer = (ms: string[], j: any): NativeObs[] => {
    const { names, row } = readRow(j);
    return ms.map((m) => {
      const i = names.indexOf(m);
      const n = row && i >= 0 ? num(row[i]) : null;
      // No rows, a missing column or a non-number: unavailable, never 0.
      return n === null ? unavailable(m, 'na', 'empty_response', v) : okRow(m, n, v);
    });
  };
  try {
    return answer(metrics, await ask(metrics));
  } catch (err) {
    if (!(err instanceof YtError) || err.status !== 400) throw err;
    if (metrics.length === 1) return [unavailable(metrics[0], 'na', 'error_400', v)];
  }
  const out: NativeObs[] = [];
  for (const m of metrics) {
    try { out.push(...answer([m], await ask([m]))); }
    catch (err) {
      if (err instanceof YtError && err.status === 400) out.push(unavailable(m, 'na', 'error_400', v));
      else throw err;
    }
  }
  return out;
}

/** views by insightTrafficSourceType, as native rows `views_by_traffic` with one dimension. */
export function readTraffic(j: any): NativeObs[] {
  const { names } = readRow(j);
  const rows: unknown[][] = Array.isArray(j?.rows) ? j.rows : [];
  const d = names.indexOf('insightTrafficSourceType');
  const m = names.indexOf('views');
  if (!rows.length || d < 0 || m < 0) return [unavailable('views_by_traffic', 'na', 'empty_response', v)];
  const out: NativeObs[] = [];
  for (const r of rows) {
    const n = num(r[m]);
    const key = String(r[d]).replace(/[;=]/g, '_').trim().slice(0, 100);
    if (n !== null && key) out.push(okRow('views_by_traffic', n, v, `insightTrafficSourceType=${key}`));
  }
  return out.length ? out : [unavailable('views_by_traffic', 'na', 'empty_response', v)];
}

const day = (d: Date) => d.toISOString().slice(0, 10);

export interface YoutubeDeps { client?: (env: NodeJS.ProcessEnv) => YtClient; now?: () => Date }

export function createYoutube(deps: YoutubeDeps = {}): PlatformAdapter {
  const now = deps.now ?? (() => new Date());
  return {
    platform: 'youtube',
    side: 'organic',
    // The Analytics API's own quota was not read (unverified); this ceiling is ours and small.
    rateLimit: { maxCallsPerRun: 40, stopAtUsagePct: 100 },
    // YouTube says the most recent days are missing from a day report (docs); 72 h is our guess (unverified).
    settlingHours: 72,
    schedule: ({ ageHours, stage }) => nextFetch(ageHours, stage),
    classify: classifyYoutube,

    async fetchObject(obj: MeasObject, g: Graph) {
      const yt = (deps.client ?? ((env) => createYtClient({ fetch: globalThis.fetch, secretJson: env.YOUTUBE_OAUTH_JSON })))(process.env);
      const raw: unknown[] = [];
      const start = day(obj.publishedAt ?? new Date(now().getTime() - 30 * 86_400_000));
      const base = { ids: 'channel==MINE', startDate: start, endDate: day(now()), filters: `video==${obj.platformObjectId}` };
      const obs: NativeObs[] = [];
      obs.push(...(await metricGroup(yt, base, CORE_METRICS, g, raw)));
      obs.push(...(await metricGroup(yt, base, ENGAGEMENT_METRICS, g, raw)));
      if (obj.objectType === 'video') obs.push(...(await metricGroup(yt, base, VIDEO_ONLY_METRICS, g, raw)));
      g.calls++;
      const q = { ...base, metrics: 'views', dimensions: 'insightTrafficSourceType' };
      const tj = await yt.report(q);
      raw.push({ query: q, response: tj });
      obs.push(...readTraffic(tj));
      return { obs, raw };
    },
  };
}

export const youtube = createYoutube();
