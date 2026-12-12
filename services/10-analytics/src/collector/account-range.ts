// Date range for the account numbers (event { action: 'account_backfill', platform, from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', dry_run?, max_calls? }).
// Reads only what Meta still holds and only for days that have no stored number. Missing days stay missing, never 0. GET only.
// dry_run: the same Meta reads, nothing written; the answer lists, per month and window, how many days came back with a real number.
// A run that hits its call or time ceiling writes what it has and says `stopped`; run it again to continue (stored days are skipped).
import { facebookRange, instagramRange, type RangeCtx } from '../adapters/account-history.js';
import { createGraph, type FetchFn } from '../adapters/graph.js';
import { ADAPTERS } from '../adapters/index.js';
import type { NativeObs } from '../core/types.js';
import { buildDaily } from './daily.js';
import type { Db } from './db.js';
import { writeFetch } from './observations.js';

/** Slot of the rows written by the date-range mode: its own, so they never meet a daily read or the 28 day backfill. */
export const ACCOUNT_RANGE_SLOT = 900_002;
/** About a third of Meta's limit; the run stops between calls when the headers show more. */
export const ACCOUNT_RANGE_STOP_PCT = 33;
const RANGE = { maxCalls: 150, hardMaxCalls: 400, budgetMs: 240_000, pauseMs: 250, maxDays: 400 };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface RangeEvent { platform?: string; from?: string; to?: string; dry_run?: boolean; max_calls?: number }
export interface RangeDeps { db: Db; fetch: FetchFn; token: string | undefined; version: string }
export interface RangeAccount { id: string; account_id: string; platform_object_id: string }

export async function accountRange(d: RangeDeps, ev: RangeEvent, acc: RangeAccount, now: Date) {
  const platform = ev.platform as string;
  const from = ev.from ?? '';
  const to = ev.to ?? '';
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || Number.isNaN(Date.parse(`${from}T00:00:00Z`)) || Number.isNaN(Date.parse(`${to}T00:00:00Z`))) throw new Error('account_backfill needs from and to as YYYY-MM-DD');
  const yesterday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 86_400_000).toISOString().slice(0, 10);
  if (from > to || to > yesterday) throw new Error(`account_backfill range must end on or before ${yesterday} and not start after it ends`);
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > RANGE.maxDays) throw new Error(`account_backfill range is at most ${RANGE.maxDays} days`);
  if (!d.token) throw new Error('no Meta token');
  const maxCalls = Number.isInteger(ev.max_calls) && ev.max_calls! > 0 ? Math.min(ev.max_calls!, RANGE.hardMaxCalls) : RANGE.maxCalls;
  const dry = ev.dry_run === true;

  const have = new Set<string>();
  if (!dry) {
    const r = await d.db.query(
      `SELECT metric, dim_key, to_char(day, 'YYYY-MM-DD') AS day FROM meas_obs_daily
        WHERE object_id = $1 AND day >= $2 AND day <= $3 AND metric IN ('reach', 'followers') AND availability = 'ok'`, [acc.id, from, to]);
    for (const x of r.rows) have.add(`${x.dim_key === '' ? 'followers' : x.dim_key}|${x.day}`);
  }
  const runId: string | null = dry ? null : (await d.db.query(`INSERT INTO meas_run (kind, started_at) VALUES ('account_backfill', $1) RETURNING id`, [now])).rows[0].id;
  const g = createGraph({ fetch: d.fetch, systemToken: d.token, version: d.version });
  const adapter = ADAPTERS[platform];
  const ctx: RangeCtx = {
    g, now, raw: [], have, maxCalls, deadline: Date.now() + RANGE.budgetMs,
    pause: async () => {
      if (g.usagePct >= ACCOUNT_RANGE_STOP_PCT) throw Object.assign(new Error(`usage ${g.usagePct}% reached the ${ACCOUNT_RANGE_STOP_PCT}% limit`), { usageStop: true });
      await new Promise((r) => setTimeout(r, RANGE.pauseMs));
    },
  };
  let status: 'done' | 'stopped' | 'dry_run' = dry ? 'dry_run' : 'done';
  let note = '';
  let failed = false;
  let obs: NativeObs[] = [];
  try {
    const token = await g.pageToken(process.env.META_PAGE_ID ?? '');
    const r = platform === 'instagram' ? await instagramRange(acc.platform_object_id, token, from, to, ctx) : await facebookRange(acc.platform_object_id, token, from, to, ctx);
    obs = r.obs;
    if (r.stopped) { if (!dry) status = 'stopped'; note = r.stopped; }
  } catch (err) {
    if (!dry) status = 'stopped';
    if ((err as { usageStop?: boolean }).usageStop) note = (err as Error).message;
    else {
      failed = true;
      const c = adapter.classify(err);
      note = `${c.kind}: ${String((err as Error)?.message ?? err).slice(0, 200)}`;
      if (!dry && c.kind === 'auth') await d.db.query(`UPDATE meas_account SET status = 'needs_auth', updated_at = $2 WHERE id = $1`, [acc.account_id, now]);
      if (!dry && c.kind === 'rate') {
        await d.db.query(
          `INSERT INTO meas_adapter_state (account_id, blocked_until, updated_at) VALUES ($1,$2,$3) ON CONFLICT (account_id) DO UPDATE SET blocked_until = $2, updated_at = $3`,
          [acc.account_id, new Date(now.getTime() + Math.max(c.retryAfterS ?? 0, 3600) * 1000), now]);
      }
    }
  }
  // What came back, per month and series: days with a real number, and the first values.
  const summary: Record<string, { days: number; first: string; last: string; sample: { day: string; value: number | null }[] }> = {};
  for (const o of [...obs].sort((a, b) => (a.periodStart < b.periodStart ? -1 : 1))) {
    const key = `${o.periodStart.slice(0, 7)} ${o.nativeName === 'account_followers' ? 'followers' : o.dimKey}`;
    const s = (summary[key] ??= { days: 0, first: o.periodStart, last: o.periodStart, sample: [] });
    s.days++; s.last = o.periodStart;
    if (s.sample.length < 3) s.sample.push({ day: o.periodStart, value: o.value });
  }
  let daily: unknown = null;
  if (!dry && obs.length) {
    await writeFetch(d.db, { objectId: acc.id, platform, objectType: 'account', publishedAt: null }, { obs }, ACCOUNT_RANGE_SLOT, now, runId as string);
    const back = Math.ceil((now.getTime() - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 2;
    daily = await buildDaily(d.db, now, back, [acc.id]);
  }
  if (runId) {
    await d.db.query('UPDATE meas_run SET finished_at = $2, calls = $3, objects = 1, errors = $4, note = $5 WHERE id = $1',
      [runId, new Date(), g.calls, failed ? 1 : 0,
        `${platform} account range ${from}..${to} ${status}, ${obs.length} rows, slot ${ACCOUNT_RANGE_SLOT}, usage app ${g.appCallPct}% buc ${g.bucCallPct}%${note ? `, ${note}` : ''}`.slice(0, 500)]);
  }
  return { platform, from, to, status, dry_run: dry, calls: g.calls, rows: obs.length, usage: { app_call_pct: g.appCallPct, buc_call_pct: g.bucCallPct }, ...(note ? { note } : {}), summary, daily };
}
