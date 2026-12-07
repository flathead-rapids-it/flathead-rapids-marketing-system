// One-off history backfill, one calendar month of one platform per call (event { action: 'backfill', platform, month }).
// GET only. Resumable: a second call for the same month lists again (known posts are skipped) and fetches only the posts
// that have no numbers yet. Idempotent: object keys and observation keys ignore repeats.
// Backfilled posts carry attrs.backfill = { month, at }. A post older than 90 days ends after this one read with
// settled_at set, so the dashboard can show it as "historic, final". Stories cannot be backfilled (24 h life).
import { ADAPTERS } from '../adapters/index.js';
import { createGraph, type FetchFn } from '../adapters/graph.js';
import type { MeasObject } from '../adapters/types.js';
import { buildDaily } from './daily.js';
import { insertMany, type Db } from './db.js';
import { writeFetch } from './observations.js';
import { afterSuccess, putRaw, type RawPut } from './tick.js';

export const BACKFILL_FROM = '2025-01';
/** Our own ceiling: a third of Meta's limit is about 33 percent; we stop at 40 and never accept a higher value. */
export const BACKFILL_STOP_PCT = 40;
const DEFAULTS = { maxCalls: 120, maxErrors: 3, pageSize: 25, budgetMs: 230_000 };
const MAX_FAILS = 5;

export interface BackfillEvent { platform?: string; month?: string; maxCalls?: number; stopAtUsagePct?: number; listOnly?: boolean }
export interface BackfillDeps { db: Db; fetch: FetchFn; token: string | undefined; version: string; putRaw?: RawPut; now?: () => Date }
export interface BackfillResult {
  platform: string; month: string; status: 'done' | 'partial' | 'blocked' | 'listed';
  stop?: string; found: number; created: number; fetched: number; remaining: number; errors: number; calls: number;
  usage: { app_call_pct: number; buc_call_pct: number; stop_pct: number }; error?: string; daily?: unknown;
}

/** 'YYYY-MM' to [first day, first day of next month) in UTC. Rejects months before 2025-01 and in the future. */
export function monthWindow(month: string, now: Date): { from: Date; to: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('backfill needs month as YYYY-MM');
  if (month < BACKFILL_FROM) throw new Error(`backfill starts at ${BACKFILL_FROM}`);
  const [y, m] = month.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  if (from > now) throw new Error('backfill month is in the future');
  return { from, to: new Date(Date.UTC(y, m, 1)) };
}

export async function backfillMonth(d: BackfillDeps, ev: BackfillEvent): Promise<BackfillResult> {
  const now = (d.now ?? (() => new Date()))();
  const platform = ev.platform ?? '';
  const adapter = ADAPTERS[platform];
  if (!adapter?.discover || !['facebook', 'instagram'].includes(platform)) throw new Error('backfill needs platform facebook or instagram');
  const month = ev.month ?? '';
  const { from, to } = monthWindow(month, now);
  const stopPct = Math.min(BACKFILL_STOP_PCT, Number.isFinite(ev.stopAtUsagePct) ? Number(ev.stopAtUsagePct) : BACKFILL_STOP_PCT);
  const maxCalls = Number.isInteger(ev.maxCalls) && ev.maxCalls! > 0 ? Math.min(ev.maxCalls!, 300) : DEFAULTS.maxCalls;
  const res: BackfillResult = { platform, month, status: 'done', found: 0, created: 0, fetched: 0, remaining: 0, errors: 0, calls: 0, usage: { app_call_pct: 0, buc_call_pct: 0, stop_pct: 0 } };
  if (!d.token) throw new Error('no Meta token');

  const acc = (await d.db.query(
    `SELECT a.id, a.platform_account_id, s.blocked_until FROM meas_account a
     JOIN meas_platform p ON p.platform = a.platform LEFT JOIN meas_adapter_state s ON s.account_id = a.id
     WHERE a.platform = $1 AND p.enabled = TRUE AND a.status = 'active' LIMIT 1`, [platform])).rows[0];
  if (!acc) throw new Error(`${platform} is not enabled or has no active account`);
  if (acc.blocked_until && new Date(acc.blocked_until) > now) { res.status = 'blocked'; res.stop = `blocked until ${new Date(acc.blocked_until).toISOString()}`; return res; }

  const runId: string = (await d.db.query(`INSERT INTO meas_run (kind, started_at) VALUES ('backfill', $1) RETURNING id`, [now])).rows[0].id;
  const g = createGraph({ fetch: d.fetch, systemToken: d.token, version: d.version });
  const started = Date.now(); // real clock: the budget is wall time, `now` may be injected
  const block = async (retryAfterS?: number) => {
    const until = new Date(now.getTime() + Math.max(retryAfterS ?? 0, 3600) * 1000); // back off at least 1 hour
    await d.db.query(
      `INSERT INTO meas_adapter_state (account_id, blocked_until, updated_at) VALUES ($1,$2,$3)
       ON CONFLICT (account_id) DO UPDATE SET blocked_until = $2, updated_at = $3`, [acc.id, until, now]);
  };

  try {
    // 1. List the month (small pages, stop at our usage ceiling) and make an object for each post we do not know yet.
    const found = await adapter.discover({ platformAccountId: acc.platform_account_id }, from, g, 'posts', { until: to, pageSize: DEFAULTS.pageSize, stopAtUsagePct: stopPct, maxCalls: Math.floor(maxCalls / 2) });
    res.found = found.length;
    if (!ev.listOnly) {
      for (const o of found) {
        const known = await d.db.query('SELECT 1 FROM meas_object WHERE platform = $1 AND platform_object_id = $2', [platform, o.platformObjectId]);
        if (known.rows.length) continue;
        const attrs = { ...(o.attrs ?? { source: 'platform' }), backfill: { month, at: now.toISOString() } };
        // next_fetch_at stays NULL: the 30-minute tick ignores these objects, only this job reads them.
        const ins = await d.db.query(
          `INSERT INTO meas_object (account_id, platform, platform_object_id, object_type, title, permalink, duration_s, published_at, attrs, next_fetch_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL) ON CONFLICT (platform, platform_object_id) DO NOTHING RETURNING id`,
          [acc.id, platform, o.platformObjectId, o.objectType, o.title ?? null, o.permalink ?? null, o.durationS ?? null, o.publishedAt, JSON.stringify(attrs)]);
        if (!ins.rows[0]) continue;
        res.created++;
        const mine = (await d.db.query(`SELECT id, campaign_id FROM published_posts WHERE channel = $1 AND channel_post_id = $2 AND status = 'published' LIMIT 1`, [platform, o.platformObjectId])).rows[0];
        if (mine) {
          await insertMany(d.db, 'meas_link', ['object_id', 'link_type', 'target_kind', 'target_id', 'source'], [
            [ins.rows[0].id, 'organic_of', 'campaign', String(mine.campaign_id), 'adapter'],
            [ins.rows[0].id, 'organic_of', 'published_post', String(mine.id), 'adapter'],
          ]);
        }
      }
    }

    // 2. Read the numbers of every post of this month that has none yet (also the ones a stopped earlier call left).
    const todo = () => d.db.query(
      `SELECT id, platform_object_id, object_type, published_at, fetch_stage, fail_count FROM meas_object
       WHERE platform = $1 AND status = 'active' AND last_fetched_at IS NULL AND fail_count < $2 AND attrs -> 'backfill' ->> 'month' = $3
       ORDER BY published_at DESC LIMIT 200`, [platform, MAX_FAILS, month]);
    const queue = ev.listOnly ? { rows: [] as any[] } : await todo();
    for (const row of queue.rows) {
      if (g.usagePct >= stopPct) { res.stop = `usage ${g.usagePct}% reached the ${stopPct}% limit`; break; }
      if (g.calls >= maxCalls) { res.stop = `call ceiling ${maxCalls}`; break; }
      if (Date.now() - started > DEFAULTS.budgetMs) { res.stop = 'time budget'; break; }
      if (res.errors >= DEFAULTS.maxErrors) { res.stop = `${res.errors} errors`; break; }
      const obj: MeasObject = { id: row.id, platformObjectId: row.platform_object_id, objectType: row.object_type, publishedAt: row.published_at ? new Date(row.published_at) : null, fetchStage: row.fetch_stage };
      try {
        const r = await adapter.fetchObject(obj, g);
        const at = new Date();
        await writeFetch(d.db, { objectId: obj.id, platform, objectType: obj.objectType, publishedAt: obj.publishedAt }, r, obj.fetchStage, at, runId);
        await putRaw({ db: d.db, fetch: d.fetch, token: d.token, version: d.version, putRaw: d.putRaw }, platform, obj.id, at, r.raw);
        await afterSuccess(d.db, adapter, obj, at);
        res.fetched++;
      } catch (err) {
        res.errors++;
        const c = adapter.classify(err);
        const msg = String((err as Error)?.message ?? err).slice(0, 300);
        res.error = msg;
        if (c.kind === 'auth') { await d.db.query(`UPDATE meas_account SET status = 'needs_auth', updated_at = $2 WHERE id = $1`, [acc.id, now]); res.stop = 'auth error'; break; }
        if (c.kind === 'rate') { await block(c.retryAfterS); res.stop = 'rate error, blocked 1 hour'; res.status = 'blocked'; break; }
        if (c.kind === 'permanent') await d.db.query(`UPDATE meas_object SET status = 'gone', last_error = $2, updated_at = $3 WHERE id = $1`, [obj.id, msg, now]);
        else await d.db.query(`UPDATE meas_object SET fail_count = fail_count + 1, last_error = $2, status = CASE WHEN fail_count + 1 >= $4 THEN 'stalled' ELSE status END, updated_at = $3 WHERE id = $1`, [obj.id, msg, now, MAX_FAILS]);
      }
    }
    res.remaining = ev.listOnly ? 0 : (await todo()).rows.length;
  } catch (err) {
    const c = adapter.classify(err);
    res.errors++;
    res.error = String((err as Error)?.message ?? err).slice(0, 300);
    res.stop = c.kind === 'rate' ? 'rate error, blocked 1 hour' : c.kind === 'auth' ? 'auth error' : 'list error';
    if (c.kind === 'rate') { await block(c.retryAfterS); res.status = 'blocked'; }
    if (c.kind === 'auth') await d.db.query(`UPDATE meas_account SET status = 'needs_auth', updated_at = $2 WHERE id = $1`, [acc.id, now]);
  }

  res.calls = g.calls;
  res.usage = { app_call_pct: g.appCallPct, buc_call_pct: g.bucCallPct, stop_pct: g.usagePct };
  if (res.status !== 'blocked') res.status = ev.listOnly ? 'listed' : res.stop || res.remaining ? 'partial' : 'done';
  if (res.fetched) {
    try { res.daily = await buildDaily(d.db, new Date()); } catch (err) { res.daily = { error: String((err as Error)?.message ?? err).slice(0, 200) }; }
  }
  await d.db.query(
    `UPDATE meas_run SET finished_at = $2, calls = $3, objects = $4, errors = $5, note = $6 WHERE id = $1`,
    [runId, new Date(), g.calls, res.fetched, res.errors, `${platform} ${month}: ${res.status}, found ${res.found}, new ${res.created}, fetched ${res.fetched}, left ${res.remaining}, usage app ${g.appCallPct}% buc ${g.bucCallPct}%${res.stop ? `, stop: ${res.stop}` : ''}${res.error ? `, error: ${res.error}` : ''}`.slice(0, 500)]);
  return res;
}
