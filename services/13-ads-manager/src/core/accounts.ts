// Add and change an ad account (POST /accounts, PATCH /accounts/:id). No I/O of its own besides the database passed in.
// Shared by the API (local runs and tests, no invoker wired) and the kill Lambda (action account_create / account_update), so both
// refuse the same things. In production the API's database role cannot write ad_accounts (review H3), so the API forwards the
// admin's token to the kill Lambda, which checks the token again and writes the row and its audit row in one transaction.
// Never activates anything: a new row is always needs_auth, and no flag is touched. The body holds a secret NAME, never a secret.
import { randomUUID } from 'node:crypto';
import { AD_PLATFORMS } from '@frys/ads-core';
import { laneRefProblem } from '../credentials/lane.js';
import type { Actor, Q, QTx } from './repo.js';

export interface AccountView {
  id: string; platform: string; platform_account_id: string; display_name: string; env: string; status: string;
  credential: 'stored' | 'missing'; daily_cap_cents: number | null; monthly_cap_cents: number | null;
}

export const accountView = (a: any): AccountView => ({
  id: a.id, platform: a.platform, platform_account_id: a.platform_account_id, display_name: a.display_name, env: a.env, status: a.status,
  credential: a.credential_ref ? 'stored' : 'missing',
  daily_cap_cents: a.daily_cap_cents === null || a.daily_cap_cents === undefined ? null : Number(a.daily_cap_cents),
  monthly_cap_cents: a.monthly_cap_cents === null || a.monthly_cap_cents === undefined ? null : Number(a.monthly_cap_cents),
});

export type AccountFail = { ok: false; status: 400 | 404 | 409; code: 'BAD_REQUEST' | 'NOT_FOUND' | 'DUPLICATE' | 'LIVE_PLAN'; message: string };
export type AccountOk = { ok: true; account: AccountView; created: boolean };
export type AccountWrite = AccountOk | AccountFail;

const bad = (message: string): AccountFail => ({ ok: false, status: 400, code: 'BAD_REQUEST', message });
const CAP_MAX = 100_000_000_00; // 100 million dollars in cents: a typo guard, not a business limit
const CREATE_KEYS = ['platform', 'platform_account_id', 'env', 'display_name', 'currency', 'timezone', 'credential_ref', 'daily_cap_cents', 'monthly_cap_cents'];
const PATCH_KEYS = ['display_name', 'daily_cap_cents', 'monthly_cap_cents', 'status'];
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
// A plan in these states can have something running on the platform. The kill sweep skips disabled accounts, so such an account stays enabled.
const LIVE_PLAN_STATES = ['creating', 'live_requested', 'live'];

const isCap = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= CAP_MAX;
const hasControl = (s: string): boolean => [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function validZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz.length <= 64; } catch { return false; }
}

/** The secret names an account may point at for this platform: the production secret and, where there is one, the sandbox secret. */
export function allowedRefs(platform: string, names: Record<string, string>): string[] {
  const base = platform.replace(/_ads$/, '');
  return [names[base], names[`${base}-sandbox`]].filter((x): x is string => !!x);
}

function capsProblem(env: string, daily: number | null, monthly: number | null): string | null {
  if (env === 'production' && !(daily !== null && daily > 0 && monthly !== null && monthly > 0)) return 'A production account needs a daily cap and a monthly cap, both above 0';
  if (daily !== null && monthly !== null && daily > monthly) return 'The daily cap cannot be above the monthly cap';
  return null;
}

export interface NewAccount {
  platform: string; platform_account_id: string; env: 'sandbox' | 'production'; display_name: string; currency: string; timezone: string;
  credential_ref: string | null; daily_cap_cents: number | null; monthly_cap_cents: number | null;
}

/** `names` is ADS_SECRET_NAMES (platform key to secret name). Only those names pass; so a name from another lane, or any other secret, is refused. */
export function checkNewAccount(body: unknown, names: Record<string, string>): { ok: true; value: NewAccount } | AccountFail {
  if (!isObject(body)) return bad('Send a JSON object');
  const extra = Object.keys(body).filter((k) => !CREATE_KEYS.includes(k));
  if (extra.length) return bad(`Not a field of an account: ${extra.slice(0, 3).join(', ').slice(0, 80)}`);
  const platform = body.platform;
  if (typeof platform !== 'string' || !(AD_PLATFORMS as readonly string[]).includes(platform)) return bad(`platform must be one of ${AD_PLATFORMS.join(', ')}`);
  const pid = typeof body.platform_account_id === 'string' ? body.platform_account_id.trim() : '';
  if (!SAFE_ID.test(pid)) return bad('platform_account_id is the id the platform shows (letters, digits, - and _, 3 to 64 characters)');
  const env = body.env ?? 'sandbox';
  if (env !== 'sandbox' && env !== 'production') return bad('env must be sandbox or production');
  const display = body.display_name === undefined ? '' : body.display_name;
  if (typeof display !== 'string' || display.trim().length > 80 || hasControl(display)) return bad('display_name must be text up to 80 characters');
  const currency = body.currency === undefined ? 'USD' : body.currency;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return bad('currency must be a 3-letter code such as USD');
  const timezone = body.timezone === undefined ? 'UTC' : body.timezone;
  if (typeof timezone !== 'string' || !validZone(timezone)) return bad('timezone must be a name such as America/Denver');
  const daily = body.daily_cap_cents ?? null;
  const monthly = body.monthly_cap_cents ?? null;
  if ((daily !== null && !isCap(daily)) || (monthly !== null && !isCap(monthly))) return bad('Caps are whole numbers of cents, 0 or more');
  const capIssue = capsProblem(env, daily, monthly);
  if (capIssue) return bad(capIssue);
  let ref: string | null = null;
  if (body.credential_ref !== undefined && body.credential_ref !== null) {
    if (typeof body.credential_ref !== 'string' || !allowedRefs(platform, names).includes(body.credential_ref)) return bad('credential_ref must be the name of one of this platform\'s ads secrets (see Settings > Credentials)');
    ref = body.credential_ref;
  } else if (env === 'production') return bad('A production account needs a credential_ref');
  const lane = laneRefProblem({ platform, env, credential_ref: ref }, names);
  if (lane) return bad(`Wrong credential lane: ${lane}`);
  return { ok: true, value: { platform, platform_account_id: pid, env, display_name: display.trim(), currency, timezone, credential_ref: ref, daily_cap_cents: daily, monthly_cap_cents: monthly } };
}

export interface AccountPatch { display_name?: string; daily_cap_cents?: number | null; monthly_cap_cents?: number | null; status?: 'disabled' }

export function checkPatch(body: unknown): { ok: true; value: AccountPatch } | AccountFail {
  if (!isObject(body)) return bad('Send a JSON object');
  const extra = Object.keys(body).filter((k) => !PATCH_KEYS.includes(k));
  if (extra.length) return bad(`Cannot change: ${extra.slice(0, 3).join(', ').slice(0, 80)}. Only display_name, the caps and status disabled can change.`);
  const out: AccountPatch = {};
  if (body.display_name !== undefined) {
    if (typeof body.display_name !== 'string' || body.display_name.trim().length > 80 || hasControl(body.display_name)) return bad('display_name must be text up to 80 characters');
    out.display_name = body.display_name.trim();
  }
  for (const k of ['daily_cap_cents', 'monthly_cap_cents'] as const) {
    if (body[k] === undefined) continue;
    if (body[k] !== null && !isCap(body[k])) return bad('Caps are whole numbers of cents, 0 or more');
    out[k] = body[k] as number | null;
  }
  if (body.status !== undefined) {
    if (body.status !== 'disabled') return bad('status can only be set to disabled here. Only a successful credential check makes an account active.');
    out.status = 'disabled';
  }
  if (!Object.keys(out).length) return bad('Nothing to change');
  return { ok: true, value: out };
}

const audit = (tx: Q, who: Actor, action: string, detail: unknown) =>
  tx.query(
    `INSERT INTO ad_audit (id, actor, actor_type, action, phase, detail, result) VALUES ($1, $2, $3, $4, 'note', $5::jsonb, 'ok')`,
    [randomUUID(), who.actor, who.actor_type, action, JSON.stringify(detail)],
  );

export async function createAccount(db: QTx, who: Actor, names: Record<string, string>, body: unknown): Promise<AccountWrite> {
  const chk = checkNewAccount(body, names);
  if (!chk.ok) return chk;
  const v = chk.value;
  const dup = await db.query('SELECT 1 FROM ad_accounts WHERE platform = $1 AND platform_account_id = $2', [v.platform, v.platform_account_id]);
  if (dup.rows.length) return { ok: false, status: 409, code: 'DUPLICATE', message: 'This account is already added' };
  const id = randomUUID();
  let row: any;
  try {
    row = await db.transaction(async (tx) => {
      const r = (await tx.query(
        `INSERT INTO ad_accounts (id, platform, platform_account_id, env, display_name, currency, timezone, credential_ref, status, daily_cap_cents, monthly_cap_cents, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'needs_auth', $9, $10, $11)
         RETURNING id, platform, platform_account_id, display_name, env, status, credential_ref, daily_cap_cents, monthly_cap_cents`,
        [id, v.platform, v.platform_account_id, v.env, v.display_name, v.currency, v.timezone, v.credential_ref, v.daily_cap_cents, v.monthly_cap_cents, who.actor],
      )).rows[0];
      await audit(tx, who, 'account_create', { account_id: id, platform: v.platform, platform_account_id: v.platform_account_id, env: v.env, credential_ref: v.credential_ref, daily_cap_cents: v.daily_cap_cents, monthly_cap_cents: v.monthly_cap_cents });
      return r;
    });
  } catch (e: any) {
    if (e?.code === '23505') return { ok: false, status: 409, code: 'DUPLICATE', message: 'This account is already added' }; // two admins at once
    throw e;
  }
  return { ok: true, account: accountView(row), created: true };
}

export async function updateAccount(db: QTx, who: Actor, id: string, body: unknown): Promise<AccountWrite> {
  const chk = checkPatch(body);
  if (!chk.ok) return chk;
  const p = chk.value;
  const cur = (await db.query('SELECT id, platform, platform_account_id, display_name, env, status, credential_ref, daily_cap_cents, monthly_cap_cents FROM ad_accounts WHERE id = $1', [id])).rows[0];
  if (!cur) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such account' };
  const next = {
    display_name: p.display_name ?? cur.display_name,
    daily: p.daily_cap_cents === undefined ? (cur.daily_cap_cents === null ? null : Number(cur.daily_cap_cents)) : p.daily_cap_cents,
    monthly: p.monthly_cap_cents === undefined ? (cur.monthly_cap_cents === null ? null : Number(cur.monthly_cap_cents)) : p.monthly_cap_cents,
    status: p.status ?? cur.status,
  };
  const capIssue = capsProblem(cur.env, next.daily, next.monthly);
  if (capIssue) return bad(capIssue);
  if (p.status === 'disabled' && cur.status !== 'disabled') {
    const live = await db.query('SELECT 1 FROM ad_plans WHERE account_id = $1 AND status = ANY($2::text[]) LIMIT 1', [id, LIVE_PLAN_STATES]);
    if (live.rows.length) return { ok: false, status: 409, code: 'LIVE_PLAN', message: 'This account has a plan that is live or going live. Stop it first, because the kill switch skips disabled accounts.' };
  }
  const row = await db.transaction(async (tx) => {
    const r = (await tx.query(
      `UPDATE ad_accounts SET display_name = $2, daily_cap_cents = $3, monthly_cap_cents = $4, status = $5, updated_at = NOW() WHERE id = $1
       RETURNING id, platform, platform_account_id, display_name, env, status, credential_ref, daily_cap_cents, monthly_cap_cents`,
      [id, next.display_name, next.daily, next.monthly, next.status],
    )).rows[0];
    await audit(tx, who, 'account_update', {
      account_id: id,
      old: { display_name: cur.display_name, daily_cap_cents: cur.daily_cap_cents === null ? null : Number(cur.daily_cap_cents), monthly_cap_cents: cur.monthly_cap_cents === null ? null : Number(cur.monthly_cap_cents), status: cur.status },
      new: { display_name: next.display_name, daily_cap_cents: next.daily, monthly_cap_cents: next.monthly, status: next.status },
    });
    return r;
  });
  return { ok: true, account: accountView(row), created: false };
}
