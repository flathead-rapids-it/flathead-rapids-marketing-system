// Kill switch logic (slice D1, shared with K1 by F2). The kill Lambda (slice K1) only calls these functions; it owns the handler and Terraform.
//
// Rules this file keeps:
//  - The kill path uses KillContext: no guard, no flag check, no rate throttle. A pause works whatever the flags say.
//  - An audit row that cannot be written never stops a pause. The failure is returned in the report instead.
//  - One adapter failing never stops the others.
//  - ads_enabled is switched off FIRST, so the executor stops making calls while the pauses go out.
//  - ONE per-account routine (killAccount) serves both the kill Lambda and the executor's killAll (review H4).

import { classifyUnknown, scrub, type AdsAdapter, type AdPlatform, type ClassifiedError, type FetchFn, type KillContext, type PauseResult, type PlatformRef } from '@frys/ads-core';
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
  /** Refs the adapter neither paused, nor saw paused, nor failed (it skipped them). Not confirmed, so ok is false (review M5). */
  unconfirmed?: number;
  error?: ClassifiedError;
  /** The audit rows could not be written. The pause still went out. */
  audit_failed?: boolean;
}

/** Mark refs paused in our own table. Callers pass only ids the platform confirmed (review M5). */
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
  const all = refRows(rows, account);
  // Only ref types the adapter pauses are sent and counted. Creative refs are library objects: no pause, no status (review H1).
  const pausable = new Set<string>((adapter.pausableTypes ?? ['campaign', 'group', 'ad']).filter((t) => t !== 'creative'));
  const refs = all.filter((r) => pausable.has(r.ref_type));
  // A group the adapter cannot pause itself is covered when a campaign ref of the same plan is paused (Google).
  const covered = pausable.has('campaign') ? all.filter((r) => r.ref_type === 'group' && !pausable.has('group')) : [];
  const orphanGroups = !pausable.has('group') && pausable.has('campaign') && refs.length === 0 ? covered : [];
  if (orphanGroups.length > 0) return { ...base, unconfirmed: new Set(orphanGroups.map((r) => r.platform_id)).size };
  if (refs.length === 0) return { ...base, ok: true };
  let res: PauseResult | undefined;
  const out = await audited(deps.db, who, 'pause', account.platform, planId, { refs: refs.length }, async () => {
    res = await adapter.pause(refs, await killContext(deps, account, 'write'));
    return res;
  });
  if (out.error || !res) return { ...base, error: classifyUnknown(out.error), audit_failed: out.audit_failed };
  // Confirmed = named in res.paused, or counted in res.already_paused. Anything else was skipped or failed (review M5).
  const unique = new Set(refs.map((r) => r.platform_id)).size;
  const unconfirmed = Math.max(0, unique - res.paused.length - res.already_paused - res.failed.length);
  // already_paused carries no ids: when every ref is accounted for and none failed, all of them are paused.
  const allPaused = res.failed.length === 0 && unconfirmed === 0;
  await markPaused(deps.db, account.platform, allPaused ? [...refs, ...covered].map((r) => r.platform_id) : res.paused.map((p) => p.platform_id)).catch(() => undefined);
  return { ...base, ok: allPaused, paused: res.paused.length, already_paused: res.already_paused, failed: res.failed, unconfirmed, audit_failed: out.audit_failed };
}

export interface KillReport {
  flag_off: boolean;
  flag_error?: string;
  accounts: PauseReport[];
  plans_killed: number;
  /** true when every account paused cleanly. */
  all_ok: boolean;
}

// ---- the one per-account kill routine (review H4) ------------------------------------------------------------------------------

export type AccountOutcome = 'paused' | 'partial' | 'failed' | 'needs_auth' | 'no_adapter';

export interface AccountResult {
  account_id: string;
  platform: string;
  env: string;
  outcome: AccountOutcome;
  paused: number;
  already_paused: number;
  foreign_paused: number;
  failed: Array<{ platform_id: string; kind: string; message: string }>;
  /** pauseAll threw, so the known campaigns were paused one by one instead. */
  used_fallback: boolean;
  error?: { kind: string; message: string };
  audit_ok: boolean;
}

export interface KillSweepDeps {
  db: QTx;
  adapterFor(platform: string): AdsAdapter | undefined;
  /** Reads one account's credentials. A throw counts as a failed account, never as a reason to skip the others. */
  credentialsFor(account: any): Promise<Record<string, string> | undefined>;
  fetch: FetchFn;
  now: () => Date;
  /** Per account. An adapter that never answers is reported 'unknown' after this long. Default 80 s (Lambda limit is 120 s). */
  accountTimeoutMs?: number;
}

/** The platform name must never carry a credential: scrub every text that leaves the kill path. */
export const safeText = (e: unknown): string => scrub(e instanceof Error ? e.message : String(e)).slice(0, 300);

function emptyAccount(a: any): AccountResult {
  return { account_id: a.id, platform: a.platform, env: a.env, outcome: 'failed', paused: 0, already_paused: 0, foreign_paused: 0, failed: [], used_fallback: false, audit_ok: true };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('no answer in time'), { kind: 'unknown' })), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

function kindOf(adapter: AdsAdapter | undefined, err: unknown): ClassifiedError {
  const k = (err as { kind?: unknown } | null)?.kind;
  if (adapter) {
    try { return adapter.classify(err); } catch { /* fall through */ }
  }
  return { kind: typeof k === 'string' ? (k as ClassifiedError['kind']) : 'unknown', message: safeText(err) };
}

/** Pause everything at one account: pauseAll, else the known campaigns one by one. Timeout, needs_auth and audit rows included. */
export async function killAccount(deps: KillSweepDeps, who: Actor, account: any, refs: PlatformRef[], reason: string | null): Promise<AccountResult> {
  const out = emptyAccount(account);
  const adapter = deps.adapterFor(account.platform);
  const detail = { account_id: account.id, env: account.env, reason, scope: 'pause_all' };
  let callId: string | undefined;
  try {
    callId = await auditStarted(deps.db, { ...who, action: 'kill_pause_all', platform: account.platform, detail });
  } catch (e) {
    out.audit_ok = false; // reported, never a reason to leave ads running
    console.error('ads-kill audit start failed', safeText(e));
  }

  if (!adapter) {
    out.outcome = 'no_adapter';
    out.error = { kind: 'permanent', message: `no adapter for ${account.platform}` };
  } else {
    const timeoutMs = deps.accountTimeoutMs ?? 80_000;
    const ac = new AbortController();
    try {
      const credentials = await deps.credentialsFor(account);
      const ctx: KillContext = {
        fetch: deps.fetch, now: deps.now, signal: ac.signal, credentials,
        account: { platform_account_id: account.platform_account_id, env: account.env === 'production' ? 'production' : 'sandbox' },
      };
      let res: PauseResult;
      try {
        res = await withTimeout(adapter.pauseAll(ctx), timeoutMs);
      } catch (e) {
        const c = kindOf(adapter, e);
        if (c.kind === 'auth' || !refs.length) throw e; // same credentials: a second try cannot work
        out.used_fallback = true; // listing failed: pause what we know about
        res = await withTimeout(adapter.pause(refs, ctx), timeoutMs);
      }
      out.paused = res.paused.length;
      out.already_paused = res.already_paused;
      out.foreign_paused = res.foreign_paused.length;
      out.failed = res.failed.map((f) => ({ platform_id: f.platform_id, kind: f.error.kind, message: scrub(f.error.message).slice(0, 300) }));
      out.outcome = res.failed.length ? 'partial' : 'paused';
      if (res.failed.some((f) => f.error.kind === 'auth')) out.outcome = 'needs_auth';
    } catch (e) {
      ac.abort();
      const c = kindOf(adapter, e);
      out.error = { kind: c.kind, message: scrub(c.message).slice(0, 300) };
      out.outcome = c.kind === 'auth' ? 'needs_auth' : 'failed';
    }
  }

  if (out.outcome === 'needs_auth') {
    try {
      await deps.db.query("UPDATE ad_accounts SET status = 'needs_auth', updated_at = NOW() WHERE id = $1", [account.id]);
    } catch (e) { console.error('ads-kill needs_auth update failed', safeText(e)); }
  }
  if (callId) {
    try {
      await auditFinished(deps.db, callId, { ...who, action: 'kill_pause_all', platform: account.platform, detail: { ...detail, outcome: out.outcome, paused: out.paused, failed: out.failed.length } },
        out.outcome === 'paused' ? 'ok' : out.error?.kind === 'unknown' ? 'unknown' : 'error');
    } catch (e) { out.audit_ok = false; console.error('ads-kill audit finish failed', safeText(e)); }
  }
  return out;
}

export interface KillSweepResult {
  flag: { ads_enabled: 'false'; written: boolean; error?: string };
  accounts: AccountResult[];
  needs_auth: string[];
  plans_killed: number;
  /** false when the account list could not be read: nothing was paused. */
  accounts_read: boolean;
}

/**
 * Flag off, then every account (in parallel, each on its own), then plans and refs of fully paused accounts.
 * The caller has already decided who may do this. A partly failed account keeps its plans as they are, so the recheck tries again.
 */
export async function killSweep(deps: KillSweepDeps, who: Actor, reason: string | null): Promise<KillSweepResult> {
  const flag: KillSweepResult['flag'] = { ads_enabled: 'false', written: false };
  try { await setFlag(deps.db, 'ads_enabled', 'false', who); flag.written = true; } catch (e) { flag.error = safeText(e); console.error('ads-kill flag write failed', flag.error); }

  let accounts: any[] = [];
  let refRows: any[] = [];
  try {
    accounts = (await deps.db.query('SELECT id, platform, platform_account_id, env, credential_ref, status FROM ad_accounts')).rows;
    refRows = (await deps.db.query(
      `SELECT r.platform, r.ref_type, r.platform_id, r.name, r.unit_key, p.account_id AS plan_account
         FROM ad_platform_refs r JOIN ad_plans p ON p.id = r.plan_id WHERE r.ref_type = 'campaign'`,
    )).rows;
  } catch (e) {
    console.error('ads-kill could not read accounts', safeText(e));
    return { flag, accounts: [], needs_auth: [], plans_killed: 0, accounts_read: false };
  }

  const settled = await Promise.allSettled(accounts.map((a) => {
    const refs: PlatformRef[] = refRows
      .filter((r) => r.plan_account === a.id)
      .map((r) => ({ platform: a.platform, account_id: a.platform_account_id, ref_type: 'campaign' as const, platform_id: r.platform_id, name: r.name ?? '', status: 'unknown' as const, unit_key: r.unit_key ?? 'x' }));
    return killAccount(deps, who, a, refs, reason);
  }));
  const results: AccountResult[] = settled.map((s, i) => (s.status === 'fulfilled' ? s.value : { ...emptyAccount(accounts[i]), error: { kind: 'unknown', message: safeText(s.reason) } }));

  // Plans on fully paused accounts become killed, and their refs are marked paused (review M6).
  let plansKilled = 0;
  for (const r of results.filter((x) => x.outcome === 'paused')) {
    try {
      await deps.db.query(
        "UPDATE ad_platform_refs SET state = 'paused', updated_at = NOW() WHERE state <> 'deleted' AND plan_id IN (SELECT id FROM ad_plans WHERE account_id = $1)",
        [r.account_id],
      );
      const res = await deps.db.query("UPDATE ad_plans SET status = 'killed', updated_at = NOW() WHERE account_id = $1 AND status IN ('live', 'live_requested') RETURNING id", [r.account_id]);
      plansKilled += res.rows.length;
    } catch (e) { console.error('ads-kill plan update failed', safeText(e)); }
  }
  return { flag, accounts: results, needs_auth: results.filter((r) => r.outcome === 'needs_auth').map((r) => r.account_id), plans_killed: plansKilled, accounts_read: true };
}

/**
 * "Pause all ads now" from inside the executor (a spend cap was passed). Same routine as the kill Lambda: killSweep.
 * Accounts in needs_auth are still tried: a pause may work where a create would not, and a failure is reported.
 */
export async function killAll(deps: KillDeps, who: Actor): Promise<KillReport> {
  const sweep = await killSweep({
    db: deps.db, adapterFor: (p) => deps.adapters.get(p), fetch: deps.fetch, now: deps.now,
    credentialsFor: (a) => deps.credentials(toAccount(a), 'write'),
  }, who, null);
  const accounts: PauseReport[] = sweep.accounts.map((a) => ({
    platform: a.platform as AdPlatform, account: a.account_id, ok: a.outcome === 'paused', paused: a.paused, already_paused: a.already_paused,
    failed: a.failed.map((f) => ({ platform_id: f.platform_id, error: { kind: f.kind as ClassifiedError['kind'], message: f.message } })),
    foreign_paused: a.foreign_paused, ...(a.error ? { error: a.error as ClassifiedError } : {}), audit_failed: !a.audit_ok,
  }));
  return {
    flag_off: sweep.flag.written, ...(sweep.flag.error ? { flag_error: sweep.flag.error } : {}), accounts, plans_killed: sweep.plans_killed,
    all_ok: sweep.flag.written && sweep.accounts_read && sweep.accounts.every((a) => a.outcome === 'paused'),
  };
}

/** Plans that DB says may run while ads are off: the 15-minute defence against a partly failed kill. */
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
