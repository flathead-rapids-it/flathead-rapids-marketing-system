// GET /objectives/:id/scorecard: each KPI against its target. The Planner owns the targets, Analytics owns the numbers,
// so this asks Analytics (one call per window) and applies the on-track rule in ONE place. If Analytics is down the
// answer is still 200 and every card says so; the rest of the objective keeps working.
import type { Router } from 'express';
import { bad, h, objNotFound } from './common.js';
import { isDate } from './validate.js';
import type { KpiNumbers } from './analytics-client.js';
import type { Ctx } from './router.js';
import { KPI_COLS } from './router.js';

export type KpiStatus = 'met' | 'on_track' | 'behind' | 'no_target' | 'pending' | 'unavailable';

export interface Reading { value: number | null; availability: string; reason?: string; as_of?: string; basis?: string; may_double_count?: boolean }

const DAY = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const todayDenver = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

/** The window a KPI is measured over. 'objective' = the whole life so far; week and month roll back from today. */
export function windowFor(period: string, start: string, end: string | null, today: string): { from: string; to: string } {
  if (period === 'week') return { from: addDays(today, -6), to: today };
  if (period === 'month') return { from: addDays(today, -29), to: today };
  const to = end && end < today ? end : today;
  return { from: start <= to ? start : to, to };
}

/**
 * The on-track rule.
 *  - no target: 'no_target' (the value is still shown)
 *  - no value: 'pending' while Analytics says it is settling, else 'unavailable'
 *  - value >= target: 'met'
 *  - a deadline (target_by) on a whole-life KPI: on_track when pct >= the share of time used, else behind
 *  - no deadline, or a week/month KPI: not met means 'behind'
 */
export function scoreKpi(
  k: { target_value: number | null; target_by: string | null; period: string },
  r: Reading | undefined,
  ctx: { start: string; today: string }
): { status: KpiStatus; pct: number | null } {
  if (!r || r.value === null) return { status: r?.availability === 'pending' ? 'pending' : 'unavailable', pct: null };
  if (k.target_value === null || k.target_value === undefined) return { status: 'no_target', pct: null };
  const pct = k.target_value > 0 ? r.value / k.target_value : r.value > 0 ? 1 : 0;
  if (pct >= 1) return { status: 'met', pct };
  if (k.period === 'objective' && k.target_by && k.target_by > ctx.start) {
    const used = Math.min(1, Math.max(0, days(ctx.start, ctx.today) / days(ctx.start, k.target_by)));
    return { status: pct >= used ? 'on_track' : 'behind', pct };
  }
  return { status: 'behind', pct };
}

export function registerScorecard(router: Router, { deps, asTeam, load }: Ctx): void {
  router.get('/:id/scorecard', ...asTeam, h(async (req, res) => {
    const o = await load(req.params.id);
    if (!o) return objNotFound(res);
    const { from, to } = req.query as Record<string, string | undefined>;
    if ((from !== undefined && !isDate(from)) || (to !== undefined && !isDate(to))) return bad(res, 'from and to must be dates (YYYY-MM-DD)');
    const today = todayDenver();
    const kpis = (await deps.db.query(`SELECT ${KPI_COLS} FROM objective_kpis WHERE objective_id = $1 ORDER BY is_primary DESC, position, created_at`, [o.id])).rows;

    // One Analytics call per distinct window. The caller's from/to replace only the whole-life window.
    const windows = new Map<string, { from: string; to: string; metrics: Set<string> }>();
    for (const k of kpis) {
      let w = windowFor(k.period, o.start_date, o.end_date, today);
      if (k.period === 'objective' && (from || to)) w = { from: from ?? w.from, to: to ?? w.to };
      const key = `${w.from}_${w.to}`;
      if (!windows.has(key)) windows.set(key, { ...w, metrics: new Set() });
      windows.get(key)!.metrics.add(k.metric);
    }
    const answers = new Map<string, { ok: true; numbers: KpiNumbers } | { ok: false; message: string }>();
    if (deps.analytics) {
      for (const [key, w] of windows) answers.set(key, await deps.analytics.numbers(o.id, [...w.metrics].filter((m) => m !== 'signups'), w, req.headers.authorization!));
    }
    let analyticsOk = !!deps.analytics;

    const cards = kpis.map((k) => {
      let w = windowFor(k.period, o.start_date, o.end_date, today);
      if (k.period === 'objective' && (from || to)) w = { from: from ?? w.from, to: to ?? w.to };
      const a = answers.get(`${w.from}_${w.to}`);
      let reading: Reading | undefined;
      let error: string | null = null;
      if (!a) error = 'Analytics is not set up';
      else if (!a.ok) error = a.message;
      else if (k.metric === 'signups') {
        reading = { value: a.numbers.signups.total, availability: 'ok', basis: 'counted_signups' };
      } else reading = a.numbers.cards[k.metric];
      if (error) analyticsOk = false;
      const { status, pct } = error ? { status: 'unavailable' as KpiStatus, pct: null } : scoreKpi(k, reading, { start: o.start_date, today });
      return {
        kpi_id: k.id, metric: k.metric, label: k.label, source: k.source, is_primary: k.is_primary, period: k.period,
        value: reading?.value ?? null, target: k.target_value, target_by: k.target_by, pct, status,
        availability: error ? 'error' : reading?.availability ?? 'na', as_of: reading?.as_of ?? null,
        window: w, ...(error ? { error } : {}),
        // Reach adds each post's own reach, so one person who saw two posts counts twice. Say so on the card.
        ...(reading?.may_double_count ? { note: 'Sum of the reach of each post. A person who saw two posts is counted twice.', may_double_count: true } : {}),
        ...(k.metric === 'signups' && a?.ok ? { by_source: a.numbers.signups.by_source } : {}),
      };
    });
    return res.json({ objective_id: o.id, as_of_day: today, analytics_ok: analyticsOk || kpis.length === 0, data: cards });
  }));
}
