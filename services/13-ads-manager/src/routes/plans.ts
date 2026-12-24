// Plan routes (slice R1). The portal contract is in .review/ads-C2-handover.md. Every rule the UI only shows is enforced here:
//   GET    /plans?platform=&status=&objective=    list                       staff
//   GET    /plans/:id                              detail                     staff
//   POST   /plans                                  new empty draft            staff
//   PATCH  /plans/:id                              edit (draft only)          staff
//   POST   /plans/:id/approve                      draft -> approved          staff, NOT the creator
//   POST   /plans/:id/create                       queue "create PAUSED"      staff
//   POST   /plans/:id/go-live  {confirm}           queue go-live              ADMIN, NOT the creator or an editor, typed short id
//   POST   /plans/:id/pause | /end | /reopen       pause job, paused->ended, back to draft
//   POST   /plans/:id/readback                     the read-back recorded when the plan was created
// All the state changes go through executor/state.ts and executor/golive.ts; nothing here talks to a platform.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { planShortId, validatePlan } from '@frys/ads-core';
import { flagIsOn, type Actor, type Q } from '../core/repo.js';
import { enqueueJob } from '../executor/jobs.js';
import { requestGoLive } from '../executor/golive.js';
import { assertCreativesReady } from '../executor/preconditions.js';
import { note } from '../executor/plans.js';
import { approvePlan, reopenPlan, submitForApproval, transition, type PlanState } from '../executor/state.js';
import type { AdapterRegistry } from '../adapters/index.js';
import { HttpError, NIL_UUID, UUID_RE, adminOnly, asId, caller, minuteKey, needDb, rememberCaller, route, namesFor, type ApiDeps } from './common.js';
import { PLAN_SQL, answeredOf, dbStatusesFor, fetchPlan, parsePatch, planFromRow, presentPlans } from './plan-view.js';

const PLATFORM_FILTER = ['google_ads', 'meta_ads', 'tiktok_ads', 'x_ads', 'amazon_ads'];

export function createPlansRouter(deps: ApiDeps & { adapters: AdapterRegistry }, auth: express.RequestHandler): express.Router {
  const r = express.Router();
  const now = () => (deps.now ?? (() => new Date()))();
  const actor = (req: any): Actor => ({ actor: caller(req).id, actor_type: 'user' });

  /** Loads a plan or answers 404. */
  async function load(db: Q, idParam: unknown): Promise<any> {
    const row = await fetchPlan(db, asId(idParam));
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'No such plan');
    return row;
  }
  /** M2: the person who edited a plan (any row in ad_plan_versions) must not approve it or press Go live on it. */
  async function hasEdited(db: Q, planId: string, personId: string): Promise<boolean> {
    return (await db.query('SELECT 1 FROM ad_plan_versions WHERE plan_id = $1 AND changed_by = $2 LIMIT 1', [planId, personId])).rows.length > 0;
  }
  async function one(db: Q, id: string): Promise<any> { return (await presentPlans(db, [await load(db, id)]))[0]; }

  /** Problems that stop a plan from being approved or created. */
  function problems(row: any): Array<{ code: string; message: string; field?: string }> {
    const issues = validatePlan(planFromRow(row)) as Array<{ code: string; message: string; field?: string }>;
    if (!answeredOf(typeof row.creative === 'string' ? JSON.parse(row.creative) : row.creative)) issues.push({ code: 'special_ad_categories_unanswered', message: 'Answer the special ad categories question (none is an answer)', field: 'special_ad_categories' });
    if (row.account_id === NIL_UUID) issues.push({ code: 'no_account', message: 'Choose an account', field: 'account_id' });
    return issues;
  }

  r.get('/plans', auth, route(async (req, res) => {
    const db = needDb(deps);
    const where: string[] = [];
    const args: unknown[] = [];
    const { platform, status, objective } = req.query as Record<string, unknown>;
    if (platform !== undefined) {
      if (typeof platform !== 'string' || !PLATFORM_FILTER.includes(platform)) throw new HttpError(400, 'BAD_REQUEST', 'unknown platform');
      args.push(platform); where.push(`p.platform = $${args.length}`);
    }
    if (status !== undefined) {
      const list = typeof status === 'string' ? dbStatusesFor(status) : null;
      if (!list) throw new HttpError(400, 'BAD_REQUEST', 'unknown status');
      args.push(list); where.push(`p.status = ANY($${args.length}::text[])`);
    }
    if (objective !== undefined) {
      if (typeof objective !== 'string' || !UUID_RE.test(objective)) throw new HttpError(400, 'BAD_REQUEST', 'objective must be an id');
      args.push(objective.toLowerCase()); where.push(`p.objective_id = $${args.length}`);
    }
    const rows = (await db.query(`${PLAN_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.updated_at DESC LIMIT 500`, args)).rows;
    res.json({ data: await presentPlans(db, rows) });
  }));

  r.get('/plans/:id', auth, route(async (req, res) => {
    const db = needDb(deps);
    const row = await load(db, req.params.id);
    const [plan] = await presentPlans(db, [row]);
    const refs = (await db.query('SELECT id, ref_type, platform_id, unit_key, name, state FROM ad_platform_refs WHERE plan_id = $1 ORDER BY created_at', [row.id])).rows;
    const auditRows = (await db.query('SELECT id, at, actor, action, phase, result FROM ad_audit WHERE plan_id = $1 ORDER BY at DESC, id DESC LIMIT 200', [row.id])).rows;
    const names = await namesFor(db, auditRows.map((a: any) => a.actor));
    const audit = auditRows.map((a: any) => ({ ...a, actor: names.get(a.actor) ?? a.actor }));
    let cost = null;
    try {
      const c = deps.adapters.get(row.platform)?.describeCost(planFromRow(row));
      if (c) cost = { worst_case_total_cents: c.worst_case_total_cents, fan_out_count: c.fan_out_count, warnings: c.warnings };
    } catch { /* an incomplete draft has no cost yet: the page uses its own estimate */ }
    res.json({ data: { plan, refs, audit, readback: await recordedReadBack(db, row.id, refs, row.status), cost } });
  }));

  r.post('/plans', auth, route(async (req, res) => {
    const db = needDb(deps);
    const c = caller(req);
    await rememberCaller(db, c);
    const acct = (await db.query("SELECT id, platform FROM ad_accounts WHERE status <> 'disabled' ORDER BY platform, platform_account_id LIMIT 1")).rows[0];
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO ad_plans (id, platform, account_id, name, status, objective_type, geo, schedule, budget, max_total_cents, creative, created_by)
         VALUES ($1, $2, $3, '', 'draft', 'traffic', $4::jsonb, $5::jsonb, $6::jsonb, 0, $7::jsonb, $8)`,
        [id, acct?.platform ?? 'meta_ads', acct?.id ?? NIL_UUID, JSON.stringify({ version: 1, rules: [], audience_presence: 'people_in_area' }),
          JSON.stringify({ start_at: '', end_at: '' }), JSON.stringify({ kind: 'lifetime', amount_cents: 0 }),
          JSON.stringify({ asset_variant_ids: [], caption: '', landing_url: '', special_ad_answered: false }), c.id],
      );
      await note(tx, actor(req), 'plan_created', id, {});
    });
    res.status(201).json({ data: await one(db, id) });
  }));

  r.patch('/plans/:id', auth, route(async (req, res) => {
    const db = needDb(deps);
    const patch = parsePatch(req.body);
    const row = await load(db, req.params.id);
    if (row.status !== 'draft') throw new HttpError(409, 'NOT_DRAFT', 'Only a draft can be edited. Use "Edit (back to draft)" first.');
    const sets: string[] = [];
    const args: unknown[] = [row.id];
    const set = (col: string, val: unknown, cast = '') => { args.push(val); sets.push(`${col} = $${args.length}${cast}`); };
    if (patch.account_id !== undefined) {
      const a = (await db.query("SELECT id, platform FROM ad_accounts WHERE id = $1 AND status <> 'disabled'", [patch.account_id])).rows[0];
      if (!a) throw new HttpError(400, 'BAD_REQUEST', 'No such account');
      set('account_id', a.id); set('platform', a.platform);
    } else if (patch.platform !== undefined) set('platform', patch.platform);
    if (patch.name !== undefined) set('name', patch.name);
    if (patch.channels !== undefined) set('channels', JSON.stringify(patch.channels), '::jsonb');
    if (patch.objective_id !== undefined) set('objective_id', patch.objective_id);
    if (patch.master_creative_id !== undefined) set('master_creative_id', patch.master_creative_id);
    if (patch.objective_type !== undefined) set('objective_type', patch.objective_type);
    if (patch.geo !== undefined) set('geo', JSON.stringify(patch.geo), '::jsonb');
    if (patch.special_ad_categories !== undefined) set('special_ad_categories', JSON.stringify(patch.special_ad_categories), '::jsonb');
    if (patch.schedule !== undefined) set('schedule', JSON.stringify(patch.schedule), '::jsonb');
    if (patch.budget !== undefined) set('budget', JSON.stringify(patch.budget), '::jsonb');
    if (patch.max_total_cents !== undefined) set('max_total_cents', patch.max_total_cents);
    const oldCreative = typeof row.creative === 'string' ? JSON.parse(row.creative) : row.creative ?? {};
    if (patch.creative !== undefined || patch.special_ad_answered !== undefined || patch.special_ad_categories !== undefined) {
      const answered = patch.special_ad_answered ?? (patch.special_ad_categories !== undefined ? true : answeredOf(oldCreative));
      set('creative', JSON.stringify({ ...oldCreative, ...(patch.creative ?? {}), special_ad_answered: answered }), '::jsonb');
    }
    if (!sets.length) { res.json({ data: await one(db, row.id) }); return; }
    const who = actor(req);
    await rememberCaller(db, caller(req));
    const done = await db.transaction(async (tx) => {
      const up = await tx.query(`UPDATE ad_plans SET ${sets.join(', ')}, version = version + 1, updated_at = NOW() WHERE id = $1 AND status = 'draft' RETURNING *`, args);
      if (!up.rows.length) return false;
      await tx.query('INSERT INTO ad_plan_versions (plan_id, version, snapshot, changed_by) VALUES ($1, $2, $3::jsonb, $4)', [row.id, up.rows[0].version, JSON.stringify(up.rows[0]), who.actor]);
      return true;
    });
    if (!done) throw new HttpError(409, 'NOT_DRAFT', 'The plan changed while you were editing it');
    res.json({ data: await one(db, row.id) });
  }));

  r.post('/plans/:id/approve', auth, route(async (req, res) => {
    const db = needDb(deps);
    const c = caller(req);
    const row = await load(db, req.params.id);
    if (row.status !== 'draft' && row.status !== 'pending_approval') throw new HttpError(409, 'BAD_STATE', 'Only a draft can be approved.');
    if (row.created_by === c.id) throw new HttpError(403, 'SELF_APPROVAL', 'A different person must approve this plan.');
    if (await hasEdited(db, row.id, c.id)) throw new HttpError(403, 'EDITOR_CANNOT_APPROVE', 'You edited this plan, so a different person must approve it.');
    const issues = problems(row);
    if (issues.length) throw new HttpError(400, 'INVALID_PLAN', issues[0].message, { issues });
    // The same creative check the executor runs, so a plan with a missing, stale, unchecked or consent-blocked file cannot be approved.
    await assertCreativesReady({ db }, planFromRow(row).creative.asset_variant_ids);
    const version = typeof req.body?.version === 'number' ? req.body.version : Number(row.version);
    await rememberCaller(db, c);
    await db.transaction(async (tx) => {
      if (row.status === 'draft') await submitForApproval(tx, row.id, actor(req));
      await approvePlan(tx, row.id, { id: c.id }, actor(req), version);
    });
    res.json({ data: await one(db, row.id) });
  }));

  r.post('/plans/:id/create', auth, route(async (req, res) => {
    const db = needDb(deps);
    if (!deps.queue) throw new HttpError(503, 'NOT_CONFIGURED', 'Ads are not enabled');
    const row = await load(db, req.params.id);
    if (row.status !== 'approved') throw new HttpError(409, 'BAD_STATE', 'Only an approved plan can be created at the platform.');
    if (!(await flagIsOn(db, 'ads_enabled'))) throw new HttpError(409, 'ADS_OFF', 'Ads are switched off.');
    const acct = (await db.query('SELECT status FROM ad_accounts WHERE id = $1', [row.account_id])).rows[0];
    if (acct?.status !== 'active') throw new HttpError(409, 'ACCOUNT_NOT_ACTIVE', 'The account is not active.');
    await rememberCaller(db, caller(req));
    await note(db, actor(req), 'create_requested', row.id, { version: Number(row.version) }, row.platform);
    const job = await enqueueJob(db, deps.queue, { plan_id: row.id, job_type: 'create', idempotency_key: `create:${row.id}:${row.version}` });
    res.json({ data: await one(db, row.id), job_id: job.id, queued: !job.send_failed });
  }));

  r.post('/plans/:id/go-live', auth, adminOnly, route(async (req, res) => {
    const db = needDb(deps);
    if (!deps.queue) throw new HttpError(503, 'NOT_CONFIGURED', 'Ads are not enabled');
    const c = caller(req);
    const row = await load(db, req.params.id);
    if (typeof req.body?.confirm !== 'string' || req.body.confirm.trim().toLowerCase() !== planShortId(row.id)) throw new HttpError(400, 'SHORT_ID', 'Type the first 8 characters of the plan id to confirm.');
    if (row.created_by === c.id) throw new HttpError(403, 'SELF_GO_LIVE', 'The person who made the plan cannot press Go live.');
    if (await hasEdited(db, row.id, c.id)) throw new HttpError(403, 'EDITOR_CANNOT_GO_LIVE', 'You edited this plan, so a different person must press Go live.');
    if (!answeredOf(typeof row.creative === 'string' ? JSON.parse(row.creative) : row.creative)) throw new HttpError(409, 'SPECIAL_CATEGORIES_UNANSWERED', 'The special ad categories question is not answered.');
    if (!(await flagIsOn(db, 'ads_enabled'))) throw new HttpError(409, 'ADS_OFF', 'Ads are switched off.');
    if (!(await flagIsOn(db, 'live_allowed'))) throw new HttpError(409, 'LIVE_NOT_ALLOWED', 'Going live is not allowed right now (live_allowed is off).');
    const acct = (await db.query('SELECT status FROM ad_accounts WHERE id = $1', [row.account_id])).rows[0];
    if (acct?.status !== 'active') throw new HttpError(409, 'ACCOUNT_NOT_ACTIVE', 'The account is not active.');
    await rememberCaller(db, c);
    await requestGoLive({ db }, deps.queue, { plan_id: row.id, user: { id: c.id }, typed_short_id: req.body.confirm });
    res.json({ data: await one(db, row.id) });
  }));

  r.post('/plans/:id/pause', auth, route(async (req, res) => {
    const db = needDb(deps);
    if (!deps.queue) throw new HttpError(503, 'NOT_CONFIGURED', 'Ads are not enabled');
    const row = await load(db, req.params.id);
    if (row.status !== 'live' && row.status !== 'live_requested') throw new HttpError(409, 'BAD_STATE', 'Only a live plan can be paused.');
    await rememberCaller(db, caller(req));
    await note(db, actor(req), 'pause_requested', row.id, {}, row.platform);
    const job = await enqueueJob(db, deps.queue, { plan_id: row.id, job_type: 'pause', idempotency_key: minuteKey('pause', row.id, now()) });
    res.json({ data: await one(db, row.id), job_id: job.id, queued: !job.send_failed });
  }));

  r.post('/plans/:id/end', auth, route(async (req, res) => {
    const db = needDb(deps);
    const row = await load(db, req.params.id);
    if (row.status !== 'paused') throw new HttpError(409, 'BAD_STATE', 'Pause the plan first. Only a paused plan can be ended.');
    await rememberCaller(db, caller(req));
    if (!(await transition(db, row.id, 'paused', 'ended', { last_error: null }))) throw new HttpError(409, 'BAD_STATE', 'The plan changed. Reload and try again.');
    await note(db, actor(req), 'plan_ended', row.id, {}, row.platform);
    res.json({ data: await one(db, row.id) });
  }));

  r.post('/plans/:id/reopen', auth, route(async (req, res) => {
    const db = needDb(deps);
    const row = await load(db, req.params.id);
    const from = row.status as PlanState;
    if (!['pending_approval', 'approved', 'created_paused', 'failed', 'failed_audit', 'killed'].includes(from)) throw new HttpError(409, 'BAD_STATE', 'This plan cannot go back to draft from its state.');
    await rememberCaller(db, caller(req));
    await db.transaction(async (tx) => {
      if (from === 'failed' || from === 'failed_audit' || from === 'killed') await reopenPlan(tx, row.id, from, actor(req));
      if (!(await transition(tx, row.id, from === 'failed' || from === 'failed_audit' || from === 'killed' ? 'approved' : from, 'draft', { last_error: null }))) throw new HttpError(409, 'BAD_STATE', 'The plan changed. Reload and try again.');
      // The approval and go-live record belonged to the old version: they are void.
      await tx.query('UPDATE ad_plans SET approved_by = NULL, approved_at = NULL, went_live_by = NULL, went_live_at = NULL, approved_resolution_hash = NULL, version = version + 1, updated_at = NOW() WHERE id = $1', [row.id]);
      await note(tx, actor(req), 'plan_reopened_to_draft', row.id, { from });
    });
    res.json({ data: await one(db, row.id) });
  }));

  // shortcut: the API Lambda has no platform credentials, so this returns the read-back the executor recorded at create time
  // (the create job fails when it does not match). A fresh read from the platform needs a new job type in the executor.
  r.post('/plans/:id/readback', auth, route(async (req, res) => {
    const db = needDb(deps);
    const row = await load(db, req.params.id);
    const refs = (await db.query('SELECT id, ref_type, platform_id, unit_key, name, state FROM ad_platform_refs WHERE plan_id = $1 ORDER BY created_at', [row.id])).rows;
    const out = await recordedReadBack(db, row.id, refs, row.status);
    if (!out) throw new HttpError(409, 'NO_READ_BACK', 'The plan has not been created at the platform yet.');
    res.json({ data: out });
  }));

  return r;
}

async function recordedReadBack(db: Q, planId: string, refs: any[], status: string): Promise<any[] | null> {
  const n = (await db.query("SELECT at, detail FROM ad_audit WHERE plan_id = $1 AND action = 'created_paused' AND phase = 'note' ORDER BY at DESC, id DESC LIMIT 1", [planId])).rows[0];
  if (!n) return null;
  const detail = typeof n.detail === 'string' ? JSON.parse(n.detail) : n.detail ?? {};
  const units: string[] = Array.isArray(detail.units) ? detail.units : [];
  return units.map((key) => {
    const mine = refs.filter((x) => x.unit_key === key);
    // Once the plan is live, 'active' is expected: only a plan that should still be paused is checked.
    const notPaused = ['live', 'live_requested', 'paused', 'ended', 'killed'].includes(status) ? [] : mine.filter((x) => x.state !== 'paused').map((x) => x.platform_id);
    return {
      unit_key: key, name: mine.find((x) => x.name)?.name ?? key, checked_at: n.at,
      match: notPaused.length === 0, missing: [], unexpected: [], presence_mismatch: false, special_ad_categories_mismatch: false, not_paused: notPaused,
    };
  });
}
