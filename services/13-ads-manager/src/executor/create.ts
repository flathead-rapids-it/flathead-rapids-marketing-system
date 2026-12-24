// The create job: resolve -> checks -> create PAUSED objects -> read back -> compare -> created_paused.
// Nothing here can make an object ACTIVE. Every platform call goes through the guard in guard.ts.
import {
  AdsError, AdsPartialCreateError, classifyUnknown, compareStored, idempotencyKey,
  type AdPlan, type AdsAdapter, type CreatedAd, type PlatformRef, type ResolvedGeo,
} from '@frys/ads-core';
import { pausePlanRefs } from '../core/killswitch-logic.js';
import { recordPlatformRef } from '../core/repo.js';
import type { ExecutorDeps } from './deps.js';
import { SYSTEM } from './deps.js';
import { checkCreativesUploadable, uploadCreatives } from './creatives.js';
import { AuditFailedError, openSession, type Session } from './guard.js';
import { loadPlan, note, planHash, type PlanRecord } from './plans.js';
import { assertPreconditions } from './preconditions.js';
import { transition, type PlanState } from './state.js';

export interface JobResult { state: 'done' | 'retry' | 'failed'; error?: string; retry_after_s?: number }

/** Errors where the request may have landed or may be tried again: look the objects up by name first. */
const recoverable = (e: unknown): boolean => {
  if (e instanceof AdsPartialCreateError) return e.cause_kind === 'unknown' || e.cause_kind === 'transient';
  return e instanceof AdsError && (e.kind === 'unknown' || e.kind === 'transient');
};

export async function recordRefs(deps: ExecutorDeps, planId: string, refs: PlatformRef[]): Promise<void> {
  for (const r of refs) {
    // A cleaned-up YouTube video: mark its row deleted so no retry reuses the id and no pause counts it (review M5).
    if (r.ref_type === 'creative' && /\(deleted\)$/.test(r.name)) {
      await deps.db.query("UPDATE ad_platform_refs SET state = 'deleted', name = $1, updated_at = NOW() WHERE plan_id = $2 AND platform = $3 AND ref_type = 'creative' AND platform_id = $4", [r.name, planId, r.platform, r.platform_id]);
      continue;
    }
    await recordPlatformRef(deps.db, { plan_id: planId, platform: r.platform, ref_type: r.ref_type, platform_id: r.platform_id, unit_key: r.unit_key, name: r.name, state: r.status });
  }
}

/** Read every unit back and compare with what we asked for. Returns one line per problem (empty = all match). */
export async function verifyUnits(adapter: AdsAdapter, session: Session, plan: AdPlan, resolved: ResolvedGeo, units: CreatedAd[]): Promise<string[]> {
  const problems: string[] = [];
  const want = adapter.supports(plan).fan_out_count;
  if (units.length !== want) problems.push(`expected ${want} platform units, found ${units.length}`);
  for (const ad of units) {
    const stored = await adapter.readBack(ad, session.ctx());
    const d = compareStored(ad, resolved, stored, plan);
    if (!d.match) problems.push(`unit ${ad.unit_key}: ${[
      d.missing.length ? `missing ${d.missing.join(',')}` : '', d.unexpected.length ? `unexpected ${d.unexpected.join(',')}` : '',
      d.presence_mismatch ? 'audience presence differs' : '', d.languages_mismatch ? 'languages differ' : '',
      d.special_ad_categories_mismatch ? 'special ad categories differ' : '', d.not_paused.length ? `not paused ${d.not_paused.join(',')}` : '',
    ].filter(Boolean).join('; ')}`);
    if (stored.budget_cents !== undefined && stored.budget_cents !== ad.budget_cents) problems.push(`unit ${ad.unit_key}: stored budget ${stored.budget_cents} is not ${ad.budget_cents}`);
  }
  return problems;
}

async function createWithRecovery(deps: ExecutorDeps, adapter: AdsAdapter, session: Session, plan: AdPlan, resolved: ResolvedGeo): Promise<CreatedAd[]> {
  const ctx = session.ctx({
    idempotencyKey: (unit: string) => idempotencyKey(plan, unit),
    onRef: (ref: PlatformRef) => recordRefs(deps, plan.id, [ref]),
  });
  try {
    return await adapter.create(plan, resolved, ctx);
  } catch (e) {
    if (e instanceof AdsPartialCreateError) await recordRefs(deps, plan.id, e.refs);
    if (!recoverable(e)) throw e;
    // The request may have landed. Look for our objects by name BEFORE anything is tried again.
    const found = await adapter.findByName(plan, session.ctx());
    for (const f of found) await recordRefs(deps, plan.id, f.refs);
    if (found.length === adapter.supports(plan).fan_out_count) return found;
    return adapter.create(plan, resolved, ctx); // replay: the adapter resumes by name, no duplicates
  }
}

async function refCount(deps: ExecutorDeps, planId: string): Promise<number> {
  const { rows } = await deps.db.query('SELECT COUNT(*)::text AS n FROM ad_platform_refs WHERE plan_id = $1', [planId]);
  return Number(rows[0].n);
}

export async function runCreate(deps: ExecutorDeps, planId: string): Promise<JobResult> {
  const rec = await loadPlan(deps.db, planId);
  if (!rec) return { state: 'failed', error: 'no such plan' };
  if (rec.status === 'created_paused') return { state: 'done' };
  if (rec.status === 'approved') {
    if (!(await transition(deps.db, planId, 'approved', 'creating', { last_error: null }))) return { state: 'failed', error: 'plan moved while starting' };
  } else if (rec.status !== 'creating') {
    return { state: 'failed', error: `plan is ${rec.status}, not approved` };
  }

  let session: Session | undefined;
  try {
    const { hardStop } = await assertPreconditions(deps, rec);
    const adapter = deps.adapters.get(rec.plan.platform)!;
    const willUpload = await checkCreativesUploadable(deps, adapter, hardStop, rec.account); // refuses before any platform call
    const credentials = await deps.credentials(rec.account, 'write');
    session = openSession(deps, rec.account, SYSTEM, credentials);
    const resolved = await adapter.resolve(hardStop.geo, session.ctx());
    const cost = adapter.describeCost(hardStop, resolved);
    if (cost.worst_case_total_cents > hardStop.max_total_cents) throw new AdsError('refused', `worst case ${cost.worst_case_total_cents} cents is over max_total_cents ${hardStop.max_total_cents}`, { code: 'over_max_total' });
    const report = await adapter.validate(hardStop, resolved, session.ctx());
    if (!report.ok) throw new AdsError('refused', `platform check failed: ${report.issues.filter((i) => i.severity === 'error').map((i) => i.code).join(', ')}`, { code: 'validate' });

    const units = await createWithRecovery(deps, adapter, session, hardStop, resolved);
    const problems = await verifyUnits(adapter, session, hardStop, resolved, units);
    if (problems.length) throw new AdsError('refused', `read-back does not match the plan (objects are paused again now): ${problems.join(' | ')}`, { code: 'read_back_mismatch' });

    const uploaded = willUpload ? await uploadCreatives(deps, adapter, session, hardStop, credentials, (id, refs) => recordRefs(deps, id, refs)) : [];
    await note(deps.db, SYSTEM, 'created_paused', planId, { resolution_hash: resolved.resolution_hash, plan_hash: planHash(rec.plan), units: units.map((u) => u.unit_key), creatives: uploaded.length, cost_cents: cost.worst_case_total_cents }, rec.plan.platform);
    await session.close();
    session = undefined;
    if (!(await transition(deps.db, planId, 'creating', 'created_paused', { last_error: null }))) return { state: 'failed', error: 'plan moved before it could be marked created_paused' };
    return { state: 'done' };
  } catch (e) {
    return failCreate(deps, rec, e, session);
  }
}

async function failCreate(deps: ExecutorDeps, rec: PlanRecord, e: unknown, session?: Session): Promise<JobResult> {
  const planId = rec.plan.id;
  const c = classifyUnknown(e);
  const message = c.message.slice(0, 900);
  let auditBroken = e instanceof AuditFailedError;
  try { await session?.close(e); } catch (a) { auditBroken ||= a instanceof AuditFailedError; }
  if (auditBroken) {
    await transition(deps.db, planId, 'creating', 'failed_audit', { last_error: message }).catch(() => false);
    return { state: 'failed', error: `failed_audit: ${message}` };
  }
  const made = await refCount(deps, planId);
  let lastError = message;
  const to = async (s: PlanState) => { await transition(deps.db, planId, 'creating', s, { last_error: lastError }); };
  if (c.kind === 'rate') return { state: 'retry', error: message, retry_after_s: c.retryAfterS ?? 60 }; // stays 'creating'
  if (c.kind === 'disabled' && made === 0) { await to('approved'); return { state: 'failed', error: message }; }
  if (c.kind === 'auth') await deps.db.query("UPDATE ad_accounts SET status = 'needs_auth', updated_at = NOW() WHERE id = $1", [rec.account.id]);
  // Review H1: any object that exists is paused first, through the kill path, because the platform may have made it ACTIVE
  // (a default, or a found object someone activated). The result goes in the note; a failed pause is left to the hourly truth check.
  let pausedAll: boolean | null = null;
  if (made > 0) {
    pausedAll = (await pausePlanRefs(deps, rec.account, planId, SYSTEM).catch(() => null))?.ok ?? false;
    if (!pausedAll) lastError = `${message} | could not confirm that the objects are paused; the platform check will retry`.slice(0, 1000);
  }
  await to('failed');
  await note(deps.db, SYSTEM, 'create_failed', planId, { kind: c.kind, message, refs_made: made, paused_all: pausedAll }, rec.plan.platform);
  return { state: 'failed', error: message };
}
