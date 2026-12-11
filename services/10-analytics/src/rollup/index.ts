// Rollup math for the read API (design 4.3, 5.2). Pure: rows in, scopes out.
// Rules: only ok values are added. na, restricted and error are counted, never summed, never read as 0.
// Unique metrics (reach) are never added across objects. A ratio is computed from sums, never averaged.
import { rollup, type Reading, type Rollup } from '../core/availability.js';
import { DERIVED_NAMES, derive, engagementRate, interactionsStd, INTERACTION_PARTS, netFollowsFromGauge, type Derived, type Totals } from '../core/derive.js';
import { METRICS } from '../core/registry.js';
import type { Availability, MetricDef } from '../core/types.js';
import { weekStart } from './dates.js';

export const DEFS = new Map<string, MetricDef>(METRICS.map((m) => [m.metric, m]));

/** One row of meas_obs_daily joined with its object and platform. */
export interface DayRow {
  objectId: string;
  objectType: string;
  platform: string;
  side: string;
  metric: string;
  day: string;
  value: number | null;
  availability: string;
  currency: string | null;
}

export interface ObjReading extends Reading {
  asOf?: string;
  currency?: string | null;
}

export interface ObjScope {
  id: string;
  objectType: string;
  platform: string;
  side: string;
  readings: Record<string, ObjReading>;
}

/** What the API returns for one number. value is null unless availability is ok. */
export interface Scope {
  value: number | null;
  availability: 'ok' | 'pending' | 'na';
  n_ok: number;
  n_na: number;
  n_pending: number;
  /** no_data, settling, not_available, partial, not_additive, mixed_currency, not_rollable, or a derive reason. */
  reason?: string;
  /** Set by sumOfItemsScope: the number adds each item's own count, so one person seen in two items counts twice. */
  may_double_count?: boolean;
  as_of?: string;
  currency?: string | null;
  basis?: string;
}

const AVAIL: Availability[] = ['ok', 'na', 'pending', 'restricted', 'error'];
const asAvailability = (a: string): Availability => (AVAIL.includes(a as Availability) ? (a as Availability) : 'error');

/** One object's value for a metric over the days given: summed when the metric adds up over time, else the latest day. */
export function objectReading(def: MetricDef, days: Pick<DayRow, 'day' | 'value' | 'availability' | 'currency'>[]): ObjReading {
  const ok = days.filter((d) => d.availability === 'ok' && d.value !== null && Number.isFinite(d.value)).sort((a, b) => (a.day < b.day ? -1 : 1));
  if (ok.length) {
    const last = ok[ok.length - 1];
    const value = def.additive && def.agg_time === 'sum' ? ok.reduce((s, d) => s + (d.value as number), 0) : (last.value as number);
    return { value, availability: 'ok', asOf: last.day, currency: last.currency };
  }
  if (!days.length) return { value: null, availability: 'na', reason: 'no_data' };
  if (days.some((d) => d.availability === 'pending')) return { value: null, availability: 'pending', reason: 'settling' };
  return { value: null, availability: asAvailability(days[0].availability) === 'ok' ? 'na' : asAvailability(days[0].availability), reason: 'not_available' };
}

/** Group rows by object and give each object one reading per metric. Fills interactions_std from its parts when it is missing. */
export function buildObjects(rows: DayRow[]): ObjScope[] {
  const byObj = new Map<string, { head: DayRow; byMetric: Map<string, DayRow[]> }>();
  for (const r of rows) {
    if (!DEFS.has(r.metric)) continue;
    let o = byObj.get(r.objectId);
    if (!o) byObj.set(r.objectId, (o = { head: r, byMetric: new Map() }));
    const list = o.byMetric.get(r.metric);
    if (list) list.push(r);
    else o.byMetric.set(r.metric, [r]);
  }
  return [...byObj.entries()].map(([id, o]) => {
    const readings: Record<string, ObjReading> = {};
    for (const [metric, days] of o.byMetric) readings[metric] = objectReading(DEFS.get(metric)!, days);
    if (!readings.interactions_std) {
      const parts: Record<string, { value: number | null; availability: string }> = {};
      for (const p of INTERACTION_PARTS) if (readings[p]) parts[p] = readings[p];
      const sum = interactionsStd(parts);
      if (sum.status === 'ok') readings.interactions_std = { value: sum.value, availability: 'ok' };
    }
    return { id, objectType: o.head.objectType, platform: o.head.platform, side: o.head.side, readings };
  });
}

function finish(r: Rollup, value: number | null, reason?: string): Scope {
  const availability = value !== null ? 'ok' : r.n_pending > 0 && r.n_ok === 0 ? 'pending' : 'na';
  let why = reason;
  if (!why) {
    if (r.n_ok === 0) why = r.n_pending > 0 ? 'settling' : r.n_na > 0 ? 'not_available' : 'no_data';
    else if (r.n_na + r.n_pending > 0) why = 'partial';
  }
  return { value, availability, n_ok: r.n_ok, n_na: r.n_na, n_pending: r.n_pending, ...(why ? { reason: why } : {}) };
}

/** One metric over a set of objects. */
export function metricScope(def: MetricDef, objs: ObjScope[]): Scope {
  let items = objs.filter((o) => o.readings[def.metric]);
  // A unique count (reach) is meaningful only where the platform gives it for the whole account.
  if (def.dedup === 'unique') {
    const account = items.filter((o) => o.objectType === 'account');
    // Posts report it but no account total is collected: say that, not "No numbers yet".
    if (!account.length && items.some((o) => o.readings[def.metric].availability === 'ok')) return { value: null, availability: 'na', n_ok: 0, n_na: 0, n_pending: 0, reason: 'no_account_total' };
    items = account;
  }
  const r = rollup(items.map((o) => o.readings[def.metric]));
  const oks = items.map((o) => o.readings[def.metric]).filter((x) => x.availability === 'ok');
  const asOf = oks.map((x) => x.asOf ?? '').sort().pop() || undefined;
  const withAsOf = (s: Scope): Scope => (asOf ? { ...s, as_of: asOf } : s);
  if (r.n_ok === 0) return finish(r, null);
  if (def.agg_time !== 'sum' && def.agg_time !== 'last') return finish(r, null, 'not_rollable');
  if (!def.additive && r.n_ok > 1) return withAsOf(finish(r, null, 'not_additive'));
  if (def.unit === 'currency') {
    const cur = new Set(oks.map((x) => x.currency ?? ''));
    if (cur.size > 1) return finish(r, null, 'mixed_currency');
    return withAsOf({ ...finish(r, r.value_sum), currency: [...cur][0] || null });
  }
  return withAsOf(finish(r, r.value_sum));
}

/**
 * An explicit, labelled path for ONE unique metric (reach) over the items of an objective: each item's own value is added.
 * It is not the unique count of people, so the answer says basis 'sum_of_items' and may_double_count. Only the
 * objective routes call it. metricScope (overview, trend, breakdown) still refuses to add reach across objects.
 */
export function sumOfItemsScope(def: MetricDef, objs: ObjScope[]): Scope {
  const items = objs.filter((o) => o.objectType !== 'account' && o.readings[def.metric]);
  const r = rollup(items.map((o) => o.readings[def.metric]));
  const asOf = items.map((o) => o.readings[def.metric]).filter((x) => x.availability === 'ok').map((x) => x.asOf ?? '').sort().pop() || undefined;
  const s = finish(r, r.n_ok ? r.value_sum : null);
  return { ...s, basis: 'sum_of_items', may_double_count: true, ...(asOf ? { as_of: asOf } : {}) };
}

/** metricScope, except a unique metric (reach) is the sum of the items. For the objective routes only. */
export function scopeForObjective(metric: string, objs: ObjScope[]): Scope {
  const def = DEFS.get(metric);
  return def && def.dedup === 'unique' ? sumOfItemsScope(def, objs) : scopeFor(metric, objs);
}

const BASIS_ORDER = ['reach', 'impressions', 'views'];

/** Names the API accepts besides registry metrics. */
export const isDerivedName = (n: string): boolean => n === 'engagement_rate' || (DERIVED_NAMES as readonly string[]).includes(n);

const calc = (name: string, t: Totals): Derived => (name === 'engagement_rate' ? engagementRate(t) : derive(name, t));

/** Inputs are added over the included objects (a ratio is sum over sum). */
function totalsOf(objs: ObjScope[]): Totals {
  const metrics = new Set(objs.flatMap((o) => Object.keys(o.readings)));
  const t: Totals = {};
  for (const m of metrics) t[m] = rollup(objs.filter((o) => o.readings[m]).map((o) => o.readings[m]));
  return t;
}

/**
 * A derived metric over a set of objects. Only objects whose own inputs are all ok are included, and only
 * those that share one basis (reach before impressions before views), so two bases are never mixed.
 */
export function derivedScope(name: string, objs: ObjScope[]): Scope {
  const groups = new Map<string, ObjScope[]>();
  let lastReason: string | undefined;
  for (const o of objs) {
    const d = calc(name, totalsOf([o]));
    if (d.status !== 'ok') { lastReason = d.reason; continue; }
    const key = d.basis ?? '';
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  if (!groups.size) {
    return { value: null, availability: 'na', n_ok: 0, n_na: objs.length, n_pending: 0, reason: objs.length ? lastReason ?? 'not_available' : 'no_data' };
  }
  const key = [...groups.keys()].sort((a, b) => (BASIS_ORDER.indexOf(a) + 1 || 99) - (BASIS_ORDER.indexOf(b) + 1 || 99))[0];
  const included = groups.get(key)!;
  const d = calc(name, totalsOf(included));
  const excluded = objs.length - included.length;
  return {
    value: d.value,
    availability: d.status === 'ok' ? 'ok' : 'na',
    n_ok: included.length,
    n_na: excluded,
    n_pending: 0,
    ...(d.reason ? { reason: d.reason } : excluded > 0 ? { reason: 'partial' } : {}),
    ...(d.basis ? { basis: d.basis } : {}),
  };
}

/** Registry metric or derived name, one entry point for routes. */
export function scopeFor(metric: string, objs: ObjScope[]): Scope {
  const def = DEFS.get(metric);
  return def ? metricScope(def, objs) : derivedScope(metric, objs);
}

/** Net followers over the period when there is no per-day follows data: followers at the end minus at the start, one account only. */
export function followersGaugeNet(rows: DayRow[]): Derived {
  const f = rows.filter((r) => r.metric === 'followers' && r.objectType === 'account' && r.availability === 'ok' && r.value !== null);
  if (!f.length) return { value: null, status: 'na', reason: 'followers not available' };
  // Each account's own end minus start, then added: follows are events (not unique people), so channels can be added.
  // An account with a single day of data has no change yet; then there is no number rather than a partial one.
  let net = 0;
  for (const id of new Set(f.map((r) => r.objectId))) {
    const mine = f.filter((r) => r.objectId === id).sort((a, b) => (a.day < b.day ? -1 : 1));
    const g = netFollowsFromGauge(mine[0].value, mine[mine.length - 1].value);
    if (g.status !== 'ok' || mine.length < 2) return { value: null, status: 'na', reason: 'followers need two days of readings' };
    net += g.value as number;
  }
  return { value: net, status: 'ok' };
}

export const asScope = (d: Derived, n: number): Scope => ({
  value: d.value,
  availability: d.status,
  n_ok: d.status === 'ok' ? n : 0,
  n_na: d.status === 'ok' ? 0 : n,
  n_pending: 0,
  ...(d.reason ? { reason: d.reason } : {}),
});

export type Grain = 'day' | 'week';

/** Rows cut into buckets (a day or a week), in order, each reduced by `compute`. Empty buckets stay, with value null. */
export function bucketSeries(rows: DayRow[], days: string[], grain: Grain, compute: (objs: ObjScope[]) => Scope): { period: string; scope: Scope }[] {
  const keyOf = (d: string) => (grain === 'week' ? weekStart(d) : d);
  const keys = [...new Set(days.map(keyOf))];
  const byKey = new Map<string, DayRow[]>(keys.map((k) => [k, []]));
  for (const r of rows) byKey.get(keyOf(r.day))?.push(r);
  return keys.map((k) => ({ period: k, scope: compute(buildObjects(byKey.get(k)!)) }));
}

export interface Delta {
  abs: number;
  /** null when the previous value is 0. */
  pct: number | null;
  direction: 'up' | 'down' | 'neutral';
  /** good, bad or neutral for the colour of the chip (cost metrics are inverted). */
  tone: 'good' | 'bad' | 'neutral';
}

/** A change is shown only when both periods have an ok value. Otherwise null and the UI says "no comparison". */
export function delta(cur: Scope, prev: Scope | null, goodDirection: 'up' | 'down' | 'neutral'): Delta | null {
  if (!prev || cur.value === null || prev.value === null || cur.n_ok === 0 || prev.n_ok === 0) return null;
  const abs = cur.value - prev.value;
  const direction = abs > 0 ? 'up' : abs < 0 ? 'down' : 'neutral';
  const tone = direction === 'neutral' || goodDirection === 'neutral' ? 'neutral' : direction === goodDirection ? 'good' : 'bad';
  return { abs, pct: prev.value === 0 ? null : (abs / Math.abs(prev.value)) * 100, direction, tone };
}

export const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
