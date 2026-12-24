// Reading a plan row as the AdPlan the adapters understand, plus audit notes and the plan hash.
import { randomUUID } from 'node:crypto';
import { canonicalJson, geoHash, sha256, type AdPlan } from '@frys/ads-core';
import type { Actor, Q } from '../core/repo.js';
import { toAccount, type AccountRow } from '../core/killswitch-logic.js';

/** One 'note' row: a fact that is not a platform call (approval, go-live record, a refusal). Append-only like the rest. */
export async function note(q: Q, who: Actor, action: string, planId: string | undefined, detail: unknown, platform?: string): Promise<string> {
  const id = randomUUID();
  await q.query(
    "INSERT INTO ad_audit (id, actor, actor_type, action, phase, plan_id, platform, detail, result) VALUES ($1, $2, $3, $4, 'note', $5, $6, $7::jsonb, 'ok')",
    [id, who.actor, who.actor_type, action, planId ?? null, platform ?? null, JSON.stringify(detail ?? {})],
  );
  return id;
}

export interface PlanRecord {
  plan: AdPlan;
  account: AccountRow;
  status: string;
  created_by: string;
  approved_by: string | null;
  approved_plan_hash: string | null;
  went_live_by: string | null;
}

const json = <T>(v: unknown, fallback: T): T => (v === null || v === undefined ? fallback : typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

export async function loadPlan(q: Q, planId: string): Promise<PlanRecord | null> {
  const p = (await q.query('SELECT * FROM ad_plans WHERE id = $1', [planId])).rows[0];
  if (!p) return null;
  const a = (await q.query('SELECT * FROM ad_accounts WHERE id = $1', [p.account_id])).rows[0];
  if (!a) return null;
  const account = toAccount(a);
  const placements = json<string[]>(p.placements, []);
  const plan: AdPlan = {
    id: p.id,
    ...(p.plan_group_id ? { plan_group_id: p.plan_group_id } : {}),
    version: Number(p.version),
    platform: p.platform,
    channels: json<string[]>(p.channels, []),
    ...(placements.length ? { placements } : {}),
    account: { platform_account_id: account.platform_account_id, env: account.env },
    name: p.name,
    objective_type: p.objective_type,
    geo: json(p.geo, undefined as never),
    special_ad_categories: json(p.special_ad_categories, undefined as never),
    ...(p.owner_ack_international ? { owner_ack_international: true } : {}),
    ...(p.approved_resolution_hash ? { approved_resolution_hash: p.approved_resolution_hash } : {}),
    schedule: json(p.schedule, undefined as never),
    budget: json(p.budget, undefined as never),
    max_total_cents: Number(p.max_total_cents),
    creative: json(p.creative, undefined as never),
  };
  return { plan, account, status: p.status, created_by: p.created_by, approved_by: p.approved_by ?? null, approved_plan_hash: p.approved_plan_hash ?? null, went_live_by: p.went_live_by ?? null };
}

/** Everything a person saw when they pressed Go live. Any edit to these changes the hash and voids the record. */
export function planHash(plan: AdPlan): string {
  return sha256(canonicalJson({
    id: plan.id, version: plan.version, name: plan.name, objective_type: plan.objective_type, owner_ack_international: plan.owner_ack_international ?? false, platform: plan.platform, channels: plan.channels, placements: plan.placements ?? [], account: plan.account,
    geo: geoHash(plan.geo), special_ad_categories: plan.special_ad_categories, approved_resolution_hash: plan.approved_resolution_hash ?? null,
    schedule: plan.schedule, budget: plan.budget, max_total_cents: plan.max_total_cents, creative: plan.creative,
  }));
}

/**
 * The plan as the platform gets it: a LIFETIME budget (daily x days when the plan said daily) so the platform itself
 * stops spending at the plan's money and end date, whatever our own checks do. Refuses nothing: callers compare the
 * result with max_total_cents.
 */
export function hardStopPlan(plan: AdPlan, days: number): AdPlan {
  const total = plan.budget.kind === 'lifetime' ? plan.budget.amount_cents : plan.budget.amount_cents * days;
  return { ...plan, budget: { kind: 'lifetime', amount_cents: total } };
}
