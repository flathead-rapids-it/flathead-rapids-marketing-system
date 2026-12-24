// The plan state machine. A change of state is one UPDATE ... WHERE status = <from>, so two workers cannot both win.
//
//   draft -> pending_approval -> approved -> creating -> created_paused -> live_requested -> live
//   live -> paused | ended | killed          paused -> live_requested (needs a NEW go-live record)
//   any failure -> failed | failed_audit     failed -> approved (a person reopens it; objects stay paused)
//
// Two rules live in the functions, not only in the table: the approver is not the creator, and the person who asks
// to go live is not the creator. Both are checked again by the executor before it calls the platform.
import { AdsError, planShortId } from '@frys/ads-core';
import type { Actor, Q } from '../core/repo.js';
import { loadPlan, note, planHash } from './plans.js';

export const PLAN_STATES = ['draft', 'pending_approval', 'approved', 'creating', 'created_paused', 'live_requested', 'live', 'paused', 'ended', 'killed', 'failed', 'failed_audit'] as const;
export type PlanState = (typeof PLAN_STATES)[number];

const NEXT: Record<PlanState, readonly PlanState[]> = {
  draft: ['pending_approval'],
  pending_approval: ['approved', 'draft'],
  approved: ['creating', 'draft'],
  creating: ['created_paused', 'approved', 'failed', 'failed_audit'],
  created_paused: ['live_requested', 'draft'],
  live_requested: ['live', 'created_paused', 'paused', 'failed', 'failed_audit', 'killed'],
  live: ['paused', 'ended', 'killed', 'failed', 'failed_audit'],
  paused: ['live_requested', 'ended', 'killed'],
  ended: [],
  killed: ['approved'],
  failed: ['approved'],
  failed_audit: ['approved'],
};

export const canMove = (from: PlanState, to: PlanState): boolean => NEXT[from]?.includes(to) ?? false;

/** Moves a plan if it is still in `from`. Returns false when someone else moved it first. */
export async function transition(q: Q, planId: string, from: PlanState, to: PlanState, patch: { last_error?: string | null; went_live_by?: string; approved_by?: string; approved_plan_hash?: string } = {}): Promise<boolean> {
  if (!canMove(from, to)) throw new AdsError('refused', `a plan cannot move from ${from} to ${to}`, { code: 'bad_transition' });
  const { rows } = await q.query(
    `UPDATE ad_plans SET status = $3, updated_at = NOW(),
       last_error = CASE WHEN $4::boolean THEN $5 ELSE last_error END,
       went_live_by = COALESCE($6::uuid, went_live_by), went_live_at = CASE WHEN $6::uuid IS NULL THEN went_live_at ELSE NOW() END,
       approved_by = COALESCE($7::uuid, approved_by), approved_at = CASE WHEN $7::uuid IS NULL THEN approved_at ELSE NOW() END,
       approved_plan_hash = COALESCE($8::text, approved_plan_hash)
     WHERE id = $1 AND status = $2 RETURNING id`,
    [planId, from, to, 'last_error' in patch, patch.last_error ?? null, patch.went_live_by ?? null, patch.approved_by ?? null, patch.approved_plan_hash ?? null],
  );
  return rows.length === 1;
}

export async function statusOf(q: Q, planId: string): Promise<{ status: PlanState; created_by: string; approved_by: string | null; version: number } | null> {
  const { rows } = await q.query('SELECT status, created_by, approved_by, version FROM ad_plans WHERE id = $1', [planId]);
  return rows[0] ?? null;
}

const refuse = (code: string, message: string) => new AdsError('refused', message, { code });

export async function submitForApproval(q: Q, planId: string, who: Actor): Promise<void> {
  if (!(await transition(q, planId, 'draft', 'pending_approval'))) throw refuse('wrong_state', 'plan is not a draft');
  await note(q, who, 'plan_submitted', planId, {});
}

/** The approver must be a different user than the creator. Approval is for the plan version the person saw. */
export async function approvePlan(q: Q, planId: string, approver: { id: string }, who: Actor, version: number): Promise<void> {
  const p = await statusOf(q, planId);
  if (!p) throw refuse('not_found', 'no such plan');
  if (p.created_by === approver.id) throw refuse('self_approval', 'the creator cannot approve their own plan');
  if (p.version !== version) throw refuse('stale_version', 'the plan changed since you saw it');
  // The hash of what the approver saw is stored, and the executor compares it before it acts (review M2).
  const rec = await loadPlan(q, planId);
  if (!rec) throw refuse('not_found', 'no such plan');
  if (!(await transition(q, planId, 'pending_approval', 'approved', { approved_by: approver.id, approved_plan_hash: planHash(rec.plan), last_error: null }))) throw refuse('wrong_state', 'plan is not waiting for approval');
  await note(q, who, 'plan_approved', planId, { version, approver: approver.id });
}

/** Reopen a failed or killed plan. Needs a person; the plan must be approved again only if it was edited (the API decides). */
export async function reopenPlan(q: Q, planId: string, from: 'failed' | 'failed_audit' | 'killed', who: Actor): Promise<void> {
  if (!(await transition(q, planId, from, 'approved', { last_error: null }))) throw refuse('wrong_state', `plan is not ${from}`);
  await note(q, who, 'plan_reopened', planId, { from });
}

export { planShortId };
