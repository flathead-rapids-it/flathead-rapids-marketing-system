/**
 * Meta rate-limit policy (Marketing API rate limiting doc, read 2026-12-24).
 *
 * The executor's guard is the single throttle for every GUARDED call. This file holds the numbers it needs
 * and a small in-process gate that backs off when Meta's own usage headers say the account is busy.
 * The kill path (pause, pauseAll, listActive) NEVER uses the gate or the guard.
 */
import type { FetchResponse } from '@frys/ads-core';

/** Stay at about one third of Meta's published limits for normal calls. */
export const SHARE_OF_LIMIT = 1 / 3;

export const META_RATE_POLICY = {
  share_of_limit: SHARE_OF_LIMIT,
  /** Ad-account score: a read is 1 point, a write is 3. Blocked for blocked_s once the maximum is reached. */
  score: {
    points: { read: 1, write: 3 },
    development: { max: 60, decay_s: 300, blocked_s: 300 },
    full: { max: 9000, decay_s: 300, blocked_s: 60 },
  },
  /** ads_management per ad account per hour: base + 40 x active ads. */
  hourly_calls: { development_base: 300, full_base: 100_000, per_active_ad: 40 },
  mutation_qps_per_account_and_app: 100,
  same_object_edit_min_interval_s: 30,
  adset_budget_changes_per_hour: 4,
  account_spend_limit_changes_per_day: 10,
} as const;

/** Calls per hour the executor should allow itself on one ad account. */
export function hourlyCallBudget(tier: 'development' | 'full', activeAds: number): number {
  const base = tier === 'full' ? META_RATE_POLICY.hourly_calls.full_base : META_RATE_POLICY.hourly_calls.development_base;
  return Math.floor((base + META_RATE_POLICY.hourly_calls.per_active_ad * Math.max(0, activeAds)) * SHARE_OF_LIMIT);
}

/** Highest utilisation (percent) the response headers report, and how long Meta says to wait. */
export function readUsage(headers: FetchResponse['headers']): { pct: number; waitS: number } | undefined {
  let pct = 0;
  let waitS = 0;
  let seen = false;
  const parse = (name: string): unknown => {
    const raw = headers.get(name);
    if (!raw) return undefined;
    try { return JSON.parse(raw); } catch { return undefined; }
  };
  const acct = parse('x-ad-account-usage') as { acc_id_util_pct?: number; reset_time_duration?: number } | undefined;
  if (acct && typeof acct === 'object') {
    seen = true;
    pct = Math.max(pct, Number(acct.acc_id_util_pct) || 0);
    waitS = Math.max(waitS, Number(acct.reset_time_duration) || 0);
  }
  const buc = parse('x-business-use-case-usage') as Record<string, Array<{ call_count?: number; total_cputime?: number; total_time?: number; estimated_time_to_regain_access?: number }>> | undefined;
  if (buc && typeof buc === 'object') {
    for (const list of Object.values(buc)) {
      for (const u of Array.isArray(list) ? list : []) {
        seen = true;
        pct = Math.max(pct, Number(u.call_count) || 0, Number(u.total_cputime) || 0, Number(u.total_time) || 0);
        waitS = Math.max(waitS, (Number(u.estimated_time_to_regain_access) || 0) * 60);
      }
    }
  }
  return seen ? { pct, waitS } : undefined;
}

/**
 * Per ad account: once usage passes one third, refuse GUARDED calls until the wait has passed.
 * In-process only (a new Lambda container starts empty); the guard in the executor is the durable throttle.
 */
export class UsageGate {
  private until = new Map<string, number>();
  constructor(private readonly thresholdPct = 100 * SHARE_OF_LIMIT, private readonly defaultWaitS = 300) {}

  note(accountId: string, headers: FetchResponse['headers'], nowMs: number): void {
    const u = readUsage(headers);
    if (u && u.pct >= this.thresholdPct) this.until.set(accountId, nowMs + 1000 * (u.waitS > 0 ? u.waitS : this.defaultWaitS));
  }

  /** Seconds to wait, or 0. */
  waitS(accountId: string, nowMs: number): number {
    const t = this.until.get(accountId);
    if (t === undefined) return 0;
    if (t <= nowMs) { this.until.delete(accountId); return 0; }
    return Math.ceil((t - nowMs) / 1000);
  }
}
