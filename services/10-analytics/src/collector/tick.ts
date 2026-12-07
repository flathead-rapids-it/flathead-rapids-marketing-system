// The 30-minute tick (design section 7): fetch every object that is due, for each enabled platform account.
// Nothing here calls Meta unless meas_platform.enabled is true and an object is due.
import { ADAPTERS } from '../adapters/index.js';
import { createGraph, type FetchFn, type Graph } from '../adapters/graph.js';
import type { MeasObject, PlatformAdapter, RateLimitPolicy } from '../adapters/types.js';
import type { Db } from './db.js';
import { writeFetch } from './observations.js';

export type RawPut = (key: string, body: string) => Promise<void>;

export interface TickDeps {
  db: Db;
  fetch: FetchFn;
  token: string | undefined;
  version: string;
  putRaw?: RawPut;
  now?: () => Date;
  /** Stop starting objects after this many ms (the Lambda timeout minus a margin). */
  budgetMs?: number;
}

export interface TickSummary { runId: string; accounts: number; calls: number; objects: number; errors: number; note: string }

/** Why a run must stop asking Meta: our own call ceiling, or the usage header at the limit we set. */
export function stopReason(p: RateLimitPolicy, g: Pick<Graph, 'calls' | 'usagePct'>): 'ceiling' | 'usage' | null {
  if (g.calls >= p.maxCallsPerRun) return 'ceiling';
  if (g.usagePct >= p.stopAtUsagePct) return 'usage';
  return null;
}

const MAX_FAILS = 5;
const CLAIM_MS = 10 * 60_000;
const BACKOFF_BASE_MS = 15 * 60_000;

export async function runTick(d: TickDeps): Promise<TickSummary> {
  const now = d.now ?? (() => new Date());
  const started = now();
  const budgetMs = d.budgetMs ?? 240_000;
  const run = await d.db.query(`INSERT INTO meas_run (kind, started_at) VALUES ('tick', $1) RETURNING id`, [started]);
  const runId: string = run.rows[0].id;
  const sum: TickSummary = { runId, accounts: 0, calls: 0, objects: 0, errors: 0, note: '' };

  const accounts = await d.db.query(
    `SELECT a.id, a.platform, s.blocked_until
     FROM meas_account a
     JOIN meas_platform p ON p.platform = a.platform
     LEFT JOIN meas_adapter_state s ON s.account_id = a.id
     WHERE p.enabled = TRUE AND a.status = 'active'`
  );
  if (!accounts.rows.length) sum.note = 'no enabled platform';

  for (const acc of accounts.rows) {
    const adapter = ADAPTERS[acc.platform];
    if (!adapter) continue;
    if (acc.blocked_until && new Date(acc.blocked_until) > now()) { sum.note += `${acc.platform} blocked; `; continue; }
    if (!d.token) { sum.note += 'no Meta token; '; continue; }
    sum.accounts++;
    const g = createGraph({ fetch: d.fetch, systemToken: d.token, version: d.version });
    const r = await tickAccount(d, adapter, acc.id, g, now, started, budgetMs, runId);
    sum.objects += r.objects;
    sum.errors += r.errors;
    sum.calls += g.calls;
    if (r.stop) sum.note += `${acc.platform} stopped: ${r.stop}; `;
    // Real usage from Meta's headers, so the limits can be tuned (the stop rule is unchanged).
    if (g.calls) sum.note += `${acc.platform} ${g.calls} calls, usage app ${g.appCallPct}% buc ${g.bucCallPct}%; `;
  }

  await d.db.query('UPDATE meas_run SET finished_at=$2, calls=$3, objects=$4, errors=$5, note=$6 WHERE id=$1', [runId, now(), sum.calls, sum.objects, sum.errors, sum.note.slice(0, 500) || null]);
  return sum;
}

async function tickAccount(d: TickDeps, adapter: PlatformAdapter, accountId: string, g: Graph, now: () => Date, started: Date, budgetMs: number, runId: string) {
  const out = { objects: 0, errors: 0, stop: '' };
  let blockedUntil: Date | null = null;
  let lastError: string | null = null;
  let okAny = false;

  const due = await d.db.query(
    `SELECT id, platform_object_id, object_type, published_at, fetch_stage, fail_count, next_fetch_at
     FROM meas_object WHERE account_id = $1 AND status = 'active' AND next_fetch_at <= $2
     ORDER BY next_fetch_at LIMIT $3`,
    [accountId, now(), adapter.rateLimit.maxCallsPerRun]
  );

  for (const row of due.rows) {
    const why = stopReason(adapter.rateLimit, g);
    if (why) { out.stop = why; break; }
    if (now().getTime() - started.getTime() > budgetMs) { out.stop = 'time'; break; }

    // Claim: push next_fetch_at ahead. An overlapping tick sees it no longer due. A crash retries in 10 minutes.
    const claim = await d.db.query(
      `UPDATE meas_object SET next_fetch_at = $2, updated_at = $3 WHERE id = $1 AND status = 'active' AND next_fetch_at <= $3 RETURNING id`,
      [row.id, new Date(now().getTime() + CLAIM_MS), now()]
    );
    if (!claim.rows.length) continue;

    const obj: MeasObject = { id: row.id, platformObjectId: row.platform_object_id, objectType: row.object_type, publishedAt: row.published_at ? new Date(row.published_at) : null, fetchStage: row.fetch_stage };
    try {
      // Fetch first, write after: no database work is held open across the Graph calls.
      const res = await adapter.fetchObject(obj, g);
      const at = now();
      await writeFetch(d.db, { objectId: obj.id, platform: adapter.platform, objectType: obj.objectType, publishedAt: obj.publishedAt }, res, obj.fetchStage, at, runId);
      await putRaw(d, adapter.platform, obj.id, at, res.raw);
      await afterSuccess(d.db, adapter, obj, at);
      out.objects++;
      okAny = true;
    } catch (err) {
      out.errors++;
      const c = adapter.classify(err);
      lastError = String((err as Error)?.message ?? err).slice(0, 300);
      const t = now();
      if (c.kind === 'auth') {
        await d.db.query(`UPDATE meas_account SET status = 'needs_auth', updated_at = $2 WHERE id = $1`, [accountId, t]);
        await restore(d.db, row.id, row.next_fetch_at);
        out.stop = 'auth';
        break;
      }
      if (c.kind === 'rate') {
        blockedUntil = new Date(t.getTime() + (c.retryAfterS ?? 3600) * 1000);
        await restore(d.db, row.id, row.next_fetch_at);
        out.stop = 'rate';
        break;
      }
      if (c.kind === 'permanent') {
        await d.db.query(`UPDATE meas_object SET status = 'gone', last_error = $2, next_fetch_at = NULL, updated_at = $3 WHERE id = $1`, [row.id, lastError, t]);
      } else {
        const fails = row.fail_count + 1;
        await d.db.query(
          `UPDATE meas_object SET fail_count = $2, last_error = $3, status = $4, next_fetch_at = $5, updated_at = $6 WHERE id = $1`,
          [row.id, fails, lastError, fails >= MAX_FAILS ? 'stalled' : 'active', fails >= MAX_FAILS ? null : new Date(t.getTime() + BACKOFF_BASE_MS * 2 ** fails), t]
        );
      }
    }
  }

  const t = now();
  await d.db.query(
    `INSERT INTO meas_adapter_state (account_id, window_start, calls_in_window, usage_json, blocked_until, last_ok_at, last_error, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$2)
     ON CONFLICT (account_id) DO UPDATE SET
       window_start = CASE WHEN meas_adapter_state.window_start IS NULL OR meas_adapter_state.window_start < $2 - INTERVAL '24 hours' THEN $2 ELSE meas_adapter_state.window_start END,
       calls_in_window = CASE WHEN meas_adapter_state.window_start IS NULL OR meas_adapter_state.window_start < $2 - INTERVAL '24 hours' THEN $3 ELSE meas_adapter_state.calls_in_window + $3 END,
       usage_json = $4, blocked_until = $5, last_ok_at = COALESCE($6, meas_adapter_state.last_ok_at), last_error = $7, updated_at = $2`,
    [accountId, t, g.calls, JSON.stringify({ usage_pct: g.usagePct, app_call_pct: g.appCallPct, buc_call_pct: g.bucCallPct }), blockedUntil, okAny ? t : null, lastError]
  );
  return out;
}

const restore = (db: Db, id: string, was: unknown) => db.query('UPDATE meas_object SET next_fetch_at = $2 WHERE id = $1', [id, was]);

export async function afterSuccess(db: Db, adapter: PlatformAdapter, obj: MeasObject, at: Date): Promise<void> {
  const ageHours = obj.publishedAt ? (at.getTime() - obj.publishedAt.getTime()) / 3_600_000 : 0;
  const next = adapter.schedule({ objectType: obj.objectType, ageHours, stage: obj.fetchStage });
  const settled = ageHours >= adapter.settlingHours ? at : null;
  await db.query(
    `UPDATE meas_object SET fetch_stage = $2, next_fetch_at = $3, status = $4, ended_at = $5, fail_count = 0, last_error = NULL,
       last_fetched_at = $6, settled_at = COALESCE(settled_at, $7), updated_at = $6 WHERE id = $1`,
    [obj.id, next ? next.nextStage : obj.fetchStage, next ? new Date(at.getTime() + next.delayHours * 3_600_000) : null, next ? 'active' : 'ended', next ? null : at, at, settled]
  );
}

export async function putRaw(d: TickDeps, platform: string, objectId: string, at: Date, raw: unknown): Promise<void> {
  if (!d.putRaw) return;
  const [y, m, day] = at.toISOString().slice(0, 10).split('-');
  try {
    await d.putRaw(`measure-raw/${platform}/${y}/${m}/${day}/${objectId}/${at.toISOString()}.json`, JSON.stringify(raw));
  } catch (err) {
    // The parsed rows are the record. A failed copy is logged, not retried.
    console.error(JSON.stringify({ msg: 'raw copy failed', platform, error: (err as Error).name }));
  }
}
