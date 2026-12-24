// Hard preconditions. They run before the first platform call of a create AND again before an activation.
// Each one throws AdsError('refused', code). A plan that fails one never reaches a platform.
import { AdsError, flightDays, validatePlan, type AdPlan } from '@frys/ads-core';
import type { ExecutorDeps } from './deps.js';
import { hardStopPlan, planHash, type PlanRecord } from './plans.js';

const refuse = (code: string, message: string) => new AdsError('refused', message, { code });

export async function assertPreconditions(deps: ExecutorDeps, rec: PlanRecord): Promise<{ hardStop: AdPlan; days: number }> {
  const { plan, account } = rec;
  const issues = validatePlan(plan);
  if (issues.length) throw refuse('invalid_plan', `plan is invalid: ${issues.map((i) => i.code).join(', ')}`);

  // special_ad_categories: validatePlan proved it is a list of known categories. The executor runs plans with NONE only:
  // housing, credit, employment and political ads limit geo targeting on the platforms and need the owner's decision (D9).
  if (plan.special_ad_categories.length > 0) throw refuse('special_ad_category', `special ad categories (${plan.special_ad_categories.join(', ')}) are not run by the executor`);

  if (!rec.approved_by) throw refuse('not_approved', 'plan was never approved');
  if (rec.approved_by === rec.created_by) throw refuse('self_approval', 'the creator approved their own plan');

  // The plan must be what the approver saw (review M2): an edit after approval stops it until it is approved again.
  if (!rec.approved_plan_hash || rec.approved_plan_hash !== planHash(plan)) throw refuse('plan_changed_since_approval', 'the plan changed after it was approved');

  await assertCreativesReady(deps, plan.creative.asset_variant_ids);

  await assertConsent(deps, plan);

  if (account.status !== 'active') throw refuse('account_not_active', `account is ${account.status}`);
  if (!deps.adapters.get(plan.platform)) throw refuse('no_adapter', `no adapter for ${plan.platform}`);

  // Hard stop at the platform: lifetime budget and an end date that is still ahead.
  if (Date.parse(plan.schedule.end_at) <= deps.now().getTime()) throw refuse('ended', 'the plan end date has passed');
  const days = flightDays(plan);
  const hardStop = hardStopPlan(plan, days);
  if (hardStop.budget.amount_cents > plan.max_total_cents) throw refuse('over_max_total', `lifetime budget ${hardStop.budget.amount_cents} cents is over max_total_cents ${plan.max_total_cents}`);
  return { hardStop, days };
}

/**
 * Every creative variant in the plan must be current, its master's consent must be 'clear', and its file checks must have
 * passed (status 'valid'). Anything else, a missing row, or a database error refuses (fail closed, review H3).
 * Reads creative_masters and creative_variants (Studio tables; the ads database role has SELECT on both).
 */
export async function assertCreativesReady(deps: Pick<ExecutorDeps, 'db'>, variantIds: string[]): Promise<void> {
  for (const id of variantIds) {
    let row: any;
    try {
      row = (await deps.db.query(
        `SELECT v.status, v.stale_reason, v.media_version AS v_media, v.copy_version AS v_copy,
                m.consent_state, m.status AS master_status, m.media_version AS m_media, m.copy_version AS m_copy
           FROM creative_variants v JOIN creative_masters m ON m.id = v.master_id WHERE v.id = $1`, [id])).rows[0];
    } catch { throw refuse('creative_unchecked', 'creative files could not be checked'); }
    if (!row) throw refuse('creative_missing', `creative variant ${id} does not exist`);
    if (row.stale_reason || Number(row.v_media) !== Number(row.m_media) || Number(row.v_copy) !== Number(row.m_copy)) throw refuse('creative_stale', `creative variant ${id} is out of date`);
    if (row.consent_state !== 'clear') throw refuse('creative_consent', `creative variant ${id}: consent is ${row.consent_state}, not clear`);
    if (row.master_status === 'archived') throw refuse('creative_archived', `creative variant ${id} belongs to an archived master`);
    if (row.status !== 'valid') throw refuse('creative_checks', `creative variant ${id}: file checks are ${row.status}, not valid`);
  }
}

/** Consent: a thrown error counts as "not checked", which refuses. Also run again right before a creative upload. */
export async function assertConsent(deps: ExecutorDeps, plan: AdPlan): Promise<void> {
  let consent: { ok: boolean; reason?: string };
  try { consent = await deps.consent(plan); } catch { throw refuse('consent_unchecked', 'consent could not be checked'); }
  if (!consent.ok) throw refuse('consent', `consent check failed${consent.reason ? `: ${consent.reason}` : ''}`);
}
