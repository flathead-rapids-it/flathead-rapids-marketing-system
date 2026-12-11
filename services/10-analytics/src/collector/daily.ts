// The daily step (design section 7): turns what the collector stored (lifetime counters read at some moment, and native
// day rows) into one value per object, metric and day in meas_obs_daily. The dashboard reads only that table.
// No Meta call. Safe to run again: the same input gives the same rows (upsert on the table key).
import { DEFS } from '../rollup/index.js';
import type { MetricDef } from '../core/types.js';
import { insertMany, type Db } from './db.js';

/** Days re-read on every run: late numbers (Meta, up to 4 days) change the last days, so they are rebuilt each time. */
export const REREAD_DAYS = 5;

export interface Snap { day: string; at: number; value: number | null; availability: string; currency: string | null }
export interface DayOut { day: string; value: number | null; availability: string; currency: string | null; basis: 'snapshot_diff' | 'snapshot_last' | 'native_day' }

const sumOverTime = (def: MetricDef) => def.additive && def.agg_time === 'sum';

/**
 * Lifetime snapshots of one metric to day rows. Counters that add up (views, likes) become the growth between two
 * reads, put on the day of the later read; the first read goes on the publish day. A counter that went down is
 * clamped to 0 growth (Meta revised it). Metrics that do not add up (reach, followers) keep the last read of each day.
 * A day with no read gets no row: a missing day is never 0.
 * shortcut: days are UTC dates and growth between far-apart reads lands on the later day; fine for the 1h/24h/72h/7d ladder.
 */
export function lifetimeToDaily(def: MetricDef, snaps: Snap[], publishedDay: string | null): DayOut[] {
  const lastOfDay = new Map<string, Snap>();
  for (const s of [...snaps].sort((a, b) => a.at - b.at)) lastOfDay.set(s.day, s);
  const days = [...lastOfDay.values()];
  const out = new Map<string, DayOut>();
  const add = sumOverTime(def);
  let prev: number | null = null;
  for (const s of days) {
    const ok = s.availability === 'ok' && s.value !== null && Number.isFinite(s.value);
    if (!ok) {
      if (!out.has(s.day)) out.set(s.day, { day: s.day, value: null, availability: s.availability, currency: s.currency, basis: add ? 'snapshot_diff' : 'snapshot_last' });
      continue;
    }
    let day = s.day;
    let value = s.value as number;
    if (add) {
      value = Math.max(0, value - (prev ?? 0));
      if (prev === null && publishedDay && publishedDay < day) day = publishedDay;
      prev = s.value as number;
    }
    out.set(day, { day, value, availability: 'ok', currency: s.currency, basis: add ? 'snapshot_diff' : 'snapshot_last' });
  }
  return [...out.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

const dayOf = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

/**
 * Rebuilds meas_obs_daily for every object read in the last `days` days. An object with no daily rows yet gets its whole
 * history; one that has rows only gets its last `days` days rewritten (older days cannot change).
 */
export async function buildDaily(db: Db, now: Date, days = REREAD_DAYS, only?: string[]): Promise<{ objects: number; rows: number }> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const cutoff = dayOf(since);
  const touched = await db.query(`SELECT DISTINCT object_id FROM meas_obs WHERE fetched_at >= $1 LIMIT 500`, [since]);
  // `only` limits the rebuild to those objects (the one-off account backfill).
  if (only) touched.rows = touched.rows.filter((t) => only.includes(t.object_id));
  let rows = 0;
  for (const t of touched.rows) {
    const id = t.object_id;
    const obj = (await db.query('SELECT published_at FROM meas_object WHERE id = $1', [id])).rows[0];
    const publishedDay = obj?.published_at ? dayOf(obj.published_at) : null;
    const has = (await db.query('SELECT 1 FROM meas_obs_daily WHERE object_id = $1 LIMIT 1', [id])).rows.length > 0;
    const obs = (await db.query(
      `SELECT metric, dim_key, period, to_char(period_start, 'YYYY-MM-DD') AS period_start, fetched_at, value, availability, currency FROM meas_obs WHERE object_id = $1`,
      [id]
    )).rows;
    const groups = new Map<string, any[]>();
    for (const o of obs) {
      const k = `${o.metric}\u0000${o.dim_key}\u0000${o.period === 'lifetime' ? 'lifetime' : 'day'}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(o);
    }
    const out: unknown[][] = [];
    const seen = new Set<string>(); // one row per table key in a statement (an upsert cannot touch a row twice)
    for (const [k, list] of groups) {
      const [metric, dimKey, kind] = k.split('\u0000');
      const def = DEFS.get(metric);
      if (!def) continue;
      const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
      let dayRows: DayOut[];
      if (kind === 'lifetime') {
        dayRows = lifetimeToDaily(def, list.map((o) => ({ day: dayOf(o.fetched_at), at: new Date(o.fetched_at).getTime(), value: num(o.value), availability: o.availability, currency: o.currency ?? null })), publishedDay);
      } else {
        // Native day rows: one value per day, the latest read wins.
        const byDay = new Map<string, any>();
        for (const o of [...list].sort((a, b) => new Date(a.fetched_at).getTime() - new Date(b.fetched_at).getTime())) byDay.set(o.period_start, o);
        dayRows = [...byDay.entries()].map(([day, o]) => ({ day, value: num(o.value), availability: o.availability, currency: o.currency ?? null, basis: 'native_day' as const }));
      }
      for (const r of dayRows) {
        if (has && r.day < cutoff) continue;
        const key = `${metric}|${dimKey}|${r.day}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([id, metric, dimKey, r.day, r.value, r.availability, r.currency, r.basis]);
      }
    }
    await insertMany(db, 'meas_obs_daily', ['object_id', 'metric', 'dim_key', 'day', 'value', 'availability', 'currency', 'basis'], out,
      'ON CONFLICT (object_id, metric, dim_key, day) DO UPDATE SET value = EXCLUDED.value, availability = EXCLUDED.availability, currency = EXCLUDED.currency, basis = EXCLUDED.basis');
    rows += out.length;
  }
  await db.query(`INSERT INTO meas_run (kind, started_at, finished_at, objects, note) VALUES ('rollup', $1, $1, $2, $3)`, [now, touched.rows.length, `daily rows ${rows}, re-read ${days} d`]);
  return { objects: touched.rows.length, rows };
}
