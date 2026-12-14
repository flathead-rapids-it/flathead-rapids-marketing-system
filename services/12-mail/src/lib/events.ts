// What SES tells us after a mail left: parse the event, write it once, and apply its effect on the recipient row and on the address.
// Used by src/worker/events.ts. SES is never called from here. Rules (design 5.1, 5.2, M5 and M7a handoffs):
//  - IDEMPOTENT: the event row (UNIQUE dedupe_key) and its effects are written in ONE transaction, so a repeat changes nothing
//    and a crash between the two cannot lose the effect.
//  - STATUS ONLY MOVES FORWARD: sent < delivered < bounced < complained. A late Delivery never undoes a bounce.
//  - A permanent bounce suppresses the address for ALL mail (guaranteed too). A complaint does the same (M5 decision).
//    Transient and undetermined bounces change nothing, until the 3rd one in 30 days on the same address.
//  - The recipient is found by ses_message_id, or by the recipient_id tag when the event beats the worker's own database write.
//  - A mail that is not one of our recipient rows (a test send) gets an event row and no effect. A test never suppresses anyone.
import type { Queryable, Store } from './db.js';
import { UUID_RE } from './ids.js';
import { sendLog } from './send-control.js';
import { addSuppression, contactById } from './suppress.js';
import { inTransaction } from './tx.js';

export type EventType = 'send' | 'delivery' | 'bounce' | 'complaint' | 'delivery_delay' | 'reject' | 'rendering_failure' | 'open' | 'click';

export interface ParsedEvent {
  type: EventType;
  messageId: string;
  /** The addresses the event is about. Open and click and send events name none (empty list = one row for the message). */
  addresses: string[];
  at: Date;
  tags: { send_id?: string; recipient_id?: string };
  detail: Record<string, unknown>;
  /** Per address key part that makes this event unique among the events of one message. */
  discriminator: string;
}

const TYPES: Record<string, EventType> = {
  send: 'send', delivery: 'delivery', bounce: 'bounce', complaint: 'complaint', deliverydelay: 'delivery_delay', reject: 'reject',
  renderingfailure: 'rendering_failure', open: 'open', click: 'click',
};

/** Thrown for a message that can never be handled (bad JSON, no message id). The worker logs it and the batch fails so SQS moves it to the DLQ. */
export class BadEvent extends Error {}

const norm = (a: unknown): string | null => (typeof a === 'string' && a.includes('@') ? a.trim().toLowerCase() : null);
const first = (v: unknown): string | undefined => (Array.isArray(v) ? v[0] : typeof v === 'string' ? v : undefined);
const asDate = (v: unknown, fallback: Date): Date => { const d = new Date(String(v ?? '')); return Number.isNaN(d.getTime()) ? fallback : d; };
const recipientsOf = (list: unknown, key = 'emailAddress'): string[] => (Array.isArray(list) ? list.map((r: any) => norm(r?.[key])).filter((a): a is string => !!a) : []);

/** The plain-text note SES publishes to the topic when an event destination is created or changed. It is not an event: the worker drops it. */
export const SES_VALIDATION_NOTE = 'Successfully validated SNS topic for Amazon SES event publishing.';
export const isSesValidationNote = (body: string): boolean => body.trim() === SES_VALIDATION_NOTE;

/** The SQS body: the SES event itself (raw delivery, how the stack is built), or an SNS envelope around it (raw delivery off). */
export function parseBody(body: string): any {
  let j: any;
  try { j = JSON.parse(body); } catch { throw new BadEvent('not JSON'); }
  if (j?.Type === 'Notification' && typeof j.Message === 'string') {
    try { j = JSON.parse(j.Message); } catch { throw new BadEvent('SNS Message is not JSON'); }
  }
  if (!j || typeof j !== 'object') throw new BadEvent('not an object');
  return j;
}

/** Returns null for an event type we do not store (a subscription confirmation, a type added by SES later). Throws BadEvent when the shape is wrong. */
export function parseEvent(j: any, now = new Date()): ParsedEvent | null {
  const raw = String(j.eventType ?? j.notificationType ?? '').replace(/\s+/g, '').toLowerCase();
  const type = TYPES[raw];
  if (!type) return null;
  const mail = j.mail;
  if (typeof mail?.messageId !== 'string' || !mail.messageId) throw new BadEvent('no mail.messageId');
  const tags = { send_id: first(mail.tags?.send_id), recipient_id: first(mail.tags?.recipient_id) };
  const at = (v: unknown) => asDate(v, asDate(mail.timestamp, now));
  const dest = recipientsOf(mail.destination?.map((a: string) => ({ emailAddress: a })));
  const base = { type, messageId: mail.messageId, tags };
  switch (type) {
    case 'bounce': {
      const b = j.bounce ?? {};
      const addrs = recipientsOf(b.bouncedRecipients);
      return { ...base, addresses: addrs.length ? addrs : dest, at: at(b.timestamp), discriminator: String(b.feedbackId ?? b.timestamp ?? ''),
        detail: { bounce_type: b.bounceType ?? null, sub_type: b.bounceSubType ?? null, diagnostic: String(b.bouncedRecipients?.[0]?.diagnosticCode ?? '').slice(0, 300) || null } };
    }
    case 'complaint': {
      const c = j.complaint ?? {};
      const addrs = recipientsOf(c.complainedRecipients);
      return { ...base, addresses: addrs.length ? addrs : dest, at: at(c.timestamp), discriminator: String(c.feedbackId ?? c.timestamp ?? ''),
        detail: { feedback_type: c.complaintFeedbackType ?? null, sub_type: c.complaintSubType ?? null } };
    }
    case 'delivery': {
      const d = j.delivery ?? {};
      const addrs = recipientsOf((d.recipients ?? []).map((a: string) => ({ emailAddress: a })));
      return { ...base, addresses: addrs.length ? addrs : dest, at: at(d.timestamp), discriminator: '', detail: { smtp: String(d.smtpResponse ?? '').slice(0, 120) || null } };
    }
    case 'delivery_delay': {
      const d = j.deliveryDelay ?? {};
      const addrs = recipientsOf(d.delayedRecipients);
      return { ...base, addresses: addrs.length ? addrs : dest, at: at(d.timestamp), discriminator: String(d.timestamp ?? ''), detail: { delay_type: d.delayType ?? null, expiration: d.expirationTime ?? null } };
    }
    case 'reject':
      return { ...base, addresses: dest, at: at(mail.timestamp), discriminator: '', detail: { reason: String(j.reject?.reason ?? '').slice(0, 200) || null } };
    case 'rendering_failure':
      return { ...base, addresses: dest, at: at(mail.timestamp), discriminator: '', detail: { error: String(j.failure?.errorMessage ?? '').slice(0, 200) || null } };
    case 'open': {
      const o = j.open ?? {};
      return { ...base, addresses: [], at: at(o.timestamp), discriminator: String(o.timestamp ?? ''), detail: {} };
    }
    case 'click': {
      const c = j.click ?? {};
      return { ...base, addresses: [], at: at(c.timestamp), discriminator: `${c.timestamp ?? ''}:${c.link ?? ''}`, detail: { link: String(c.link ?? '').slice(0, 500) || null } };
    }
    default:
      return { ...base, addresses: dest, at: at(mail.timestamp), discriminator: '', detail: {} };
  }
}

// ---------------------------------------------------------------- applying

interface Rec { id: string; send_id: string; address_norm: string; channel: string; contact_point_id: string | null; greeting_person_id: string | null; status: string; ses_message_id: string | null }

const REC_COLS = 'id, send_id, address_norm, channel, contact_point_id, greeting_person_id, status, ses_message_id';

async function findRecipient(q: Queryable, e: ParsedEvent): Promise<Rec | null> {
  const byMsg = (await q.query(`SELECT ${REC_COLS} FROM mail_recipients WHERE ses_message_id = $1`, [e.messageId])).rows[0];
  if (byMsg) return byMsg;
  const { recipient_id, send_id } = e.tags;
  if (recipient_id && send_id && UUID_RE.test(recipient_id) && UUID_RE.test(send_id)) {
    const byTag = (await q.query(`SELECT ${REC_COLS} FROM mail_recipients WHERE id = $1 AND send_id = $2`, [recipient_id, send_id])).rows[0];
    // The event can beat the worker's own write of the message id. Keep it, so later events match by id.
    if (byTag && (!byTag.ses_message_id || byTag.ses_message_id === e.messageId)) return byTag;
  }
  return null;
}

/** Statuses a recipient may be moved FROM to reach the target. Anything else is left alone (forward only). */
const BELOW: Record<'delivered' | 'bounced' | 'complained', string[]> = {
  delivered: ['sending', 'sent', 'unknown'],
  bounced: ['sending', 'sent', 'unknown', 'delivered'],
  complained: ['sending', 'sent', 'unknown', 'delivered', 'bounced'],
};

async function advance(q: Queryable, r: Rec, to: 'delivered' | 'bounced' | 'complained', e: ParsedEvent): Promise<void> {
  // ses_message_id and sent_at are filled when the worker has not written them yet (the event arrived first).
  await q.query(
    `UPDATE mail_recipients SET status = $2, ses_message_id = COALESCE(ses_message_id, $4), sent_at = COALESCE(sent_at, $5), updated_at = NOW() WHERE id = $1 AND status = ANY($3::text[])`,
    [r.id, to, BELOW[to], e.messageId, e.at]);
  await q.query(`UPDATE mail_recipients SET ses_message_id = $2 WHERE id = $1 AND ses_message_id IS NULL`, [r.id, e.messageId]);
}

async function suppress(q: Queryable, r: Rec, source: 'bounce' | 'complaint', text: string): Promise<void> {
  const contact = r.contact_point_id
    ? await contactById(q, r.contact_point_id)
    : (await q.query(`SELECT id, channel, address, address_norm FROM contact_points WHERE channel = $1 AND address_norm = $2`, [r.channel, r.address_norm])).rows[0] ?? null;
  if (!contact) throw new Error(`no contact point for recipient ${r.id}: cannot suppress`); // never drop a suppression silently: the batch is retried
  // reason_code has no bounce value (migration 007 CHECK, and DSQL cannot change it). `other` plus the text says what happened.
  await addSuppression(q, { contact, scope: 'all', source, reason_code: 'other', reason_text: text, send_id: r.send_id, set_by: null, person_id: r.greeting_person_id });
}

export const SOFT_BOUNCE_LIMIT = 3;
export const SOFT_BOUNCE_DAYS = 30;
/** The reputation guard (design 8.2). Below MIN_SAMPLE mails there are too few to judge, so one early bounce cannot stop a send. */
export const GUARD = { minSample: 50, bounceRate: 0.05, complaintRate: 0.003 } as const;

/** Pauses a live send whose permanent bounce rate or complaint rate is over the limit. A person decides: resume or cancel. */
export async function reputationGuard(q: Queryable, sendId: string): Promise<'bounce_rate' | 'complaint_rate' | null> {
  const c = (await q.query(
    `SELECT COUNT(*) FILTER (WHERE status IN ('sent', 'delivered', 'bounced', 'complained'))::int AS mailed,
            COUNT(*) FILTER (WHERE status = 'bounced')::int AS bounced, COUNT(*) FILTER (WHERE status = 'complained')::int AS complained
     FROM mail_recipients WHERE send_id = $1`, [sendId])).rows[0];
  if (!c || c.mailed < GUARD.minSample) return null;
  const reason = c.complained / c.mailed > GUARD.complaintRate ? 'complaint_rate' : c.bounced / c.mailed > GUARD.bounceRate ? 'bounce_rate' : null;
  if (!reason) return null;
  const up = await q.query(
    `UPDATE mail_sends SET status = 'paused', pause_reason = $2, paused_by = 'events', updated_at = NOW() WHERE id = $1 AND status IN ('queued', 'sending')`, [sendId, reason]);
  if (up.rowCount) await sendLog(q, sendId, 'paused', { reason, mailed: c.mailed, bounced: c.bounced, complained: c.complained }, 'events');
  return reason;
}

const key = (e: ParsedEvent, addr: string) => [e.type, e.messageId, addr, e.discriminator].join(':');

async function applyOne(q: Queryable, e: ParsedEvent, addr: string, r: Rec | null): Promise<boolean> {
  const ins = await q.query(
    `INSERT INTO mail_events (send_id, recipient_id, channel, event_type, address_norm, ses_message_id, dedupe_key, occurred_at, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [r?.send_id ?? null, r?.id ?? null, r?.channel ?? 'email', e.type, addr || r?.address_norm || null, e.messageId, key(e, addr), e.at, JSON.stringify(e.detail)]);
  if (!ins.rows[0]) return false; // seen before: no effect, not even a second look
  if (!r) return true; // not one of our recipient rows: event only
  switch (e.type) {
    case 'delivery':
      await advance(q, r, 'delivered', e);
      break;
    case 'bounce': {
      const hard = e.detail.bounce_type === 'Permanent';
      if (hard) {
        await advance(q, r, 'bounced', e);
        await suppress(q, r, 'bounce', `hard bounce ${e.detail.sub_type ?? ''}`.trim());
        await reputationGuard(q, r.send_id);
        break;
      }
      // Transient or undetermined: the mail may still arrive later. Count the soft bounces of this address.
      const n = (await q.query(
        `SELECT COUNT(*)::int AS n FROM mail_events WHERE address_norm = $1 AND event_type = 'bounce' AND detail->>'bounce_type' IS DISTINCT FROM 'Permanent'
           AND occurred_at > $2::timestamptz - $3::int * INTERVAL '1 day' AND occurred_at <= $2::timestamptz`, [r.address_norm, e.at, SOFT_BOUNCE_DAYS])).rows[0].n;
      if (n >= SOFT_BOUNCE_LIMIT) await suppress(q, r, 'bounce', `repeated soft bounce (${n} in ${SOFT_BOUNCE_DAYS} days)`);
      break;
    }
    case 'complaint':
      // "not-spam" is the reverse of a complaint (a person moved the mail out of spam). Record it, change nothing.
      if (e.detail.feedback_type === 'not-spam') break;
      await advance(q, r, 'complained', e);
      await suppress(q, r, 'complaint', `complaint ${e.detail.feedback_type ?? ''}`.trim());
      await reputationGuard(q, r.send_id);
      break;
    case 'reject':
    case 'rendering_failure':
      // SES refused to send it. It never left, so a row that says sent is wrong. `failed` is below nothing the events can reach, so only these rows move.
      await q.query(`UPDATE mail_recipients SET status = 'failed', error = $2, updated_at = NOW() WHERE id = $1 AND status IN ('sending', 'sent', 'unknown')`, [r.id, `${e.type}: ${String(e.detail.reason ?? e.detail.error ?? '')}`.slice(0, 300)]);
      await sendLog(q, r.send_id, 'ses_' + e.type, { recipient_id: r.id }, 'events');
      break;
    default:
      break; // send, delivery_delay, open, click: the event row is the record
  }
  return true;
}

/** Writes one SES event and its effects. One transaction per event. Returns how many address rows were new. */
export async function applyEvent(store: Store, e: ParsedEvent): Promise<number> {
  return inTransaction(store, async (q) => {
    const r = await findRecipient(q, e);
    let fresh = 0;
    // open, click and send name no address: one row for the message, about the recipient we found.
    const addrs = e.addresses.length ? e.addresses : [''];
    for (const addr of addrs) if (await applyOne(q, e, addr, r)) fresh++;
    return fresh;
  });
}
