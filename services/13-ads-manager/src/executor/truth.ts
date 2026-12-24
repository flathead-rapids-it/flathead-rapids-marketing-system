// Platform truth check (runs hourly, read-only on the platform). The database says which plans are live; the platform
// can disagree: someone set a campaign ACTIVE in the platform's own screen, or a pause failed. This lists what is ACTIVE
// in each account and compares it with ad_platform_refs.
//   ACTIVE, ours, plan is live and ads are on        -> fine
//   ACTIVE, ours, plan is NOT live (or ads are off)  -> paused now (kill path) and an alert note is written
//   ACTIVE, tagged with a plan id that we have no row for (an orphan) -> paused, alert
//   ACTIVE, not ours (made by hand)                  -> alert only, unless flag truth_pause_foreign is 'true' (ads on or off)
//   plan live in the database, nothing ACTIVE at the platform -> alert (drift)
// The listing is a read: it uses the read credential where there is one, and counts against the daily call budget
// (TRUTH_DAILY_CALLS per account, and the platform's whole daily budget). Pauses are the kill path: never throttled.
import { classifyUnknown, parseAdName, type ActiveObject, type ClassifiedError, type PlatformRef } from '@frys/ads-core';
import { auditFinished, auditStarted, flagIsOn, type Actor } from '../core/repo.js';
import { killContext, listAccounts, type AccountRow } from '../core/killswitch-logic.js';
import { TRUTH_DAILY_CALLS, type ExecutorDeps } from './deps.js';
import { opsLimit, opsToday, startOfUtcDay } from './guard.js';
import { note } from './plans.js';

export type TruthFinding =
  | { kind: 'paused_unexpected_active'; platform_id: string; name: string; plan_id: string | null }
  | { kind: 'paused_orphan'; platform_id: string; name: string }
  | { kind: 'foreign_active'; platform_id: string; name: string; paused: boolean }
  | { kind: 'live_not_active_at_platform'; plan_id: string }
  | { kind: 'pause_failed'; platform_id: string; error: ClassifiedError };

export interface TruthAccountReport {
  platform: string;
  account: string;
  status: 'checked' | 'skipped_budget' | 'skipped_audit' | 'error';
  active_seen: number;
  findings: TruthFinding[];
  error?: ClassifiedError;
}

const toRef = (o: ActiveObject): PlatformRef => ({ platform: o.platform, account_id: o.account_id, ref_type: o.ref_type, platform_id: o.platform_id, name: o.name, status: 'active', unit_key: parseAdName(o.name)?.unit_key ?? 'x' });

async function truthCallsToday(deps: ExecutorDeps, account: AccountRow): Promise<number> {
  const { rows } = await deps.db.query(
    "SELECT COUNT(*)::text AS n FROM ad_audit WHERE platform = $1 AND action = 'truth_check' AND phase = 'started' AND at >= $2 AND detail->>'account' = $3",
    [account.platform, startOfUtcDay(deps.now()), account.platform_account_id],
  );
  return Number(rows[0].n);
}

export async function checkAccountTruth(deps: ExecutorDeps, account: AccountRow, who: Actor): Promise<TruthAccountReport> {
  const rep: TruthAccountReport = { platform: account.platform, account: account.platform_account_id, status: 'checked', active_seen: 0, findings: [] };
  const adapter = deps.adapters.get(account.platform);
  if (!adapter) return { ...rep, status: 'error', error: { kind: 'permanent', message: 'no adapter' } };
  if ((await truthCallsToday(deps, account)) >= TRUTH_DAILY_CALLS || (await opsToday(deps, account.platform)) >= (await opsLimit(deps, account.platform))) return { ...rep, status: 'skipped_budget' };

  const call = { ...who, action: 'truth_check', platform: account.platform, detail: { account: account.platform_account_id } };
  let callId: string;
  try { callId = await auditStarted(deps.db, call); } catch { return { ...rep, status: 'skipped_audit' }; }
  let active: ActiveObject[];
  try {
    active = await adapter.listActive(await killContext(deps, account, 'read'));
  } catch (e) {
    await auditFinished(deps.db, callId, call, 'error').catch(() => undefined);
    return { ...rep, status: 'error', error: classifyUnknown(e) };
  }
  await auditFinished(deps.db, callId, call, 'ok').catch(() => undefined);
  rep.active_seen = active.length;

  const adsOn = await flagIsOn(deps.db, 'ads_enabled');
  const pauseForeign = await flagIsOn(deps.db, 'truth_pause_foreign');
  const { rows: refs } = await deps.db.query(
    'SELECT r.platform_id, r.plan_id, p.status FROM ad_platform_refs r JOIN ad_plans p ON p.id = r.plan_id WHERE r.platform = $1 AND p.account_id = $2',
    [account.platform, account.id],
  );
  const byId = new Map<string, { plan_id: string; status: string }>(refs.map((r: any) => [r.platform_id, { plan_id: r.plan_id, status: r.status }]));

  const toPause: Array<{ obj: ActiveObject; finding: TruthFinding }> = [];
  for (const o of active) {
    const known = byId.get(o.platform_id);
    if (known) {
      // live_requested counts as live: go-live is activating these objects right now (review M4)
      if ((known.status === 'live' || known.status === 'live_requested') && adsOn) continue;
      toPause.push({ obj: o, finding: { kind: 'paused_unexpected_active', platform_id: o.platform_id, name: o.name, plan_id: known.plan_id } });
    } else if (o.plan_short_id !== null) {
      toPause.push({ obj: o, finding: { kind: 'paused_orphan', platform_id: o.platform_id, name: o.name } });
    } else if (pauseForeign) {  // only the explicit flag pauses hand-made campaigns; with ads off it is an alert (review B5)
      toPause.push({ obj: o, finding: { kind: 'foreign_active', platform_id: o.platform_id, name: o.name, paused: true } });
    } else {
      rep.findings.push({ kind: 'foreign_active', platform_id: o.platform_id, name: o.name, paused: false });
    }
  }
  if (toPause.length) {
    const pauseCall = { ...who, action: 'truth_pause', platform: account.platform, detail: { account: account.platform_account_id, objects: toPause.length } };
    let pid: string | undefined;
    try { pid = await auditStarted(deps.db, pauseCall); } catch { /* the pause outranks the audit row */ }
    try {
      const res = await adapter.pause(toPause.map((x) => toRef(x.obj)), await killContext(deps, account, 'write'));
      const failedIds = new Set(res.failed.map((f) => f.platform_id));
      for (const x of toPause) {
        if (failedIds.has(x.obj.platform_id)) rep.findings.push({ kind: 'pause_failed', platform_id: x.obj.platform_id, error: res.failed.find((f) => f.platform_id === x.obj.platform_id)!.error });
        else {
          rep.findings.push(x.finding);
          await deps.db.query("UPDATE ad_platform_refs SET state = 'paused', updated_at = NOW() WHERE platform = $1 AND platform_id = $2", [account.platform, x.obj.platform_id]);
        }
      }
      if (pid) await auditFinished(deps.db, pid, pauseCall, 'ok').catch(() => undefined);
    } catch (e) {
      for (const x of toPause) rep.findings.push({ kind: 'pause_failed', platform_id: x.obj.platform_id, error: classifyUnknown(e) });
      if (pid) await auditFinished(deps.db, pid, pauseCall, 'error').catch(() => undefined);
    }
  }

  // Drift the other way: the database says live, the platform shows nothing ACTIVE from that plan.
  const activeIds = new Set(active.map((o) => o.platform_id));
  const livePlans = new Map<string, boolean>();
  for (const r of refs) if (r.status === 'live') livePlans.set(r.plan_id, (livePlans.get(r.plan_id) ?? false) || activeIds.has(r.platform_id));
  for (const [planId, seen] of livePlans) if (!seen) rep.findings.push({ kind: 'live_not_active_at_platform', plan_id: planId });

  if (rep.findings.length) await note(deps.db, who, 'truth_alert', undefined, { account: account.platform_account_id, findings: rep.findings }, account.platform).catch(() => undefined);
  return rep;
}

/** Hourly. Accounts in needs_auth or disabled are not listed (no credential to trust). */
export async function platformTruthCheck(deps: ExecutorDeps, who: Actor): Promise<TruthAccountReport[]> {
  const out: TruthAccountReport[] = [];
  for (const account of await listAccounts(deps.db, { activeOnly: true })) out.push(await checkAccountTruth(deps, account, who));
  return out;
}
