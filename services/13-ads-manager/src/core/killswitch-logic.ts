// Kill switch logic (slice D1). The kill Lambda (slice K1) only calls these functions; it owns the handler and Terraform.
//
// Rules this file keeps:
//  - The kill path uses KillContext: no guard, no flag check, no rate throttle. A pause works whatever the flags say.
//  - An audit row that cannot be written never stops a pause. The failure is returned in the report instead.
//  - One adapter failing never stops the others.
//  - ads_enabled is switched off FIRST, so the executor stops making calls while the pauses go out.

import { classifyUnknown, type AdsAdapter, type AdPlatform, type ClassifiedError, type FetchFn, type KillContext, type PauseResult, type PlatformRef } from '@frys/ads-core';
import { auditFinished, auditStarted, setFlag, type Actor, type Q, type QTx } from './repo.js';

export interface AccountRow {
  id: string;
  platform: AdPlatform;
  platform_account_id: string;
  env: 'sandbox' | 'production';
  credential_ref: string | null;
  status: string;
  daily_cap_cents: number | null;
  monthly_cap_cents: number | null;
}

export interface KillDeps {
  db: QTx;
  adapters: { get(platform: string): AdsAdapter | undefined };
  /** purpose 'read' may return a read-only credential (platform truth check). 'write' is the pause credential. */
  credentials(account: AccountRow, purpose: 'read' | 'write'): Promise<Record<string, string>>;
  fetch: FetchFn;
  now: () => Date;
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export function toAccount(r: any): AccountRow {
  return {
    id: r.id, platform: r.platform, platform_account_id: r.platform_account_id, env: r.env, credential_ref: r.credential_ref ?? null,
    status: r.status, daily_cap_cents: num(r.daily_cap_cents), monthly_cap_cents: num(r.monthly_cap_cents),
  };
}

export async function listAccounts(q: Q, opts: { activeOnly?: boolean } = {}): Promise<AccountRow[]> {
  const { rows } = await q.query(`SELECT * FROM ad_accounts ${opts.activeOnly ? "WHERE status = 'active'" : "WHERE status <> 'disabled'"} ORDER BY platform, platform_account_id`);
  return rows.map(toAccount);
}

export async function killContext(deps: KillDeps, account: AccountRow, purpose: 'read' | 'write'): Promise<KillContext> {
  return { fetch: deps.fetch, now: deps.now, credentials: await deps.credentials(account, purpose), account: { platform_account_id: account.platform_account_id, env: account.env } };
}

export function refRows(rows: any[], account: AccountRow): PlatformRef[] {
  return rows.map((r) => ({ platform: account.platform, account_id: account.platform_account_id, ref_type: r.ref_type, platform_id: r.platform_id, name: r.name ?? '', status: 'active' as const, unit_key: r.unit_key ?? 'x' }));
}

export interface PauseReport {
  platform: AdPlatform;
  account: string;
  ok: boolean;
  paused: number;
  already_paused: number;
  failed: Array<{ platform_id: string; error: ClassifiedError }>;
  foreign_paused: number;
  error?: ClassifiedError;
  /** The audit rows could not be written. The pause still went out. */
  audit_failed?: boolean;
}

/** Pause what a pause result says is paused, in our own refs table. */
async function markPaused(q: Q, platform: string, ids: string[]): Promise<void> {
  for (const id of ids) await q.query("UPDATE ad_platform_refs SET state = 'paused', updated_at = NOW() WHERE platform = $1 AND platform_id = $2", [platform, id]);
}

/** Run one adapter pause call under audit rows that may fail without stopping it. */
async function audited<T>(db: Q, who: Actor, action: string, platform: string, planId: string | undefined, detail: unknown, run: () => Promise<T>): Promise<{ value?: T; error?: unknown; audit_failed: boolean }> {
  let callId: string | undefined;
  let audit_failed = false;
  try { callId = await auditStarted(db, { ...who, action, platform, plan_id: planId, detail }); } catch { audit_failed = true; }
  let value: T | undefined;
  let error: unknown;
  try { value = await run(); } catch (e) { error = e; }
  if (callId) { try { await auditFinished(db, callId, { ...who, action, platform, plan_id: planId, detail }, error ? 'error' : 'ok'); } catch { audit_failed = true; } }
  return { value, error, audit_failed };
}

/** Pause the given refs of one plan at its account. Never checks a flag. */
export async function pausePlanRefs(deps: KillDeps, account: AccountRow, planId: string, who: Actor): Promise<PauseReport> {
  const base: PauseReport = { platform: account.platform, account: account.platform_account_id, ok: false, paused: 0, already_paused: 0, failed: [], foreign_paused: 0 };
  const adapter = deps.adapters.get(account.platform);
  if (!adapter) return { ...base, error: { kind: 'permanent', message: `no adapter for ${account.platform}` } };
  const { rows } = await deps.db.query("SELECT * FROM ad_platform_refs WHERE plan_id = $1 AND state <> 'deleted'", [planId]);
  const refs = refRows(rows, account);
  if (refs.length === 0) return { ...base, ok: true };
  let res: PauseResult | undefined;
  const out = await audited(deps.db, who, 'pause', account.platform, planId, { refs: refs.length }, async () => {
    res = await adapter.pause(refs, await killContext(deps, account, 'write'));
    return res;
  });
  if (out.error || !res) return { ...base, error: classifyUnknown(out.error), audit_failed: out.audit_failed };
  await markPaused(deps.db, account.platform, [...res.paused.map((p) => p.platform_id), ...refs.filter((r) => !res!.failed.some((f) => f.platform_id === r.platform_id)).map((r) => r.platform_id)]);
  return { ...base, ok: res.failed.length === 0, paused: res.paused.length, already_paused: res.already_paused, failed: res.failed, audit_failed: out.audit_failed };
}

export interface KillReport {
  flag_off: boolean;
  flag_error?: string;
  accounts: PauseReport[];
  plans_killed: number;
  /** true when every account paused cleanly. */
  all_ok: boolean;
}

/**
 * "Pause all ads now". Order: flag off, then pauseAll on every account, then mark plans killed.
 * Accounts in needs_auth are still tried: a pause may work where a create would not, and a failure is reported.
 */
export async function killAll(deps: KillDeps, who: Actor): Promise<KillReport> {
  const report: KillReport = { flag_off: false, accounts: [], plans_killed: 0, all_ok: false };
  try { await setFlag(deps.db, 'ads_enabled', 'false', who); report.flag_off = true; } catch (e) { report.flag_error = classifyUnknown(e).message; }
  let accounts: AccountRow[] = [];
  try { accounts = await listAccounts(deps.db); } catch (e) { report.flag_error = `${report.flag_error ?? ''} accounts: ${classifyUnknown(e).message}`.trim(); }
  for (const account of accounts) {
    const base: PauseReport = { platform: account.platform, account: account.platform_account_id, ok: false, paused: 0, already_paused: 0, failed: [], foreign_paused: 0 };
    const adapter = deps.adapters.get(account.platform);
    if (!adapter) { report.accounts.push({ ...base, error: { kind: 'permanent', message: 'no adapter' } }); continue; }
    let res: PauseResult | undefined;
    const out = await audited(deps.db, who, 'kill_pause_all', account.platform, undefined, { account: account.platform_account_id }, async () => {
      res = await adapter.pauseAll(await killContext(deps, account, 'write'));
      return res;
    });
    if (out.error || !res) { report.accounts.push({ ...base, error: classifyUnknown(out.error), audit_failed: out.audit_failed }); continue; }
    try { await markPaused(deps.db, account.platform, res.paused.map((p) => p.platform_id)); } catch { /* the platform is paused; the refs row catches up on the next truth check */ }
    report.accounts.push({ ...base, ok: res.failed.length === 0, paused: res.paused.length, already_paused: res.already_paused, failed: res.failed, foreign_paused: res.foreign_paused.length, audit_failed: out.audit_failed });
  }
  try {
    const r = await deps.db.query("UPDATE ad_plans SET status = 'killed', updated_at = NOW() WHERE status IN ('live', 'live_requested') RETURNING id");
    report.plans_killed = r.rows.length;
  } catch { /* reported through all_ok below only if pauses failed; the plan rows are fixed by the recheck */ }
  report.all_ok = report.flag_off && report.accounts.every((a) => a.ok);
  return report;
}

/** Plans that DB says may run while ads_enabled is off: the 15-minute defence against a partly failed kill. */
export async function plansLiveWhileDisabled(q: Q): Promise<Array<{ id: string; account_id: string }>> {
  const f = await q.query("SELECT value FROM ad_flags WHERE key = 'ads_enabled'");
  if (f.rows[0]?.value === 'true') return [];
  const { rows } = await q.query("SELECT id, account_id FROM ad_plans WHERE status IN ('live', 'live_requested')");
  return rows;
}

/** Pause every plan the DB lists as live while ads are off. Returns the reports. */
export async function recheckDisabled(deps: KillDeps, who: Actor): Promise<PauseReport[]> {
  const out: PauseReport[] = [];
  for (const p of await plansLiveWhileDisabled(deps.db)) {
    const a = await deps.db.query('SELECT * FROM ad_accounts WHERE id = $1', [p.account_id]);
    if (!a.rows[0]) continue;
    const rep = await pausePlanRefs(deps, toAccount(a.rows[0]), p.id, who);
    out.push(rep);
    if (rep.ok) await deps.db.query("UPDATE ad_plans SET status = 'killed', updated_at = NOW() WHERE id = $1 AND status IN ('live', 'live_requested')", [p.id]);
  }
  return out;
}
