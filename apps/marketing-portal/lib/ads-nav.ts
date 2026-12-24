// Small pure helpers for the places outside /ads that mention ad plans: the Today line and the Objectives section.
import type { AdFlags, AdPlanRow } from './ads-api';

export interface AdsTodayLine { kind: 'approval' | 'switched_off'; text: string; href: string; action: string }

/**
 * What Today says about ads, if anything. Nothing when all is calm (no line at all).
 * - A draft with nothing left to fix is waiting for a second person to approve it.
 * - The kill switch (ads_enabled off) means nothing runs; say so, once.
 * Unknown (null) inputs say nothing: a failed load must not look like a warning.
 */
export function adsTodayLines(plans: readonly AdPlanRow[] | null, flags: Pick<AdFlags, 'ads_enabled'> | null, ready: (p: AdPlanRow) => boolean): AdsTodayLine[] {
  const out: AdsTodayLine[] = [];
  if (flags && flags.ads_enabled === false) {
    out.push({ kind: 'switched_off', text: 'Ads are switched off (kill switch). Nothing is running.', href: '/ads/', action: 'Open Ads' });
  }
  const waiting = (plans ?? []).filter((p) => p.status === 'draft' && ready(p)).length;
  if (waiting > 0) {
    out.push({
      kind: 'approval',
      text: `${waiting} ad ${waiting === 1 ? 'plan is' : 'plans are'} waiting for approval.`,
      href: '/ads/?status=draft',
      action: 'Open ad plans',
    });
  }
  return out;
}

/** Plans that belong to one objective, newest change first. */
export function plansForObjective(plans: readonly AdPlanRow[] | null, objectiveId: string): AdPlanRow[] {
  return (plans ?? []).filter((p) => p.objective_id === objectiveId).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
