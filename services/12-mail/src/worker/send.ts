// The send worker: one SQS message = one recipient row = at most one mail. The Lambda entry is src/send-lambda.ts.
//
// Rules this file keeps (design 8.1, plan review 2.3 U11 to U15, U18):
//  - AT MOST ONCE. A row is claimed with `UPDATE ... WHERE status = 'pending'`; zero rows means somebody else has it, so we stop.
//    If we die after SES took the mail but before the row says `sent`, the row stays `sending` and is never sent again.
//    (M7b's sweeper turns an old `sending` row into `unknown` for a person to look at.)
//  - Everything that may stop mail is in sendViaSes(); this file only reacts to its answer.
//  - Pause, kill switch and "mode off" do not lose the message: the row is given back (pending, enqueued_at NULL) and the
//    message is dropped. Resume (or start again) puts the given-back rows on the queue.
//  - A throttle is retried by SQS (throw), up to MAX_TRIES per row, then the row is `failed` with the error text.
//  - MessageRejected fails the row only. An unusable account (suspended, paused) pauses this send AND turns the kill switch on.
import { getStore, type Queryable } from '../lib/db.js';
import { clearContentCache, buildMail, getSender, loadContent } from '../lib/send-message.js';
import { setKill, sendLog } from '../lib/send-control.js';
import { sendDeps, type SendDeps } from '../lib/send-deps.js';
import { sendViaSes, SesSendError, type BlockReason } from '../lib/ses.js';
import { finishIfDone } from '../lib/sends.js';
import { HttpError } from '../lib/errors.js';
import { UUID_RE } from '../lib/ids.js';

export const MAX_TRIES = 4;

export type Outcome =
  | 'sent' | 'dry' | 'skipped_not_allowlisted' | 'skipped_canceled' | 'failed' | 'retry'
  | 'ambiguous' | 'held' | 'already' | 'gone' | 'suspended' | 'bad_message';

export interface WorkerDeps extends SendDeps { q?: Queryable; env?: NodeJS.ProcessEnv }

const HOLD: BlockReason[] = ['mode_off', 'live_not_ok', 'kill_switch', 'send_paused', 'from_not_allowed', 'no_config_set'];

/** The SQS body {"send_id","recipient_id"}, or null when it is not one (a bad message is dropped, never retried forever). */
export function parseMessage(body: string): { send_id: string; recipient_id: string } | null {
  try {
    const j = JSON.parse(body);
    return UUID_RE.test(j?.send_id) && UUID_RE.test(j?.recipient_id) ? { send_id: j.send_id, recipient_id: j.recipient_id } : null;
  } catch {
    return null;
  }
}

async function setRecipient(q: Queryable, id: string, from: string, set: string, params: unknown[] = []): Promise<void> {
  await q.query(`UPDATE mail_recipients SET ${set}, updated_at = NOW() WHERE id = $1 AND status = '${from}'`, [id, ...params]);
}

/** Handles one recipient. Returns what happened (tests read it). Throws only when SQS should try again. */
export async function processRecipient(sendId: string, recipientId: string, wd: WorkerDeps = {}): Promise<Outcome> {
  const q = wd.q ?? getStore();
  const deps = { ...sendDeps(), ...wd };
  const row = (await q.query(
    `SELECT r.id, r.send_id, r.address, r.address_norm, r.channel, r.contact_point_id, r.first_name, r.status, s.status AS send_status
     FROM mail_recipients r JOIN mail_sends s ON s.id = r.send_id WHERE r.id = $1 AND r.send_id = $2`, [recipientId, sendId])).rows[0];
  if (!row) return 'gone';
  if (row.status !== 'pending') return 'already';

  if (row.send_status === 'canceled') {
    await setRecipient(q, recipientId, 'pending', `status = 'skipped', skip_reason = 'canceled'`);
    return 'skipped_canceled';
  }
  const release = async (): Promise<Outcome> => {
    await q.query(`UPDATE mail_recipients SET enqueued_at = NULL, updated_at = NOW() WHERE id = $1 AND status = 'pending'`, [recipientId]);
    return 'held';
  };
  if (row.send_status !== 'queued' && row.send_status !== 'sending') return release();
  if (row.channel !== 'email') {
    await setRecipient(q, recipientId, 'pending', `status = 'failed', error = 'channel not enabled'`);
    return 'failed';
  }

  const claim = await q.query(`UPDATE mail_recipients SET status = 'sending', attempts = attempts + 1, updated_at = NOW() WHERE id = $1 AND status = 'pending' RETURNING attempts`, [recipientId]);
  if (!claim.rows[0]) return 'already'; // another worker has it
  const attempts: number = claim.rows[0].attempts;
  const giveBack = (extra = '') => q.query(`UPDATE mail_recipients SET status = 'pending'${extra}, updated_at = NOW() WHERE id = $1 AND status = 'sending'`, [recipientId]);
  const finish = async (o: Outcome): Promise<Outcome> => { await finishIfDone(q, sendId); return o; };

  let mail;
  try {
    const send = (await q.query(`SELECT id, type, sender_id, content_version_id, email_template_version_id, subject FROM mail_sends WHERE id = $1`, [sendId])).rows[0];
    const sender = await getSender(q, send.sender_id);
    if (!sender || !sender.active) throw new HttpError(409, 'SENDER_INACTIVE', 'The sender is missing or switched off');
    const content = await loadContent(q, send);
    const players = (await q.query(`SELECT player_first_name FROM mail_recipient_players WHERE recipient_id = $1 ORDER BY player_first_name, player_id`, [recipientId])).rows.map((p) => p.player_first_name as string);
    mail = buildMail(send, sender, content, { to: row.address, first_name: row.first_name, players, contactPointId: row.contact_point_id, sendId, recipientId }, { env: wd.env });
  } catch (e: any) {
    // Not a SES problem and not retryable by waiting: say why on the row and move on.
    await setRecipient(q, recipientId, 'sending', `status = 'failed', error = $2`, [`${e?.code ?? 'RENDER_FAILED'}: ${String(e?.message ?? e).slice(0, 300)}`]);
    return finish('failed');
  }

  let r;
  try {
    r = await sendViaSes(mail, { ses: deps.ses, limiter: deps.limiter, timeoutMs: deps.timeoutMs, env: wd.env, q });
  } catch (e) {
    if (!(e instanceof SesSendError)) { await giveBack(); throw e; } // our own bug or the database: let SQS retry, the row is pending again
    switch (e.kind) {
      case 'throttle':
        if (attempts >= MAX_TRIES) {
          await setRecipient(q, recipientId, 'sending', `status = 'failed', error = $2`, [`gave up after ${attempts} tries: ${e.message}`]);
          return finish('failed');
        }
        await giveBack();
        throw e; // SQS shows the message again after its visibility timeout (180 s): that is the backoff
      case 'rejected':
        await setRecipient(q, recipientId, 'sending', `status = 'failed', error = $2`, [e.message]);
        return finish('failed');
      case 'suspended': {
        await giveBack(`, enqueued_at = NULL`);
        await q.query(`UPDATE mail_sends SET status = 'paused', pause_reason = 'ses_suspended', updated_at = NOW() WHERE id = $1 AND status IN ('queued', 'sending')`, [sendId]);
        await setKill(q, true, `SES refused the account: ${e.message}`, 'worker');
        await sendLog(q, sendId, 'paused', { reason: 'ses_suspended', error: e.message }, 'worker');
        return 'suspended';
      }
      case 'ambiguous':
        // SES may have the mail. Leave the row `sending` and never retry: a duplicate to a parent is worse than a missing one.
        await q.query(`UPDATE mail_recipients SET error = $2, updated_at = NOW() WHERE id = $1`, [recipientId, e.message]);
        return 'ambiguous';
      default:
        await setRecipient(q, recipientId, 'sending', `status = 'failed', error = $2`, [e.message]);
        await q.query(`UPDATE mail_sends SET status = 'paused', pause_reason = 'ses_error', updated_at = NOW() WHERE id = $1 AND status IN ('queued', 'sending')`, [sendId]);
        await sendLog(q, sendId, 'paused', { reason: 'ses_error', error: e.message }, 'worker');
        return finish('failed');
    }
  }

  if (r.outcome === 'sent') {
    // The events worker (M7b) may already have moved the row to delivered, bounced or complained (SES can answer within milliseconds).
    // Keep that status, and still store the message id and the time.
    await q.query(
      `UPDATE mail_recipients SET status = CASE WHEN status = 'sending' THEN 'sent' ELSE status END, ses_message_id = $2, sent_at = COALESCE(sent_at, NOW()), error = NULL, updated_at = NOW()
       WHERE id = $1 AND status IN ('sending', 'delivered', 'bounced', 'complained')`, [recipientId, r.messageId]);
    return finish('sent');
  }
  if (r.outcome === 'dryrun') {
    await setRecipient(q, recipientId, 'sending', `status = 'dry'`);
    return finish('dry');
  }
  // blocked
  if (r.reason === 'not_allowlisted') {
    await setRecipient(q, recipientId, 'sending', `status = 'skipped', skip_reason = 'not_allowlisted'`);
    return finish('skipped_not_allowlisted');
  }
  if (r.reason === 'send_canceled') {
    await setRecipient(q, recipientId, 'sending', `status = 'skipped', skip_reason = 'canceled'`);
    return finish('skipped_canceled');
  }
  if (HOLD.includes(r.reason)) {
    await giveBack(`, enqueued_at = NULL`);
    return 'held';
  }
  await setRecipient(q, recipientId, 'sending', `status = 'failed', error = $2`, [`blocked: ${r.reason}`]);
  return finish('bad_message');
}

/** SQS entry (batch size 1). Returns normally on success, throws on failure (no partial-batch reporting, per the M1 handoff). */
export async function handleSqs(event: { Records: { body: string }[] }, wd: WorkerDeps = {}): Promise<Outcome[]> {
  const out: Outcome[] = [];
  for (const rec of event.Records) {
    const m = parseMessage(rec.body);
    if (!m) { console.error('mail send: dropped a message that is not {send_id, recipient_id}'); continue; }
    out.push(await processRecipient(m.send_id, m.recipient_id, wd));
  }
  return out;
}

export { clearContentCache };
