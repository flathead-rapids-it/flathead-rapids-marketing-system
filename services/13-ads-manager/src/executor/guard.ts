// The guard every platform call goes through (AdsAdapter ctx.guard). It runs BEFORE every request, not once per job:
// flags, lane, ops budget, then the audit 'started' row. If any step fails the adapter makes no request.
// The matching 'finished' rows are written by session.close() when the adapter method returns.
import { AdsError, type AdPlatform, type BaseContext, type CallGuard, type GuardedContext } from '@frys/ads-core';
import { auditFinished, auditStarted, flagIsOn, getFlag, type Actor } from '../core/repo.js';
import { hasRealSandbox } from '../core/sandbox.js';
import { laneRefProblem } from '../credentials/lane.js';
import type { AccountRow } from '../core/killswitch-logic.js';
import { DEFAULT_DAILY_OPS, type ExecutorDeps } from './deps.js';

/** A 'finished' audit row could not be written. The plan goes to failed_audit and a notice goes out. */
export class AuditFailedError extends Error {
  constructor(message: string) { super(message); this.name = 'AuditFailedError'; }
}

const disabled = (m: string) => new AdsError('disabled', m, { code: 'disabled' });

export const startOfUtcDay = (d: Date): string => `${d.toISOString().slice(0, 10)}T00:00:00.000Z`;

/** Calls made today at this platform: executor calls plus truth-check reads. The kill path is counted but never refused. */
export async function opsToday(deps: ExecutorDeps, platform: AdPlatform): Promise<number> {
  const { rows } = await deps.db.query(
    "SELECT COUNT(*)::text AS n FROM ad_audit WHERE platform = $1 AND phase = 'started' AND (action LIKE 'call:%' OR action = 'truth_check') AND at >= $2",
    [platform, startOfUtcDay(deps.now())],
  );
  return Number(rows[0].n);
}

export async function opsLimit(deps: ExecutorDeps, platform: AdPlatform): Promise<number> {
  const v = Number((await getFlag(deps.db, `ops_daily:${platform}`)) ?? '');
  return Number.isFinite(v) && v > 0 ? v : (deps.opsDaily?.[platform] ?? DEFAULT_DAILY_OPS);
}

export interface Session {
  ctx<T extends object = object>(extra?: T): GuardedContext & T;
  /** Write a 'finished' row for every call this session started. Throws AuditFailedError if one cannot be written. */
  close(error?: unknown): Promise<void>;
  readonly calls: number;
}

export function openSession(deps: ExecutorDeps, account: AccountRow, who: Actor, credentials: Record<string, string>): Session {
  const open: Array<{ callId: string; action: string; platform: string; planId?: string }> = [];
  let calls = 0;

  const guard: CallGuard = async ({ op, platform, plan_id }) => {
    if (deps.env.ADS_ENABLED !== 'true') throw disabled('ADS_ENABLED is off for this function');
    // Review M4: a sandbox account must use the sandbox secret and a production account must not. Names only, no secret is read.
    const laneProblem = deps.secretNames ? laneRefProblem(account, deps.secretNames) : null;
    if (laneProblem) throw disabled(`credential lane mismatch: ${laneProblem}`);
    if (!(await flagIsOn(deps.db, 'ads_enabled'))) throw disabled('ads_enabled flag is off');
    if (!(await flagIsOn(deps.db, `enabled:${platform}`))) throw disabled(`enabled:${platform} flag is off`);
    if (op === 'activate') {
      if (deps.env.ADS_LIVE_ALLOWED !== 'true') throw disabled('ADS_LIVE_ALLOWED is off for this function');
      if (!(await flagIsOn(deps.db, 'live_allowed'))) throw disabled('live_allowed flag is off');
      // Review B4: a sandbox account on a platform with no real sandbox would spend real money.
      if (account.env === 'sandbox' && !hasRealSandbox(deps.adapters.get(platform))) throw disabled(`${platform} has no real sandbox: a sandbox account cannot be activated`);
    }
    // Lane: a test run uses sandbox accounts only, and a sandbox account needs a test run (review 4.8).
    const testRun = await flagIsOn(deps.db, 'test_run');
    if (account.env === 'sandbox' && !testRun) throw disabled('sandbox account used while test_run is off');
    if (account.env === 'production' && testRun) throw disabled('production account used while test_run is on');
    if ((await opsToday(deps, platform)) >= (await opsLimit(deps, platform))) throw new AdsError('rate', `daily call budget used up at ${platform}`, { code: 'ops_budget', retryAfterS: 3600 });
    let callId: string;
    try { callId = await auditStarted(deps.db, { ...who, action: `call:${op}`, platform, plan_id, detail: { account: account.platform_account_id } }); } catch {
      throw disabled('audit log not writable, no platform call made');
    }
    open.push({ callId, action: `call:${op}`, platform, planId: plan_id });
    calls++;
  };

  return {
    get calls() { return calls; },
    ctx: (extra) => ({
      fetch: deps.fetch, now: deps.now, credentials, guard,
      account: { platform_account_id: account.platform_account_id, env: account.env },
      ...extra,
    }) as never,
    async close(error) {
      const result = error ? (error instanceof AdsError && error.kind === 'unknown' ? 'unknown' : 'error') : 'ok';
      let failed = false;
      const rows = open.splice(0);
      // An error stopped the method at its last started call: earlier calls of the session finished fine.
      for (const [i, o] of rows.entries()) {
        try { await auditFinished(deps.db, o.callId, { ...who, action: o.action, platform: o.platform, plan_id: o.planId }, i === rows.length - 1 ? result : 'ok'); } catch { failed = true; }
      }
      if (failed) throw new AuditFailedError('audit finished row could not be written');
    },
  };
}

export type { BaseContext };
