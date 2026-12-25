// Accounts, safety flags, spend and the kill button (slice R1).
//   GET  /accounts          staff   accounts with caps; says only whether a credential is stored, never what it is
//   POST /accounts          ADMIN   add an account (needs_auth, flags untouched); PATCH /accounts/:id ADMIN  name, caps, disable. Audit row each.
//   GET  /flags             staff   the switches
//   PUT  /flags/:key        ADMIN   {value}; one transaction writes the flag and its audit row (setFlag)
//   GET  /spend             staff   this month: global cap, per account, per plan
//   POST /kill {confirm:true}  ADMIN  invokes the separate kill Lambda with the caller's own token; it checks admin again
import express from 'express';
import { AD_PLATFORMS } from '@frys/ads-core';
import { accountView, createAccount, updateAccount, type AccountWrite } from '../core/accounts.js';
import { CAP_FLAG, checkFlag } from '../core/flag-rules.js';
import { setFlag, type Actor } from '../core/repo.js';
import { monthOf } from '../core/spend.js';
import { note } from '../executor/plans.js';
import { HttpError, UUID_RE, adminOnly, caller, needDb, rememberCaller, route, type ApiDeps } from './common.js';

const CAP = CAP_FLAG;

export function createAdminRouter(deps: ApiDeps, auth: express.RequestHandler): express.Router {
  const r = express.Router();
  const now = () => (deps.now ?? (() => new Date()))();

  async function readFlags(db: ReturnType<typeof needDb>) {
    const map = new Map<string, string>((await db.query('SELECT key, value FROM ad_flags')).rows.map((x: any) => [x.key, x.value]));
    const on = (k: string) => map.get(k) === 'true'; // only the exact text 'true' is on
    const platforms: Record<string, boolean> = {};
    for (const p of AD_PLATFORMS) if (map.has(`enabled:${p}`)) platforms[p] = on(`enabled:${p}`);
    const cap = Number(map.get(CAP) ?? '0');
    return { ads_enabled: on('ads_enabled'), live_allowed: on('live_allowed'), spend_lock: map.has('spend_lock') && map.get('spend_lock') !== 'false' && map.get('spend_lock') !== '0', test_run: on('test_run'), monthly_cap_cents: Number.isSafeInteger(cap) ? cap : 0, platforms };
  }

  r.get('/accounts', auth, route(async (_req, res) => {
    const db = needDb(deps);
    const rows = (await db.query('SELECT id, platform, platform_account_id, display_name, env, status, credential_ref, daily_cap_cents, monthly_cap_cents FROM ad_accounts ORDER BY platform, platform_account_id')).rows;
    res.json({
      data: rows.map(accountView),
    });
  }));

  const HTTP_BY_CODE: Record<string, number> = { FORBIDDEN: 403, UNAUTHORIZED: 403, BAD_REQUEST: 400, NOT_FOUND: 404, DUPLICATE: 409, LIVE_PLAN: 409 };
  /** One account write: through the kill Lambda when wired (the API role is read-only on ad_accounts), else directly (tests, local). */
  async function writeAccount(req: any, action: 'account_create' | 'account_update', id: string | null): Promise<AccountWrite> {
    const c = caller(req);
    if (deps.invokeAccount) {
      let out: any;
      try { out = await deps.invokeAccount(c.token, action, id, req.body); } catch { console.error('ads account invoke failed'); throw new HttpError(502, 'ACCOUNT_NOT_SAVED', 'The account was not saved. Try again.'); }
      if (out?.ok === true && out.account) return { ok: true, account: out.account, created: action === 'account_create' };
      const status = HTTP_BY_CODE[String(out?.code)];
      if (!status) throw new HttpError(502, 'ACCOUNT_NOT_SAVED', 'The account was not saved. Try again.');
      throw new HttpError(status, status === 403 ? 'FORBIDDEN' : String(out.code), String(out.message ?? 'The account was not saved.').slice(0, 300));
    }
    const db = needDb(deps);
    const who: Actor = { actor: c.id, actor_type: 'user' };
    return action === 'account_create' ? createAccount(db, who, deps.secretNames ?? {}, req.body) : updateAccount(db, who, id!, req.body);
  }
  const answer = (res: any, out: AccountWrite, okStatus: number) => {
    if (!out.ok) throw new HttpError(out.status, out.code, out.message);
    res.status(okStatus).json({ data: out.account });
  };

  r.post('/accounts', auth, adminOnly, route(async (req, res) => { answer(res, await writeAccount(req, 'account_create', null), 201); }));

  r.patch('/accounts/:id', auth, adminOnly, route(async (req, res) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id)) throw new HttpError(404, 'NOT_FOUND', 'No such account');
    answer(res, await writeAccount(req, 'account_update', id.toLowerCase()), 200);
  }));

  r.get('/flags', auth, route(async (_req, res) => { res.json({ data: await readFlags(needDb(deps)) }); }));

  r.put('/flags/:key', auth, adminOnly, route(async (req, res) => {
    const db = needDb(deps);
    const key = String(req.params.key);
    const v = req.body?.value;
    const chk = checkFlag(key, v);
    if (!chk.ok) throw new HttpError(chk.status, chk.code, chk.message);
    const c = caller(req);
    await rememberCaller(db, c);
    if (deps.invokeSetFlag) {
      // H3: the API's database role cannot write ad_flags. The kill Lambda checks the admin token again and writes flag and audit row.
      let out: any;
      try { out = await deps.invokeSetFlag(c.token, key, chk.value); } catch { console.error('ads set_flag invoke failed'); throw new HttpError(502, 'FLAG_NOT_SET', 'The flag was not changed. Try again.'); }
      if (out?.ok !== true) throw new HttpError(out?.code === 'FORBIDDEN' || out?.code === 'UNAUTHORIZED' ? 403 : 502, out?.code === 'FORBIDDEN' || out?.code === 'UNAUTHORIZED' ? 'FORBIDDEN' : 'FLAG_NOT_SET', 'The flag was not changed.');
    } else await setFlag(db, key, chk.value, { actor: c.id, actor_type: 'user' }); // local runs and tests: no Lambda to call
    res.json({ data: await readFlags(db) });
  }));

  r.get('/spend', auth, route(async (_req, res) => {
    const db = needDb(deps);
    const month = monthOf(now());
    const live = "kind IN ('reserve', 'settle') AND COALESCE(tag, '') <> 'sandbox'";
    const total = Number((await db.query(`SELECT COALESCE(SUM(cents), 0)::text AS t FROM ad_spend WHERE month = $1 AND ${live}`, [month])).rows[0].t);
    const accounts = (await db.query(
      `SELECT a.id, a.display_name, a.platform_account_id, a.monthly_cap_cents, COALESCE(SUM(s.cents), 0)::text AS cents FROM ad_accounts a
       LEFT JOIN ad_spend s ON s.account_id = a.id AND s.month = $1 AND s.kind IN ('reserve', 'settle') AND COALESCE(s.tag, '') <> 'sandbox'
       GROUP BY a.id, a.display_name, a.platform_account_id, a.monthly_cap_cents ORDER BY a.platform_account_id`, [month])).rows;
    const plans = (await db.query(
      `SELECT p.id, p.name, p.max_total_cents, SUM(s.cents)::text AS cents FROM ad_plans p
       JOIN ad_spend s ON s.plan_id = p.id AND s.month = $1 AND s.kind IN ('reserve', 'settle') AND COALESCE(s.tag, '') <> 'sandbox'
       GROUP BY p.id, p.name, p.max_total_cents ORDER BY p.name`, [month])).rows;
    const flags = await readFlags(db);
    res.json({
      data: {
        month, total_cents: total, cap_cents: flags.monthly_cap_cents,
        accounts: accounts.map((a: any) => ({ account_id: a.id, name: a.display_name || a.platform_account_id, cents: Number(a.cents), cap_cents: a.monthly_cap_cents === null ? null : Number(a.monthly_cap_cents) })),
        plans: plans.map((p: any) => ({ plan_id: p.id, name: p.name, cents: Number(p.cents), max_total_cents: Number(p.max_total_cents) })),
      },
    });
  }));

  r.post('/kill', auth, adminOnly, route(async (req, res) => {
    const db = needDb(deps);
    if (req.body?.confirm !== true) throw new HttpError(400, 'BAD_REQUEST', 'Send { "confirm": true }');
    if (!deps.invokeKill) throw new HttpError(503, 'NOT_CONFIGURED', 'The kill switch is not connected. Use the owner command.');
    const c = caller(req);
    const who: Actor = { actor: c.id, actor_type: 'user' };
    // Best effort: a pause must never wait on a note.
    await note(db, who, 'kill_requested', undefined, {}).catch(() => undefined);
    let out: any;
    try {
      out = await deps.invokeKill(c.token, `portal kill by ${c.id}`);
    } catch {
      console.error('ads kill invoke failed');
      throw new HttpError(502, 'KILL_NOT_REACHED', 'The kill switch did not answer. Ads may still be running. Use the owner command.');
    }
    if (out && out.ok === false && (out.code === 'FORBIDDEN' || out.code === 'UNAUTHORIZED')) throw new HttpError(403, 'FORBIDDEN', 'Only an admin can do this');
    const accounts: any[] = Array.isArray(out?.accounts) ? out.accounts : [];
    res.json({
      data: {
        paused: accounts.reduce((n, a) => n + (Number(a.paused) || 0), 0),
        failed: accounts.filter((a) => a.outcome !== 'paused').map((a) => ({ account_id: String(a.account_id), reason: String(a.outcome ?? 'failed') })),
        flag_written: out?.flag?.written !== false, needs_auth: Array.isArray(out?.needs_auth) ? out.needs_auth : [], plans_killed: Number(out?.plans_killed) || 0,
      },
    });
  }));

  return r;
}
