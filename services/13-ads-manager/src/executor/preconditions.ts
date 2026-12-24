// Hard preconditions. They run before the first platform call of a create AND again before an activation.
// Each one throws AdsError('refused', code). A plan that fails one never reaches a platform.
import { AdsError, flightDays, validatePlan, type AdPlan } from '@frys/ads-core';
import type { ExecutorDeps } from './deps.js';
import { hardStopPlan, type PlanRecord } from './plans.js';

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

  // Consent: a thrown error counts as "not checked", which refuses.
  let consent: { ok: boolean; reason?: string };
  try { consent = await deps.consent(plan); } catch { throw refuse('consent_unchecked', 'consent could not be checked'); }
  if (!consent.ok) throw refuse('consent', `consent check failed${consent.reason ? `: ${consent.reason}` : ''}`);

  if (account.status !== 'active') throw refuse('account_not_active', `account is ${account.status}`);
  if (!deps.adapters.get(plan.platform)) throw refuse('no_adapter', `no adapter for ${plan.platform}`);

  // Hard stop at the platform: lifetime budget and an end date that is still ahead.
  if (Date.parse(plan.schedule.end_at) <= deps.now().getTime()) throw refuse('ended', 'the plan end date has passed');
  const days = flightDays(plan);
  const hardStop = hardStopPlan(plan, days);
  if (hardStop.budget.amount_cents > plan.max_total_cents) throw refuse('over_max_total', `lifetime budget ${hardStop.budget.amount_cents} cents is over max_total_cents ${plan.max_total_cents}`);
  return { hardStop, days };
}
