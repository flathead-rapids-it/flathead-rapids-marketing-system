// Going live. Two steps, two different people, one record between them.
//  1. requestGoLive (called by the API): a user who is NOT the creator types the plan's short id. A 'go_live' audit note is
//     written with the plan hash and the geo resolution hash. The plan moves created_paused -> live_requested.
//  2. runGoLive (the executor job): re-checks everything, reads the platform back, reserves the worst case of money,
//     then activates each unit. Any failure pauses every object of the plan; the reserve is released only once that is confirmed.
// Editing the plan changes its hash, which voids the record (onPlanEdited also pauses a running ad at once).
import { AdsError, classifyUnknown, planShortId } from '@frys/ads-core';
import { flagIsOn, type Actor, type Q } from '../core/repo.js';
import { pausePlanRefs, type PauseReport } from '../core/killswitch-logic.js';
import { hasRealSandbox } from '../core/sandbox.js';
import { monthOf, reserveSpend, settleSpend } from '../core/spend.js';
import { verifyUnits, type JobResult } from './create.js';
import { SYSTEM, type ExecutorDeps, type JobQueue } from './deps.js';
import { AuditFailedError, openSession, type Session } from './guard.js';
import { enqueueJob } from './jobs.js';
import { loadPlan, note, planHash } from './plans.js';
import { assertPreconditions } from './preconditions.js';
import { transition } from './state.js';

const refuse = (code: string, message: string) => new AdsError('refused', message, { code });

async function latestNote(q: Q, planId: string, action: string): Promise<{ id: string; actor: string; detail: any } | null> {
  const { rows } = await q.query("SELECT id, actor, detail FROM ad_audit WHERE plan_id = $1 AND action = $2 AND phase = 'note' ORDER BY at DESC, id DESC LIMIT 1", [planId, action]);
  return rows[0] ?? null;
}

export interface GoLiveRequest { plan_id: string; user: { id: string }; typed_short_id: string }

export async function requestGoLive(deps: { db: import('../core/repo.js').QTx }, queue: JobQueue, req: GoLiveRequest): Promise<{ audit_id: string; job_id: string }> {
  const rec = await loadPlan(deps.db, req.plan_id);
  if (!rec) throw refuse('not_found', 'no such plan');
  if (rec.status !== 'created_paused') throw refuse('wrong_state', `plan is ${rec.status}; only a created_paused plan can go live`);
  if (req.user.id === rec.created_by) throw refuse('self_go_live', 'the person who made the plan cannot press Go live');
  if (!rec.approved_by) throw refuse('not_approved', 'plan was never approved');
  if (req.typed_short_id.trim().toLowerCase() !== planShortId(rec.plan.id)) throw refuse('short_id', 'the typed id does not match this plan');
  const created = await latestNote(deps.db, rec.plan.id, 'created_paused');
  if (!created?.detail?.resolution_hash) throw refuse('no_read_back', 'the plan has no checked read-back record');
  const who: Actor = { actor: req.user.id, actor_type: 'user' };
  // Review M7: the record and the state change are one transaction. If the plan moved first, the record is rolled back
  // and no orphan record is left for a later request to pick up.
  const auditId = await deps.db.transaction(async (tx) => {
    const id = await note(tx, who, 'go_live', rec.plan.id, { plan_hash: planHash(rec.plan), resolution_hash: created.detail.resolution_hash, version: rec.plan.version, short_id: planShortId(rec.plan.id) }, rec.plan.platform);
    if (!(await transition(tx, rec.plan.id, 'created_paused', 'live_requested', { went_live_by: req.user.id, last_error: null }))) throw refuse('wrong_state', 'plan moved while going live');
    return id;
  });
  const job = await enqueueJob(deps.db, queue, { plan_id: rec.plan.id, job_type: 'go_live', idempotency_key: `go_live:${rec.plan.id}:${rec.plan.version}:${auditId}` });
  return { audit_id: auditId, job_id: job.id };
}

export async function runGoLive(deps: ExecutorDeps, planId: string): Promise<JobResult> {
  const rec = await loadPlan(deps.db, planId);
  if (!rec) return { state: 'failed', error: 'no such plan' };
  if (rec.status === 'live') return { state: 'done' };
  if (rec.status !== 'live_requested') return { state: 'failed', error: `plan is ${rec.status}, not live_requested` };

  let session: Session | undefined;
  let reserved = false;
  let activated = 0;
  const month = monthOf(deps.now());
  try {
    const { hardStop, days } = await assertPreconditions(deps, rec);
    const record = await latestNote(deps.db, planId, 'go_live');
    if (!record) throw refuse('no_go_live_record', 'there is no go-live record');
    if (record.detail?.plan_hash !== planHash(rec.plan)) throw refuse('go_live_voided', 'the plan changed after the go-live record');
    if (!rec.went_live_by || record.actor !== rec.went_live_by) throw refuse('go_live_actor', 'the go-live record is not from the person who asked');
    if (record.actor === rec.created_by) throw refuse('self_go_live', 'the creator cannot take a plan live');
    // One record, one go-live: after a pause a person must press Go live again.
    if ((await deps.db.query("SELECT 1 FROM ad_audit WHERE plan_id = $1 AND action = 'live' AND detail->>'go_live_id' = $2 LIMIT 1", [planId, record.id])).rows.length) throw refuse('go_live_used', 'this go-live record was already used; ask to go live again');
    // Checked here as well as in the guard, so no money is reserved for a plan that may not go live.
    if (deps.env.ADS_LIVE_ALLOWED !== 'true' || !(await flagIsOn(deps.db, 'live_allowed'))) throw new AdsError('disabled', 'live_allowed is off', { code: 'disabled' });

    const adapter = deps.adapters.get(rec.plan.platform)!;
    session = openSession(deps, rec.account, SYSTEM, await deps.credentials(rec.account, 'write'));
    const resolved = await adapter.resolve(hardStop.geo, session.ctx());
    if (resolved.resolution_hash !== record.detail.resolution_hash) throw refuse('resolution_changed', 'the platform now resolves the places differently from what the person saw');
    const units = await adapter.findByName(hardStop, session.ctx());
    const problems = await verifyUnits(adapter, session, hardStop, resolved, units);
    if (problems.length) throw refuse('read_back_mismatch', `the platform does not match the plan: ${problems.join(' | ')}`);

    const cost = adapter.describeCost(hardStop, resolved);
    await reserveSpend(deps.db, {
      plan_id: planId, account_id: rec.account.id, env: rec.account.env, real_sandbox: hasRealSandbox(adapter), month, worst_case_cents: cost.worst_case_total_cents, max_total_cents: rec.plan.max_total_cents,
      flight_days: days, account_monthly_cap_cents: rec.account.monthly_cap_cents, account_daily_cap_cents: rec.account.daily_cap_cents,
    });
    reserved = true;

    for (const ad of units) {
      await adapter.activate(ad, { ...session.ctx(), goLiveAuditId: record.id });
      activated++;
      await deps.db.query("UPDATE ad_platform_refs SET state = 'active', updated_at = NOW() WHERE plan_id = $1 AND unit_key = $2", [planId, ad.unit_key]);
    }
    // Review M4: read one unit back before the plan is marked live. If the hourly check paused it meanwhile, nothing is ACTIVE.
    const seen = await adapter.readBack(units[0]!, session.ctx());
    if (!seen.statuses.some((x) => x.status === 'active')) throw refuse('activation_not_confirmed', 'the platform shows no active object after activation');
    await note(deps.db, SYSTEM, 'live', planId, { units: units.length, reserved_cents: cost.worst_case_total_cents, go_live_id: record.id }, rec.plan.platform);
    await session.close();
    session = undefined;
    if (!(await transition(deps.db, planId, 'live_requested', 'live', { last_error: null }))) return { state: 'failed', error: 'plan moved while activating' };
    return { state: 'done' };
  } catch (e) {
    return failGoLive(deps, rec, e, session, reserved, activated, month);
  }
}

async function failGoLive(deps: ExecutorDeps, rec: NonNullable<Awaited<ReturnType<typeof loadPlan>>>, e: unknown, session: Session | undefined, reserved: boolean, activated: number, month: string): Promise<JobResult> {
  const planId = rec.plan.id;
  const c = classifyUnknown(e);
  const message = c.message.slice(0, 900);
  let auditBroken = e instanceof AuditFailedError;
  try { await session?.close(e); } catch (a) { auditBroken ||= a instanceof AuditFailedError; }
  // Review H2: once the money is reserved, an activate call may have landed even if it threw (a timeout, or Meta's two-step
  // activate). So every ref of the plan is paused through the kill path (no flags, no throttle), whatever `activated` says.
  // The reserve is released only when the pause is confirmed. If not, the plan goes to 'failed' (not back to created_paused),
  // the reserve stays, and the hourly platform check pauses any ACTIVE object of a plan that is not live.
  let pausedOk = true;
  if (reserved || activated > 0) pausedOk = (await pausePlanRefs(deps, rec.account, planId, SYSTEM).catch(() => null))?.ok ?? false;
  if (reserved && pausedOk) await settleSpend(deps.db, { plan_id: planId, account_id: rec.account.id, env: rec.account.env, month, actual_cents: 0 }).catch(() => undefined);
  if (c.kind === 'auth') await deps.db.query("UPDATE ad_accounts SET status = 'needs_auth', updated_at = NOW() WHERE id = $1", [rec.account.id]);
  const to = auditBroken ? 'failed_audit' : activated > 0 || !pausedOk ? 'failed' : 'created_paused';
  const lastError = pausedOk ? message : `${message} | pause not confirmed, reserve kept; the platform check will retry`.slice(0, 1000);
  await transition(deps.db, planId, 'live_requested', to, { last_error: lastError }).catch(() => false);
  await note(deps.db, SYSTEM, 'go_live_failed', planId, { kind: c.kind, message, activated, paused_again: pausedOk, reserve_kept: reserved && !pausedOk }, rec.plan.platform).catch(() => undefined);
  return { state: 'failed', error: message };
}

/** The pause job: a person pressed Pause on one plan. Works whatever the flags say. */
export async function runPause(deps: ExecutorDeps, planId: string): Promise<JobResult> {
  const rec = await loadPlan(deps.db, planId);
  if (!rec) return { state: 'failed', error: 'no such plan' };
  const r = await pausePlanRefs(deps, rec.account, planId, SYSTEM);
  if (!r.ok) return { state: 'failed', error: r.error?.message ?? `could not pause ${r.failed.length} objects` };
  if (rec.status === 'live' || rec.status === 'live_requested') await transition(deps.db, planId, rec.status, 'paused', { last_error: null });
  return { state: 'done' };
}

/** Call after ANY edit to a plan that is live or waiting to go live: the record is void, so the ad is paused now. */
export async function onPlanEdited(deps: ExecutorDeps, planId: string, who: Actor): Promise<PauseReport | null> {
  const rec = await loadPlan(deps.db, planId);
  if (!rec || (rec.status !== 'live' && rec.status !== 'live_requested')) return null;
  const r = await pausePlanRefs(deps, rec.account, planId, who);
  await note(deps.db, who, 'go_live_void', planId, { paused_ok: r.ok }, rec.plan.platform);
  if (r.ok) await transition(deps.db, planId, rec.status, 'paused', { last_error: 'plan edited: go-live record void' });
  return r;
}
