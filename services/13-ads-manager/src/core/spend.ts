// Spend rules for the ads manager (slice D1). The table and its thin insert live in repo.ts (A2b); the rules are here.
//
// Ledger meaning (ad_spend, append-only, whole cents):
//   reserve = the worst case of one plan's whole flight, written when a plan asks to go live
//   settle  = (actual - net of this plan's reserve+settle+import rows), so the plan's net becomes the actual spend
//   import  = spend read from the platform, written as a DELTA to the plan's net exactly like settle (actual - net so far),
//             so an import REPLACES the reserve instead of adding to it. A row with no plan_id (spend outside our plans)
//             is plain money. Plan, account and global totals all sum reserve+settle+import (review M3).
// A reserve is checked under a lock: every reservation first writes the `spend_lock` flag inside the same
// transaction. Aurora DSQL runs optimistic concurrency, so two transactions that both write that row cannot both
// commit, and the loser retries and sees the winner's rows. The executor queue is also one message group.
//
// shortcut: the daily cap compares the plan's worst-case spend per day with the account's daily cap. It does not
// add other live plans' daily spend. Upgrade when more than one plan per account runs at once.

import { randomUUID } from 'node:crypto';
import { AdsError } from '@frys/ads-core';
import { getFlag, insertSpend, monthTotalCents, type Q, type QTx } from './repo.js';

export const monthOf = (d: Date): string => d.toISOString().slice(0, 7);

export interface SpendInput {
  plan_id: string;
  account_id: string;
  env: 'sandbox' | 'production';
  month: string;
  /** From adapter.describeCost(): worst case for the whole flight, with fan-out and overspend factor. */
  worst_case_cents: number;
  max_total_cents: number;
  flight_days: number;
  /** Does the platform have a real sandbox (core/sandbox.ts)? A sandbox account on a platform without one is refused. */
  real_sandbox: boolean;
  /** null = no cap set. Production and sandbox accounts without a cap are refused (a cap of 0 means "never"). */
  account_monthly_cap_cents: number | null;
  account_daily_cap_cents: number | null;
}

const refuse = (code: string, message: string) => new AdsError('refused', message, { code });

async function planNet(q: Q, planId: string): Promise<number> {
  const { rows } = await q.query("SELECT COALESCE(SUM(cents), 0)::text AS n FROM ad_spend WHERE plan_id = $1 AND kind IN ('reserve', 'settle', 'import')", [planId]);
  return Number(rows[0].n);
}

async function accountMonthCents(q: Q, accountId: string, month: string): Promise<number> {
  const { rows } = await q.query("SELECT COALESCE(SUM(cents), 0)::text AS n FROM ad_spend WHERE account_id = $1 AND month = $2 AND kind IN ('reserve', 'settle', 'import')", [accountId, month]);
  return Number(rows[0].n);
}

/** All sandbox-tagged money of one month: its own total, checked against its own flag (review B4). */
async function sandboxMonthCents(q: Q, month: string): Promise<number> {
  const { rows } = await q.query("SELECT COALESCE(SUM(cents), 0)::text AS n FROM ad_spend WHERE month = $1 AND tag = 'sandbox'", [month]);
  return Number(rows[0].n);
}

/**
 * Reserve the worst case before a plan may go live. Refuses (AdsError 'refused') on any cap.
 * A second call for a plan that already holds a reserve returns it and writes nothing (safe replay).
 */
export async function reserveSpend(db: QTx, i: SpendInput): Promise<{ reserved_cents: number; already_reserved: boolean }> {
  if (!Number.isSafeInteger(i.worst_case_cents) || i.worst_case_cents <= 0) throw refuse('bad_worst_case', 'worst case must be a positive whole number of cents');
  if (i.worst_case_cents > i.max_total_cents) throw refuse('plan_cap', `worst case ${i.worst_case_cents} cents is over the plan's max_total_cents ${i.max_total_cents}`);
  const tag = i.env === 'sandbox' ? 'sandbox' : undefined;
  return db.transaction(async (tx) => {
    // The lock row: written first, so two reservations cannot both pass the checks below.
    await tx.query(
      `INSERT INTO ad_flags (key, value, updated_at, updated_by) VALUES ('spend_lock', $1, NOW(), 'executor')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW(), updated_by = 'executor'`,
      [randomUUID()],
    );
    const held = await planNet(tx, i.plan_id);
    if (held > 0) return { reserved_cents: held, already_reserved: true };

    if (i.flight_days > 0 && i.account_daily_cap_cents !== null && Math.ceil(i.worst_case_cents / i.flight_days) > i.account_daily_cap_cents) {
      throw refuse('account_daily_cap', 'worst case per day is over the account daily cap');
    }
    if (i.env === 'production') {
      const globalCap = Number((await getFlag(tx, 'monthly_cap_cents')) ?? '0');
      const month = await monthTotalCents(tx, i.month);
      if (!(globalCap > 0) || month + i.worst_case_cents > globalCap) throw refuse('global_monthly_cap', `global monthly cap ${Number.isFinite(globalCap) ? globalCap : 0} cents would be passed (month so far ${month})`);
      const cap = i.account_monthly_cap_cents;
      const acct = await accountMonthCents(tx, i.account_id, i.month);
      if (cap === null || !(cap > 0) || acct + i.worst_case_cents > cap) throw refuse('account_monthly_cap', `account monthly cap ${cap ?? 'not set'} would be passed (account so far ${acct})`);
    } else {
      // Sandbox: only where the platform has a real one, never without a cap, and counted in its own total with its own flag.
      if (!i.real_sandbox) throw refuse('no_real_sandbox', 'this platform has no real sandbox: an account marked sandbox would spend real money');
      const cap = i.account_monthly_cap_cents;
      const acct = await accountMonthCents(tx, i.account_id, i.month);
      if (cap === null || !(cap > 0) || acct + i.worst_case_cents > cap) throw refuse('account_monthly_cap', `sandbox account monthly cap ${cap ?? 'not set'} would be passed (account so far ${acct})`);
      const sbCap = Number((await getFlag(tx, 'sandbox_monthly_cap_cents')) ?? '0');
      const sb = await sandboxMonthCents(tx, i.month);
      if (!(sbCap > 0) || sb + i.worst_case_cents > sbCap) throw refuse('sandbox_monthly_cap', `sandbox monthly cap ${Number.isFinite(sbCap) ? sbCap : 0} cents would be passed (sandbox so far ${sb})`);
    }
    await insertSpend(tx, { month: i.month, kind: 'reserve', cents: i.worst_case_cents, plan_id: i.plan_id, account_id: i.account_id, tag: tag ?? 'live' });
    return { reserved_cents: i.worst_case_cents, already_reserved: false };
  });
}

/** Make the plan's net equal the actual spend (actual 0 releases the whole reserve). Returns the row written. */
export async function settleSpend(db: QTx, i: { plan_id: string; account_id: string; env: 'sandbox' | 'production'; month: string; actual_cents: number }): Promise<{ delta_cents: number }> {
  if (!Number.isSafeInteger(i.actual_cents) || i.actual_cents < 0) throw new Error('actual must be a whole number of cents, 0 or more');
  return db.transaction(async (tx) => {
    const net = await planNet(tx, i.plan_id);
    const delta = i.actual_cents - net;
    if (delta !== 0) await insertSpend(tx, { month: i.month, kind: 'settle', cents: delta, plan_id: i.plan_id, account_id: i.account_id, tag: i.env === 'sandbox' ? 'sandbox' : 'live' });
    return { delta_cents: delta };
  });
}

export async function planSpendCents(q: Q, planId: string): Promise<number> { return planNet(q, planId); }

// ---- cap levels (the executor warns at 80% and pauses past 100%; a reserve may fill a cap exactly, never pass it) --------------------------------------------

export type CapLevel = 'ok' | 'warn' | 'stop';
export const levelFor = (used: number, cap: number): CapLevel => (!(cap > 0) ? (used > 0 ? 'stop' : 'ok') : used > cap ? 'stop' : used >= cap * 0.8 ? 'warn' : 'ok');

export interface CapReading { scope: 'global' | 'account' | 'plan'; id: string; used_cents: number; cap_cents: number; level: CapLevel }

/** Reads the three cap levels for one month. Live money only: sandbox rows are tagged and left out of the global figure. */
export async function readCaps(q: Q, month: string): Promise<CapReading[]> {
  const out: CapReading[] = [];
  const globalCap = Number((await getFlag(q, 'monthly_cap_cents')) ?? '0');
  const used = await monthTotalCents(q, month);
  out.push({ scope: 'global', id: 'global', used_cents: used, cap_cents: globalCap, level: levelFor(used, globalCap) });
  const accts = await q.query(
    `SELECT a.id, a.monthly_cap_cents::text AS cap, COALESCE(SUM(s.cents), 0)::text AS used FROM ad_accounts a
     JOIN ad_spend s ON s.account_id = a.id AND s.month = $1 AND s.kind IN ('reserve', 'settle', 'import') AND COALESCE(s.tag, '') <> 'sandbox'
     GROUP BY a.id, a.monthly_cap_cents`, [month]);
  for (const r of accts.rows) out.push({ scope: 'account', id: r.id, used_cents: Number(r.used), cap_cents: Number(r.cap ?? 0), level: levelFor(Number(r.used), Number(r.cap ?? 0)) });
  const plans = await q.query(
    `SELECT p.id, p.max_total_cents::text AS cap, COALESCE(SUM(s.cents), 0)::text AS used FROM ad_plans p
     JOIN ad_spend s ON s.plan_id = p.id AND s.kind IN ('reserve', 'settle', 'import') WHERE p.status IN ('live', 'live_requested', 'paused')
     GROUP BY p.id, p.max_total_cents`);
  for (const r of plans.rows) out.push({ scope: 'plan', id: r.id, used_cents: Number(r.used), cap_cents: Number(r.cap), level: levelFor(Number(r.used), Number(r.cap)) });
  return out;
}
