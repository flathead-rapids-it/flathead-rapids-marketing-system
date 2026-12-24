// Jobs: a row in ad_jobs plus one FIFO message {job_id}. The row is the truth, the message is the nudge.
// A message that arrives twice finds the job already running or done and does nothing. A job found stuck in 'running'
// (the Lambda died) goes back to 'retry' in the hourly sweep; create and go_live both know how to resume from there.
import { randomUUID } from 'node:crypto';
import { classifyUnknown } from '@frys/ads-core';
import { recheckDisabled } from '../core/killswitch-logic.js';
import type { Q } from '../core/repo.js';
import { monthOf, settleSpend } from '../core/spend.js';
import { enforceCaps } from './caps.js';
import { runCreate, type JobResult } from './create.js';
import { SYSTEM, type ExecutorDeps, type JobQueue } from './deps.js';
import { runGoLive, runPause } from './golive.js';
import { loadPlan } from './plans.js';
import { platformTruthCheck } from './truth.js';

export const JOB_TYPES = ['create', 'go_live', 'pause', 'settle'] as const;
export type JobType = (typeof JOB_TYPES)[number];

export async function enqueueJob(db: Q, queue: JobQueue, i: { plan_id: string; job_type: JobType; idempotency_key: string; payload?: unknown }): Promise<{ id: string; created: boolean; send_failed: boolean }> {
  if (!(JOB_TYPES as readonly string[]).includes(i.job_type)) throw new Error(`unknown job type ${i.job_type}`);
  const id = randomUUID();
  const ins = await db.query(
    'INSERT INTO ad_jobs (id, plan_id, job_type, idempotency_key, payload) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id',
    [id, i.plan_id, i.job_type, i.idempotency_key, JSON.stringify(i.payload ?? {})],
  );
  const jobId = ins.rows[0]?.id ?? (await db.query('SELECT id FROM ad_jobs WHERE idempotency_key = $1', [i.idempotency_key])).rows[0].id;
  let send_failed = false;
  try { await queue.send({ job_id: jobId, group_id: 'ads', dedup_id: i.idempotency_key.slice(0, 128) }); } catch { send_failed = true; } // the sweep re-sends a queued job
  return { id: jobId, created: ins.rows.length === 1, send_failed };
}

export async function runJob(deps: ExecutorDeps, jobId: string): Promise<JobResult | { state: 'skipped' }> {
  const got = await deps.db.query("UPDATE ad_jobs SET state = 'running', attempts = attempts + 1, updated_at = NOW() WHERE id = $1 AND state IN ('queued', 'retry') RETURNING *", [jobId]);
  const job = got.rows[0];
  if (!job) return { state: 'skipped' };
  let res: JobResult;
  try {
    const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload ?? {};
    if (job.job_type === 'create') res = await runCreate(deps, job.plan_id);
    else if (job.job_type === 'go_live') res = await runGoLive(deps, job.plan_id);
    else if (job.job_type === 'pause') res = await runPause(deps, job.plan_id);
    else if (job.job_type === 'settle') res = await runSettle(deps, job.plan_id, Number(payload.actual_cents));
    else res = { state: 'failed', error: `unknown job type ${job.job_type}` };
  } catch (e) {
    res = { state: 'failed', error: classifyUnknown(e).message.slice(0, 900) };
  }
  const next = res.state === 'retry' ? new Date(deps.now().getTime() + (res.retry_after_s ?? 60) * 1000).toISOString() : null;
  await deps.db.query('UPDATE ad_jobs SET state = $2, last_error = $3, next_run_at = $4, updated_at = NOW() WHERE id = $1', [jobId, res.state, res.error ?? null, next]);
  return res;
}

/** Settle one plan to the actual spend the platform reports, then check the caps. The spend import calls this. */
export async function runSettle(deps: ExecutorDeps, planId: string, actualCents: number): Promise<JobResult> {
  const rec = await loadPlan(deps.db, planId);
  if (!rec) return { state: 'failed', error: 'no such plan' };
  await settleSpend(deps.db, { plan_id: planId, account_id: rec.account.id, env: rec.account.env, month: monthOf(deps.now()), actual_cents: actualCents });
  await enforceCaps(deps, SYSTEM);
  return { state: 'done' };
}

interface SqsEvent { Records: Array<{ body: string; eventSource?: string }> }

/** SQS entry. Never throws for a bad job (the queue has one try): it records the failure on the job row. */
export async function handleSqs(deps: ExecutorDeps, event: SqsEvent): Promise<Array<{ job_id: string; state: string }>> {
  const out: Array<{ job_id: string; state: string }> = [];
  for (const r of event.Records) {
    let id: string | undefined;
    try { id = JSON.parse(r.body).job_id; } catch { /* bad body */ }
    if (typeof id !== 'string') { out.push({ job_id: '?', state: 'bad_message' }); continue; }
    out.push({ job_id: id, state: (await runJob(deps, id)).state });
  }
  return out;
}

export interface SweepReport { reset_stuck: number; resent: number; retried: number; truth: Awaited<ReturnType<typeof platformTruthCheck>>; caps?: Awaited<ReturnType<typeof enforceCaps>>; rechecked: number; errors: string[] }

/** Hourly (EventBridge). Every step is on its own, so one failing step never hides the others. */
export async function runScheduled(deps: ExecutorDeps, queue?: JobQueue): Promise<SweepReport> {
  const rep: SweepReport = { reset_stuck: 0, resent: 0, retried: 0, truth: [], rechecked: 0, errors: [] };
  const step = async (name: string, fn: () => Promise<void>) => { try { await fn(); } catch (e) { rep.errors.push(`${name}: ${classifyUnknown(e).message}`); } };
  const ago = (min: number) => new Date(deps.now().getTime() - min * 60_000).toISOString();
  await step('stuck jobs', async () => {
    rep.reset_stuck = (await deps.db.query("UPDATE ad_jobs SET state = 'retry', next_run_at = NOW(), updated_at = NOW() WHERE state = 'running' AND updated_at < $1 RETURNING id", [ago(20)])).rows.length;
  });
  await step('resend queued', async () => {
    if (!queue) return;
    for (const j of (await deps.db.query("SELECT id, idempotency_key FROM ad_jobs WHERE state = 'queued' AND created_at < $1 LIMIT 20", [ago(10)])).rows) {
      await queue.send({ job_id: j.id, group_id: 'ads', dedup_id: `${j.idempotency_key}:resend:${deps.now().toISOString().slice(0, 13)}`.slice(0, 128) });
      rep.resent++;
    }
  });
  await step('due retries', async () => {
    for (const j of (await deps.db.query("SELECT id FROM ad_jobs WHERE state = 'retry' AND (next_run_at IS NULL OR next_run_at <= $1) ORDER BY created_at LIMIT 5", [deps.now().toISOString()])).rows) {
      await runJob(deps, j.id);
      rep.retried++;
    }
  });
  await step('truth check', async () => { rep.truth = await platformTruthCheck(deps, SYSTEM); });
  await step('caps', async () => { rep.caps = await enforceCaps(deps, SYSTEM); });
  await step('recheck disabled', async () => { rep.rechecked = (await recheckDisabled(deps, SYSTEM)).length; });
  return rep;
}
