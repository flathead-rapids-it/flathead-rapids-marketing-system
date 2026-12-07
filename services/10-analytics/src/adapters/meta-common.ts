// What the Facebook and Instagram adapters share: the fetch schedule, error sorting, and the
// "ask for the whole list, split on error 100" metric call. Pure apart from the Graph calls.
import { dimKey } from '../core/availability.js';
import type { NativeObs } from '../core/types.js';
import { GraphError, type Graph } from './graph.js';
import type { ErrorKind } from './types.js';

export const LIFETIME_START = '1970-01-01';

// ---- schedule (design section 7) ----------------------------------------------------------------------------
// Hours after publish for each fetch. Index = fetch_stage = the slot of the rows that fetch writes.
// 1 h, 24 h, 72 h, 7 d, then daily to day 30, then weekly to day 90. Stories live 24 h, so 1 h, 6 h, 23 h.
const range = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
export const OFFSETS_H = [1, 24, 72, 168, ...range(192, 720, 24), ...range(888, 2160, 168)];
export const STORY_OFFSETS_H = [1, 6, 23];

export const offsetsFor = (objectType: string): number[] => (objectType === 'story' ? STORY_OFFSETS_H : OFFSETS_H);

/** The next stage is the first one after this stage whose time is still ahead. A late tick skips what it missed. */
export function nextFetch(objectType: string, ageHours: number, stage: number): { delayHours: number; nextStage: number } | null {
  const offs = offsetsFor(objectType);
  for (let k = stage + 1; k < offs.length; k++) if (offs[k] > ageHours) return { delayHours: offs[k] - ageHours, nextStage: k };
  return null;
}

export const SETTLING_HOURS = 48;

// ---- errors ---------------------------------------------------------------------------------------------------
const RATE_CODES = new Set([4, 17, 32, 341, 613]);

export function classifyMeta(err: unknown): { kind: ErrorKind; retryAfterS?: number } {
  if (!(err instanceof GraphError)) return { kind: 'transient' };
  if (err.kind === 'auth' || err.code === 102 || err.code === 467) return { kind: 'auth' };
  if (err.code !== undefined && (RATE_CODES.has(err.code) || (err.code >= 80000 && err.code < 80100)) || err.status === 429) {
    return { kind: 'rate', retryAfterS: err.retryAfterS ?? 3600 };
  }
  if (isMissing(err)) return { kind: 'permanent' };
  // Unknown errors are retried with backoff and end as 'stalled' after five tries, never as 'gone'.
  return { kind: 'transient' };
}

/** The object itself is gone (deleted on the platform), not one bad metric. */
export function isMissing(err: unknown): boolean {
  return err instanceof GraphError && (err.code === 803 || err.subcode === 33 || /does not exist|Unsupported get request/i.test(err.message));
}

// ---- listing (discovery) ----------------------------------------------------------------------------------------
export interface ListCall {
  path: string;
  token: string;
  fields: string;
  /** Used when Meta answers error 100 for `fields` (a field this version or account type does not offer). */
  minimalFields: string;
  /** Unix seconds. Sent as `since` when the edge supports it (the rest filter by `dateOf`). */
  since?: number;
  limit: number;
  /** Time of a row, to stop paging once a whole page is older than the window. Newest first is assumed, not trusted. */
  dateOf?: (row: any) => Date | null;
  sinceDate: Date;
  /** Rows at or after this time are skipped (a month window). Sent as `until` (Unix seconds) when the edge supports it. */
  until?: number;
  untilDate?: Date;
}

/**
 * All rows of one list edge inside the window, following paging cursors. Stops at `maxPages`, when a page is empty,
 * when the edge has no next page, or when every row of a page is older than the window.
 * Error 100 on the rich field list is asked again with the minimal fields; an empty list is [], not an error.
 * shortcut: rows are not sorted by us; an edge that is not newest-first and has no `since` may stop early. Meta lists newest first.
 */
export async function listPaged(g: Graph, c: ListCall, maxPages = 25, stopAtUsagePct = 60, maxCalls = 60): Promise<any[]> {
  const out: any[] = [];
  let fields = c.fields;
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    // Our own ceilings, like the tick's: stop and let the caller treat it as a rate block (1 h) rather than push Meta to its limit.
    if (page > 0 && (g.usagePct >= stopAtUsagePct || g.calls >= maxCalls)) throw new GraphError('Discovery stopped at our own call or usage limit', 'api', 429, 4, undefined, 3600);
    const query: Record<string, string> = { fields, limit: String(c.limit), ...(c.since ? { since: String(c.since) } : {}), ...(c.until ? { until: String(c.until) } : {}), ...(after ? { after } : {}) };
    let j: any;
    try {
      j = await g.get(c.path, query, c.token);
    } catch (err) {
      if (err instanceof GraphError && err.code === 100 && fields !== c.minimalFields && !isMissing(err)) { fields = c.minimalFields; page--; continue; }
      throw err;
    }
    // A row without an id cannot become an object: ignore it.
    const rows: any[] = Array.isArray(j?.data) ? j.data.filter((r: any) => r && (typeof r.id === 'string' || typeof r.id === 'number')) : [];
    if (!rows.length) break;
    const dates = c.dateOf ? rows.map(c.dateOf) : [];
    for (let i = 0; i < rows.length; i++) {
      const d = c.dateOf ? dates[i] : null;
      if (c.untilDate && d && d >= c.untilDate) continue;
      if (!d || d >= c.sinceDate) out.push(rows[i]);
    }
    after = j?.paging?.cursors?.after;
    const allOld = c.dateOf && dates.every((d) => d && d < c.sinceDate);
    if (!j?.paging?.next || !after || allOld) break;
  }
  return out;
}

export const parseDate = (v: unknown): Date | null => {
  const d = typeof v === 'string' ? new Date(v.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

// ---- metric calls ---------------------------------------------------------------------------------------------
export interface MetricCall {
  path: string;
  token: string;
  /** Extra query parameters (breakdown, metric_type). */
  query?: Record<string, string>;
  /** Metric names to ask for. Empty = the endpoint returns its own list (video_insights). */
  metrics: string[];
}

/** One name in the answer: a number, or a breakdown { like: 5, love: 7 }. */
export function numeric(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** A native dimension value as a dim_key part: no ';' or '=', short. */
export function dimPart(dim: string, value: string): string {
  const v = String(value).toLowerCase().replace(/[;=]/g, '_').trim().slice(0, 100) || '_';
  return dimKey({ [dim]: v });
}

export type Reader = (item: any, g: Graph) => NativeObs[];

/**
 * Asks for the whole list in one call. Meta fails the whole call when one metric is invalid (error 100), so on
 * error 100 each metric is asked alone: a bad one becomes an 'na' row, the rest keep their values.
 * Every metric asked for gets at least one row. Returns the answers for the S3 copy too.
 */
export async function fetchMetrics(g: Graph, call: MetricCall, read: Reader, raw: unknown[]): Promise<NativeObs[]> {
  const ask = async (metrics: string[]) => {
    const query = { ...call.query, ...(metrics.length ? { metric: metrics.join(',') } : {}) };
    const j = await g.get(call.path, query, call.token);
    raw.push({ path: call.path, query, response: j });
    return j;
  };
  const rows: NativeObs[] = [];
  const answer = (metrics: string[], j: any) => {
    const items: any[] = Array.isArray(j?.data) ? j.data : [];
    const seen = new Set<string>();
    for (const item of items) {
      if (typeof item?.name !== 'string') continue;
      seen.add(item.name);
      rows.push(...read(item, g));
    }
    // A requested metric missing from the answer is an empty set: unavailable, not zero.
    for (const m of metrics) if (!seen.has(m)) rows.push(unavailable(m, 'na', 'empty_response', g.version));
  };

  try {
    answer(call.metrics, await ask(call.metrics));
    return rows;
  } catch (err) {
    if (!(err instanceof GraphError) || err.code !== 100 || isMissing(err)) throw err;
    if (call.metrics.length <= 1) {
      if (call.metrics.length === 1) return [unavailable(call.metrics[0], 'na', 'error_100', g.version)];
      throw err;
    }
  }
  for (const m of call.metrics) {
    try {
      answer([m], await ask([m]));
    } catch (err) {
      if (err instanceof GraphError && err.code === 100 && !isMissing(err)) rows.push(unavailable(m, 'na', 'error_100', g.version));
      else if (err instanceof GraphError && err.code === 10) rows.push(unavailable(m, 'restricted', 'error_10', g.version));
      else throw err;
    }
  }
  return rows;
}

/** Metrics whose answer is a breakdown. The adapter adds one total row (sum of the parts) under this native name. */
export interface ReadOptions {
  totalNames?: Record<string, string>;
  /** Names answered as a curve (retention), not as numbers. */
  curveNames?: string[];
  curves?: { curve: string; points: [number, number][] }[];
}

/**
 * One insights item to native rows. Handles: a number, a breakdown object, Instagram total_value (with
 * breakdowns), and an empty answer (no values, no value, empty object), which is 'na', never 0.
 * shortcut: for a non-lifetime item only the newest value is kept, one row per fetch; revisit if daily series are needed.
 */
export function readItem(item: any, g: Graph, o: ReadOptions = {}): NativeObs[] {
  const name: string = item.name;
  const v = g.version;
  const empty = () => [unavailable(name, 'na', 'empty_response', v)];

  if (o.curveNames?.includes(name)) {
    const raw = Array.isArray(item.values) ? item.values[0]?.value : undefined;
    const pts: [number, number][] = Array.isArray(raw)
      ? raw.map((x, i) => [i, Number(x)] as [number, number])
      : raw && typeof raw === 'object'
        ? Object.entries(raw).map(([k, x]) => [Number(k), Number(x)] as [number, number])
        : [];
    const good = pts.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
    if (good.length) o.curves?.push({ curve: 'retention', points: good });
    return good.length ? [] : empty();
  }

  // Instagram total_value form
  if (item.total_value && typeof item.total_value === 'object') {
    const out: NativeObs[] = [];
    const total = numeric(item.total_value.value);
    if (total !== null) out.push(okRow(name, total, v));
    for (const b of item.total_value.breakdowns ?? []) {
      for (const r of b.results ?? []) {
        const n = numeric(r.value);
        if (n !== null) out.push(okRow(name, n, v, dimPart(b.dimension_keys?.[0] ?? 'type', (r.dimension_values ?? []).join('_'))));
      }
    }
    return out.length ? out : empty();
  }

  const values: any[] = Array.isArray(item.values) ? item.values : [];
  const lifetime = !item.period || item.period === 'lifetime';
  const pick = lifetime ? values[0] : values[values.length - 1];
  if (!pick) return empty();
  const period = lifetime ? 'lifetime' : String(item.period);
  const periodStart = lifetime ? LIFETIME_START : String(pick.end_time ?? '').slice(0, 10) || LIFETIME_START;
  const row = (nativeName: string, value: number, dim = ''): NativeObs => ({ nativeName, dimKey: dim, period, periodStart, value, availability: 'ok', apiVersion: v });

  const n = numeric(pick.value);
  if (n !== null) return [row(name, n)];
  if (pick.value && typeof pick.value === 'object' && !Array.isArray(pick.value)) {
    const parts = Object.entries(pick.value).filter(([, x]) => numeric(x) !== null) as [string, number][];
    if (!parts.length) return empty();
    const out = parts.map(([k, x]) => row(name, x, dimPart('type', k)));
    const totalName = o.totalNames?.[name];
    if (totalName) out.push(row(totalName, parts.reduce((s, [, x]) => s + x, 0)));
    return out;
  }
  return empty();
}

export function unavailable(name: string, availability: 'na' | 'restricted', reason: string, apiVersion: string): NativeObs {
  return { nativeName: name, dimKey: '', period: 'lifetime', periodStart: LIFETIME_START, value: null, availability, reason, apiVersion };
}

export function okRow(name: string, value: number, apiVersion: string, dim = ''): NativeObs {
  return { nativeName: name, dimKey: dim, period: 'lifetime', periodStart: LIFETIME_START, value, availability: 'ok', apiVersion };
}
