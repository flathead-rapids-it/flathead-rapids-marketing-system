// Kill switch logic (slice K1). No I/O of its own: every dependency is passed in, so tests use the fake adapter and a fake DB.
//
// Order, and why:
//  1. Check the caller (admin, verified here, not trusted from the caller). Nothing changes before this passes.
//  2. Set ads_enabled=false (one transaction with its audit row). If this fails we still go on: pausing is the point.
//  3. For every ad account: pauseAll (KillContext: no flag guard, no rate throttle, no queue). One account failing
//     never stops the others. If pauseAll itself throws (e.g. the list call fails) we pause the known campaigns instead.
//  4. Audit 'started' before and 'finished' after each account. An audit failure is reported but never blocks a pause.
//  5. A token the platform refused marks the account needs_auth and shows in `needs_auth` of the result.
//  6. Plans that were live on a fully paused account become 'killed'. A partly failed account keeps its plans as they
//     are, so the 15-minute recheck (D1) tries again.
import type { AdsAdapter, ClassifiedError, FetchFn, KillContext, PauseResult, PlatformRef } from '@frys/ads-core';
import { scrub } from '@frys/ads-core';
import { auditFinished, auditStarted, setFlag, type Actor, type QTx } from '../core/repo.js';
import type { AdapterRegistry } from '../adapters/index.js';

export interface KillCaller { oid: string; email: string; roles: string[] }

export interface KillDeps {
  db: QTx;
  registry: Pick<AdapterRegistry, 'get'>;
  /** Verifies the caller's Entra token. Throws when it is not valid. */
  verify: (token: string) => Promise<KillCaller>;
  /** Reads one account's credentials (a Secrets Manager name in, parsed JSON out). Undefined = nothing stored. */
  readCredentials: (secretName: string | null, platform: string) => Promise<Record<string, string> | undefined>;
  fetch: FetchFn;
  now: () => Date;
  /** Per account. An adapter that never answers is reported 'unknown' after this long. Default 80 s (Lambda limit is 120 s). */
  accountTimeoutMs?: number;
}

export interface KillRequest { token?: unknown; reason?: unknown }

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

export type KillResult =
  | { ok: false; code: 'FORBIDDEN' | 'UNAUTHORIZED' | 'BAD_REQUEST'; message: string }
  | {
      ok: boolean; // true only when the flag is off and every account is fully paused
      at: string;
      by: string;
      flag: { ads_enabled: 'false'; written: boolean; error?: string };
      accounts: AccountResult[];
      /** Account ids whose token the platform refused. A person must reconnect them. */
      needs_auth: string[];
      plans_killed: number;
    };

const TOKEN_MAX = 8192;

/** The platform name must never carry a credential: scrub every text that leaves this module. */
const safe = (e: unknown): string => scrub(e instanceof Error ? e.message : String(e)).slice(0, 300);

function emptyAccount(a: any): AccountResult {
  return {
    account_id: a.id, platform: a.platform, env: a.env, outcome: 'failed', paused: 0, already_paused: 0, foreign_paused: 0,
    failed: [], used_fallback: false, audit_ok: true,
  };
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
  return { kind: typeof k === 'string' ? (k as ClassifiedError['kind']) : 'unknown', message: safe(err) };
}

async function killAccount(deps: KillDeps, who: Actor, account: any, refs: PlatformRef[], reason: string | null): Promise<AccountResult> {
  const out = emptyAccount(account);
  const adapter = deps.registry.get(account.platform);
  const detail = { account_id: account.id, env: account.env, reason, scope: 'pause_all' };
  let callId: string | undefined;
  try {
    callId = await auditStarted(deps.db, { ...who, action: 'kill_pause_all', platform: account.platform, detail });
  } catch (e) {
    out.audit_ok = false; // reported, never a reason to leave ads running
    console.error('ads-kill audit start failed', safe(e));
  }

  if (!adapter) {
    out.outcome = 'no_adapter';
    out.error = { kind: 'permanent', message: `no adapter for ${account.platform}` };
  } else {
    const timeoutMs = deps.accountTimeoutMs ?? 80_000;
    const ac = new AbortController();
    try {
      const credentials = await deps.readCredentials(account.credential_ref ?? null, account.platform);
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
    } catch (e) { console.error('ads-kill needs_auth update failed', safe(e)); }
  }
  if (callId) {
    try {
      await auditFinished(deps.db, callId, { ...who, action: 'kill_pause_all', platform: account.platform, detail: { ...detail, outcome: out.outcome, paused: out.paused, failed: out.failed.length } },
        out.outcome === 'paused' ? 'ok' : out.error?.kind === 'unknown' ? 'unknown' : 'error');
    } catch (e) { out.audit_ok = false; console.error('ads-kill audit finish failed', safe(e)); }
  }
  return out;
}

export async function runKill(deps: KillDeps, req: KillRequest): Promise<KillResult> {
  // ---- 1. who is asking (admin only; marketing_manager is not enough, and a scheduler token is not a JWT)
  if (typeof req?.token !== 'string' || !req.token || req.token.length > TOKEN_MAX) {
    return { ok: false, code: 'UNAUTHORIZED', message: 'Send the signed-in admin token' };
  }
  let caller: KillCaller;
  try { caller = await deps.verify(req.token); } catch { return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired token' }; }
  if (!caller.roles.includes('admin')) return { ok: false, code: 'FORBIDDEN', message: 'Only an admin can use the kill switch' };
  const reason = typeof req.reason === 'string' ? req.reason.slice(0, 200) : null;
  const who: Actor = { actor: caller.oid, actor_type: 'user' };

  // ---- 2. global flag first
  const flag: { ads_enabled: 'false'; written: boolean; error?: string } = { ads_enabled: 'false', written: false };
  try {
    await setFlag(deps.db, 'ads_enabled', 'false', who);
    flag.written = true;
  } catch (e) {
    flag.error = safe(e);
    console.error('ads-kill flag write failed', flag.error);
  }

  // ---- 3. every account, in parallel, each on its own
  let accounts: any[] = [];
  let refRows: any[] = [];
  const results: AccountResult[] = [];
  try {
    accounts = (await deps.db.query('SELECT id, platform, platform_account_id, env, credential_ref, status FROM ad_accounts')).rows;
    refRows = (await deps.db.query(
      `SELECT r.platform, r.ref_type, r.platform_id, r.name, r.unit_key, p.account_id AS plan_account
         FROM ad_platform_refs r JOIN ad_plans p ON p.id = r.plan_id WHERE r.ref_type = 'campaign'`,
    )).rows;
  } catch (e) {
    console.error('ads-kill could not read accounts', safe(e));
    // No account list: nothing can be paused here. The result says so (ok=false, no accounts).
    return { ok: false, at: deps.now().toISOString(), by: caller.oid, flag, accounts: [], needs_auth: [], plans_killed: 0 };
  }

  const settled = await Promise.allSettled(accounts.map((a) => {
    const refs: PlatformRef[] = refRows
      .filter((r) => r.plan_account === a.id)
      .map((r) => ({ platform: a.platform, account_id: a.platform_account_id, ref_type: 'campaign' as const, platform_id: r.platform_id, name: r.name ?? '', status: 'unknown' as const, unit_key: r.unit_key ?? 'x' }));
    return killAccount(deps, who, a, refs, reason);
  }));
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') results.push(s.value);
    else results.push({ ...emptyAccount(accounts[i]), error: { kind: 'unknown', message: safe(s.reason) } });
  });

  // ---- 6. plans on fully paused accounts
  let plansKilled = 0;
  for (const r of results.filter((x) => x.outcome === 'paused')) {
    try {
      const res = await deps.db.query(
        "UPDATE ad_plans SET status = 'killed', updated_at = NOW() WHERE account_id = $1 AND status IN ('live', 'live_requested') RETURNING id",
        [r.account_id],
      );
      plansKilled += res.rows.length;
    } catch (e) { console.error('ads-kill plan update failed', safe(e)); }
  }

  return {
    ok: flag.written && results.every((r) => r.outcome === 'paused'),
    at: deps.now().toISOString(),
    by: caller.oid,
    flag,
    accounts: results,
    needs_auth: results.filter((r) => r.outcome === 'needs_auth').map((r) => r.account_id),
    plans_killed: plansKilled,
  };
}

