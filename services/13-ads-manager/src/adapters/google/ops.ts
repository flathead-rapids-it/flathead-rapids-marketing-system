/**
 * Daily API-operation budget for the Google Ads API.
 * Google counts per Cloud project, on a sliding 24 hour window (access-levels page):
 *   Explorer: 2,880 ops/day on production accounts, 15,000 on test accounts.
 * Counting rules (rate-sheet page): a Search or SearchStream is 1 op, each item in a mutate is 1 op,
 * any other request is 1 op. A request that fails with a GoogleAdsFailure still counts.
 * validate_only mutates are counted like real ones here (conservative; the docs do not say).
 *
 * The kill path (pause, pauseAll, listActive) is never refused by this budget, only counted.
 * Normal calls leave `killReserve` ops free for it.
 *
 * shortcut: the default ledger lives in memory, so a Lambda cold start forgets it. The executor can
 * pass a ledger backed by the spend table instead. Google's own RESOURCE_EXHAUSTED is the backstop.
 */
import { AdsError } from '@frys/ads-core';

export interface OpsLedger {
  /** Operations used in the 24 hours up to `now`. */
  used(now: Date): number;
  record(n: number, now: Date): void;
  /** Seconds until `needed` more ops fit under `limit`. */
  secondsUntilFree(needed: number, limit: number, now: Date): number;
}

const DAY_MS = 86_400_000;

export class MemoryOpsLedger implements OpsLedger {
  private events: Array<{ t: number; n: number }> = [];
  private prune(now: Date): void {
    const cutoff = now.getTime() - DAY_MS;
    this.events = this.events.filter((e) => e.t > cutoff);
  }
  used(now: Date): number {
    this.prune(now);
    return this.events.reduce((s, e) => s + e.n, 0);
  }
  record(n: number, now: Date): void {
    this.events.push({ t: now.getTime(), n });
  }
  secondsUntilFree(needed: number, limit: number, now: Date): number {
    this.prune(now);
    let used = this.events.reduce((s, e) => s + e.n, 0);
    if (needed > limit) return DAY_MS / 1000;
    for (const e of this.events) {
      if (used + needed <= limit) break;
      used -= e.n;
      if (used + needed <= limit) return Math.max(1, Math.ceil((e.t + DAY_MS - now.getTime()) / 1000));
    }
    return 1;
  }
}

export interface OpsPolicy {
  /** Per-day limit for test (sandbox) and production accounts. Defaults are the Explorer limits. */
  limits: { sandbox: number; production: number };
  /** Ops kept free for the kill path. */
  killReserve: number;
}
export const DEFAULT_OPS_POLICY: OpsPolicy = { limits: { sandbox: 15_000, production: 2_880 }, killReserve: 300 };

export class OpsBudget {
  constructor(private readonly ledger: OpsLedger = new MemoryOpsLedger(), private readonly policy: OpsPolicy = DEFAULT_OPS_POLICY) {}

  /** Throws AdsError('rate') when a normal call would eat into the kill reserve. Always records. */
  charge(n: number, env: 'sandbox' | 'production', now: Date, kill: boolean): void {
    if (!kill) {
      const usable = this.policy.limits[env] - this.policy.killReserve;
      if (this.ledger.used(now) + n > usable) {
        const wait = this.ledger.secondsUntilFree(n, usable, now);
        throw new AdsError('rate', `Google Ads daily operation budget is used up (${this.ledger.used(now)} of ${usable} usable, ${n} needed); retry after ${wait}s`, {
          platform: 'google_ads', retryAfterS: wait, code: 'ops_budget',
        });
      }
    }
    this.ledger.record(n, now);
  }

  used(now: Date): number { return this.ledger.used(now); }
  limit(env: 'sandbox' | 'production'): number { return this.policy.limits[env]; }
}
