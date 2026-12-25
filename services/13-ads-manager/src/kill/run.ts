// Kill switch entry logic (slice K1). No I/O of its own: every dependency is passed in, so tests use the fake adapter and a fake DB.
//
// Order, and why:
//  1. Check the caller. Two ways in: an admin Entra token (verified here), or a direct IAM-authenticated invoke with
//     {source:'owner_cli', owner_key} (break-glass when Entra is unreachable). The web API role may also invoke this function, so the
//     invoke policy alone is not proof of the owner (review L6): the event must carry the owner key, a secret only the owner and
//     this function can read (infra/terraform/ads-kill-owner.tf). No key set up = the owner_cli way is closed.
//     Nothing changes before this passes.
//  2-6. The shared routine killSweep (core/killswitch-logic.ts) does the rest, the same code the executor's killAll runs:
//     flag off, every account in parallel with a timeout, pauseAll with a fallback to known campaigns, needs_auth,
//     audit rows that never block a pause, then plans killed and refs paused on fully paused accounts.
import { timingSafeEqual } from 'node:crypto';
import { scrub } from '@frys/ads-core';
import type { FetchFn } from '@frys/ads-core';
import { checkFlag } from '../core/flag-rules.js';
import { createAccount, updateAccount, type AccountWrite, type AccountView } from '../core/accounts.js';
import { setFlag } from '../core/repo.js';
import { killSweep, type AccountOutcome, type AccountResult } from '../core/killswitch-logic.js';
import type { Actor, QTx } from '../core/repo.js';
import type { AdapterRegistry } from '../adapters/index.js';

export type { AccountOutcome, AccountResult };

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
  /** The owner key the break-glass way expects (read from the secret on each use). Undefined or empty = that way is closed. */
  ownerKey?: () => Promise<string | undefined>;
  /** Per account. An adapter that never answers is reported 'unknown' after this long. Default 80 s (Lambda limit is 120 s). */
  accountTimeoutMs?: number;
}

export interface KillRequest { token?: unknown; reason?: unknown; source?: unknown; owner_key?: unknown }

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

async function ownerKeyMatches(deps: KillDeps, given: unknown): Promise<boolean> {
  if (typeof given !== 'string' || !given || given.length > TOKEN_MAX || !deps.ownerKey) return false;
  let want: string | undefined;
  try { want = await deps.ownerKey(); } catch { return false; }
  if (!want) return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function runKill(deps: KillDeps, req: KillRequest): Promise<KillResult> {
  // ---- 1. who is asking
  let who: Actor;
  let by: string;
  if (req?.source === 'owner_cli') {
    // No Entra call, so an Entra outage cannot block it. The owner key proves who it is (the web API role can invoke too).
    if (!(await ownerKeyMatches(deps, req.owner_key))) return { ok: false, code: 'UNAUTHORIZED', message: 'The owner key is missing or wrong' };
    who = { actor: 'owner_cli', actor_type: 'owner_cli' };
    by = 'owner_cli';
  } else {
    if (typeof req?.token !== 'string' || !req.token || req.token.length > TOKEN_MAX) {
      return { ok: false, code: 'UNAUTHORIZED', message: 'Send the signed-in admin token' };
    }
    let caller: KillCaller;
    try { caller = await deps.verify(req.token); } catch { return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired token' }; }
    if (!caller.roles.includes('admin')) return { ok: false, code: 'FORBIDDEN', message: 'Only an admin can use the kill switch' };
    who = { actor: caller.oid, actor_type: 'user' };
    by = caller.oid;
  }
  const reason = typeof req.reason === 'string' ? scrub(req.reason).slice(0, 200) : null;

  const sweep = await killSweep({
    db: deps.db,
    adapterFor: (p) => deps.registry.get(p),
    credentialsFor: (a) => deps.readCredentials(a.credential_ref ?? null, a.platform),
    fetch: deps.fetch,
    now: deps.now,
    accountTimeoutMs: deps.accountTimeoutMs,
  }, who, reason);

  return {
    ok: sweep.accounts_read && sweep.flag.written && sweep.accounts.every((r) => r.outcome === 'paused'),
    at: deps.now().toISOString(),
    by,
    flag: sweep.flag,
    accounts: sweep.accounts,
    needs_auth: sweep.needs_auth,
    plans_killed: sweep.plans_killed,
  };
}

// ---- set_flag (review H3) ------------------------------------------------------------------------------------------
// The web API's database role cannot write ad_flags. A flag change from the portal comes here instead: event
// { action: 'set_flag', token, key, value }. Only an admin Entra token is accepted. 'owner_cli' is NOT: the API role may invoke this
// function, so a source field it could forge must never unlock a flag write (review L6). The owner sets a flag from a terminal
// with the admin database login or `aws lambda invoke` with an admin token.
export interface SetFlagRequest { action?: unknown; token?: unknown; key?: unknown; value?: unknown }
export type SetFlagResult = { ok: true; key: string; value: string } | { ok: false; code: 'FORBIDDEN' | 'UNAUTHORIZED' | 'BAD_REQUEST'; message: string };

export async function runSetFlag(deps: Pick<KillDeps, 'db' | 'verify'>, req: SetFlagRequest): Promise<SetFlagResult> {
  if (typeof req?.token !== 'string' || !req.token || req.token.length > TOKEN_MAX) return { ok: false, code: 'UNAUTHORIZED', message: 'Send the signed-in admin token' };
  let caller: KillCaller;
  try { caller = await deps.verify(req.token); } catch { return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired token' }; }
  if (!caller.roles.includes('admin')) return { ok: false, code: 'FORBIDDEN', message: 'Only an admin can change a flag' };
  if (typeof req.key !== 'string') return { ok: false, code: 'BAD_REQUEST', message: 'No such flag' };
  // The API already turned the JSON value into the stored text; check the text again with the same rules.
  const raw = req.value === 'true' ? true : req.value === 'false' ? false : /^\d+$/.test(String(req.value)) ? Number(req.value) : req.value;
  const chk = checkFlag(req.key, raw);
  if (!chk.ok) return { ok: false, code: 'BAD_REQUEST', message: chk.message };
  await setFlag(deps.db, req.key, chk.value, { actor: caller.oid, actor_type: 'user' });
  return { ok: true, key: req.key, value: chk.value };
}

// ---- account_create / account_update --------------------------------------------------------------------------------
// Same reason as set_flag: the web API's database role cannot write ad_accounts, so the portal's Add account form comes here.
// Event { action: 'account_create', token, body } or { action: 'account_update', token, id, body }. Admin Entra token only (never owner_cli).
// The body names a secret, never holds one. Nothing is activated and no flag is touched: a new row is needs_auth.
export interface AccountRequest { action?: unknown; token?: unknown; id?: unknown; body?: unknown }
export type AccountWriteResult =
  | { ok: true; account: AccountView; created: boolean }
  | { ok: false; code: 'FORBIDDEN' | 'UNAUTHORIZED' | 'BAD_REQUEST' | 'NOT_FOUND' | 'DUPLICATE' | 'LIVE_PLAN'; message: string };

export async function runAccountWrite(deps: Pick<KillDeps, 'db' | 'verify'> & { secretNames: Record<string, string> }, req: AccountRequest): Promise<AccountWriteResult> {
  if (typeof req?.token !== 'string' || !req.token || req.token.length > TOKEN_MAX) return { ok: false, code: 'UNAUTHORIZED', message: 'Send the signed-in admin token' };
  let caller: KillCaller;
  try { caller = await deps.verify(req.token); } catch { return { ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired token' }; }
  if (!caller.roles.includes('admin')) return { ok: false, code: 'FORBIDDEN', message: 'Only an admin can change ad accounts' };
  const who: Actor = { actor: caller.oid, actor_type: 'user' };
  let out: AccountWrite;
  if (req.action === 'account_create') out = await createAccount(deps.db, who, deps.secretNames, req.body);
  else if (req.action === 'account_update' && typeof req.id === 'string') out = await updateAccount(deps.db, who, req.id, req.body);
  else return { ok: false, code: 'BAD_REQUEST', message: 'Unknown action' };
  return out.ok ? out : { ok: false, code: out.code, message: out.message };
}
