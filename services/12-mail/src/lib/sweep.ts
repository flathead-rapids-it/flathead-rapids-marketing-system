// The sweeper (every 5 minutes, src/sweeper-lambda.ts). It never calls SES and never imports the send gate: it only moves rows
// and puts messages on the queue. Four jobs, each safe to run twice and each limited in size so one run fits the Lambda's 60 s:
//   1. start scheduled sends whose time has come (re-reads the audience NOW, so a person who unsubscribed after scheduling is skipped)
//   2. mark rows stuck in `sending` for 15 minutes as `unknown`  (the worker died after SES may have taken the mail: a person looks, nobody resends)
//   3. queue rows a paused or held worker gave back, and rows whose queue message is long gone
//   4. close sends that have nothing left to do
// shortcut: a scheduled send starts up to 5 minutes after its time (the sweeper tick). A one-time EventBridge schedule per send would
// be exact, but needs a signed schedule token and a scheduler client this service does not have. Upgrade if minutes matter.
import { now } from './clock.js';
import type { Store } from './db.js';
import { getQueue, type QueueLike } from './queue.js';
import { sendLog } from './send-control.js';
import { GRACE_MIN } from './schedule.js';
import { blockers, enqueueSend, finishIfDone, freezeSend, FreezeDeferred, planAudience, SEND_COLS, type Blocker, type Send } from './sends.js';

export const STUCK_MINUTES = 15;
/** A pending row whose queue message is older than this has lost it (SQS keeps 4 days, a throttled row comes back within minutes). */
export const LOST_HOURS = 6;
/** The audience may shrink freely (unsubscribes). It may not grow by more than this since the person confirmed the count. */
export const GROWTH_ALLOWED = { fraction: 0.1, floor: 5 };
const MAX_STARTS = 5;
const MAX_TRIES = 4; // the send worker's own limit (worker/send.ts)

/** Reasons that clear by themselves: wait for the next run (until the grace time is over). */
const WAIT_CODES = new Set(['SEND_MODE_OFF', 'KILL_SWITCH_ON']);

export interface SweepResult {
  started: string[];
  waiting: string[];
  returned: { id: string; why: string }[];
  deferred: string[];
  unknown: number;
  requeued: number;
  closed: number;
}

async function giveBack(store: Store, send: Send, why: string): Promise<void> {
  const r = await store.query(
    `UPDATE mail_sends SET status = 'draft', scheduled_at = NULL, error = $2, updated_by = 'scheduler', updated_at = NOW() WHERE id = $1 AND status = 'scheduled'`, [send.id, why.slice(0, 300)]);
  if (r.rowCount) await sendLog(store, send.id, 'schedule_returned', { why, scheduled_at: send.scheduled_at }, 'scheduler');
}

/** 1. Starts due scheduled sends. A send that cannot start goes back to draft with the reason in `error`, so a person sees it and decides. */
export async function startDueSends(store: Store, out: SweepResult, o: { queue?: QueueLike | null; env?: NodeJS.ProcessEnv; deadline?: number } = {}): Promise<void> {
  const at = now();
  const { rows } = await store.query(
    `SELECT ${SEND_COLS} FROM mail_sends WHERE status = 'scheduled' AND scheduled_at <= $1 ORDER BY scheduled_at, id LIMIT ${MAX_STARTS}`, [at.toISOString()]);
  for (const send of rows as Send[]) {
    const lateMin = (at.getTime() - new Date(send.scheduled_at as string).getTime()) / 60_000;
    if (lateMin > GRACE_MIN) { await giveBack(store, send, `missed: it was due ${Math.round(lateMin)} minutes ago and could not start. Schedule it again.`); out.returned.push({ id: send.id, why: 'missed' }); continue; }
    // The sweeper holds no token key (M1): checking it here would refuse every marketing send. The API checked it when the send was scheduled.
    const plan = await planAudience(store, send);
    const bl: Blocker[] = await blockers(store, send, plan, o.env ?? process.env, { tokenKey: false });
    if (bl.length && bl.every((b) => WAIT_CODES.has(b.code))) { out.waiting.push(send.id); continue; }
    if (bl.length) { await giveBack(store, send, `${bl[0].code}: ${bl[0].message}`); out.returned.push({ id: send.id, why: bl[0].code }); continue; }
    const expected = await expectedCount(store, send.id);
    const n = plan.addresses.length;
    if (expected !== null && n > expected + Math.max(GROWTH_ALLOWED.floor, Math.ceil(expected * GROWTH_ALLOWED.fraction))) {
      await giveBack(store, send, `AUDIENCE_GREW: ${expected} when scheduled, ${n} now. Review it again.`); out.returned.push({ id: send.id, why: 'AUDIENCE_GREW' }); continue;
    }
    try {
      await freezeSend(store, send, plan, 'scheduler', { deadline: o.deadline });
    } catch (e) {
      if (e instanceof FreezeDeferred) { out.deferred.push(send.id); return; } // the rest of this run would also be late
      throw e;
    }
    await sendLog(store, send.id, 'started', { to_mail: n, by: 'schedule', expected }, 'scheduler');
    await enqueueSend(store, send.id, o.queue === undefined ? getQueue() : o.queue);
    out.started.push(send.id);
  }
}

async function expectedCount(store: Store, sendId: string): Promise<number | null> {
  const r = (await store.query(`SELECT detail FROM mail_send_log WHERE send_id = $1 AND event = 'scheduled' ORDER BY created_at DESC LIMIT 1`, [sendId])).rows[0];
  const n = r?.detail?.expected_count;
  return typeof n === 'number' ? n : null;
}

/** 2. A row in `sending` for 15 minutes is `unknown`. It is never sent again by code: a person decides (a new send to those few). */
export async function markStuck(store: Store): Promise<number> {
  const cutoff = new Date(now().getTime() - STUCK_MINUTES * 60_000).toISOString();
  let n = 0;
  const sends = new Set<string>();
  for (;;) {
    const r = await store.query(
      `UPDATE mail_recipients SET status = 'unknown', error = $2, updated_at = NOW()
       WHERE id IN (SELECT id FROM mail_recipients WHERE status = 'sending' AND updated_at < $1 LIMIT 300) AND status = 'sending' RETURNING send_id`,
      [cutoff, `no answer from SES after ${STUCK_MINUTES} minutes: it may or may not have been sent. Check by hand. It is never resent by itself.`]);
    if (!r.rowCount) break;
    n += r.rowCount;
    for (const row of r.rows) sends.add(row.send_id);
    if (n >= 3000) break; // the rest next run
  }
  for (const id of sends) {
    await sendLog(store, id, 'rows_unknown', { minutes: STUCK_MINUTES }, 'sweeper');
    await finishIfDone(store, id);
  }
  return n;
}

/** 3. Puts rows on the queue that are pending but not on it. Rows given back a moment ago are left alone, so this never races a start. */
export async function requeue(store: Store, o: { queue?: QueueLike | null } = {}): Promise<number> {
  const at = now().getTime();
  // Messages that never came back (purged, or the DLQ took them and the row is still pending): forget the old queue time.
  await store.query(
    `UPDATE mail_recipients SET enqueued_at = NULL
     WHERE id IN (SELECT id FROM mail_recipients WHERE status = 'pending' AND enqueued_at < $1 AND attempts < $2 LIMIT 300)`,
    [new Date(at - LOST_HOURS * 3_600_000).toISOString(), MAX_TRIES]);
  const { rows } = await store.query(
    `SELECT DISTINCT r.send_id FROM mail_recipients r JOIN mail_sends s ON s.id = r.send_id
     WHERE s.status IN ('queued', 'sending') AND r.status = 'pending' AND r.enqueued_at IS NULL AND r.updated_at < $1 LIMIT ${MAX_STARTS}`,
    [new Date(at - 2 * 60_000).toISOString()]);
  let n = 0;
  for (const r of rows) n += (await enqueueSend(store, r.send_id, o.queue === undefined ? getQueue() : o.queue)).enqueued;
  return n;
}

/** 4. A live send with no row left to do is finished. */
export async function closeFinished(store: Store): Promise<number> {
  const { rows } = await store.query(`SELECT id FROM mail_sends WHERE status IN ('queued', 'sending') AND frozen_at IS NOT NULL LIMIT 20`);
  let n = 0;
  for (const r of rows) if (await finishIfDone(store, r.id)) n++;
  return n;
}

/** One sweep. `deadline` is a Date.now() value after which the long step (freezing a big audience) stops and the next run continues. */
export async function sweep(store: Store, o: { queue?: QueueLike | null; env?: NodeJS.ProcessEnv; deadline?: number } = {}): Promise<SweepResult> {
  const out: SweepResult = { started: [], waiting: [], returned: [], deferred: [], unknown: 0, requeued: 0, closed: 0 };
  out.unknown = await markStuck(store);
  await startDueSends(store, out, o);
  out.requeued = await requeue(store, o);
  out.closed = await closeFinished(store);
  return out;
}
