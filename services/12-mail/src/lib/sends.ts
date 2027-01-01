// Everything about a send that is not HTTP and not SES: reading it, resolving its audience, freezing the audience into
// recipient rows, putting the rows on the queue, and the list of reasons a send cannot start.
// The review screen and the start button both use planAudience() and blockers(), so the numbers a person confirms are the numbers sent.
import { isDeepStrictEqual } from 'node:util';
import { parseRule, resolveAudience, DELIVER_TO, type AudienceResult, type DeliverTo, type Rule } from './audience.js';
import { today } from './clock.js';
import type { Queryable, Store } from './db.js';
import { badRequest, conflict, HttpError, notFound, unprocessable } from './errors.js';
import { uuid } from './ids.js';
import { getQueue, type QueueLike } from './queue.js';
import { configSetFor, fromAddresses, sendMode } from './ses.js';
import { isKilled, sendLog } from './send-control.js';
import { getSender, loadContent, publicBase } from './send-message.js';
import { canMove, type SendStatus } from './send-state.js';
import { DbSuppressions } from './send-suppressions.js';
import { getSetting } from './settings.js';
import { loadKeys } from './token.js';
import { inTransaction } from './tx.js';
import { assertApproved, getTemplateVersion, kindName, typeMismatchText } from './templates.js';
import { bodyObject, date, oneOf, onlyKeys, text } from './validate.js';

export const SEND_COLS = 'id, name, type, status, purpose, sender_id, content_version_id, email_template_version_id, subject, preheader, audience, channels, recipient_count, frozen_at, scheduled_at, started_at, finished_at, test_sent_at, pause_reason, paused_by, error, created_by, updated_by, created_at, updated_at';

export interface Send {
  id: string; name: string; type: 'marketing' | 'guaranteed'; status: SendStatus; purpose: string | null; sender_id: string;
  content_version_id: string; email_template_version_id: string; subject: string; preheader: string;
  audience: StoredAudience; channels: string[]; recipient_count: number | null; frozen_at: string | null; test_sent_at: string | null;
  [k: string]: any;
}

export interface StoredAudience {
  deliver_to: DeliverTo;
  rule: Rule;
  as_of?: string;
  /** Where the rule came from, for display. The rule itself is copied, so editing a segment later does not change this send. */
  source?: { segment_id?: string; group_id?: string };
}

export async function getSend(q: Queryable, id: string): Promise<Send> {
  const s = (await q.query(`SELECT ${SEND_COLS} FROM mail_sends WHERE id = $1`, [id])).rows[0];
  if (!s) throw notFound('Send');
  return s;
}

/** The audience part of a create request: one of segment_id | group_id | rule, plus deliver_to and as_of. Ids are checked. */
export async function parseAudienceBody(q: Queryable, raw: unknown): Promise<StoredAudience> {
  const b = bodyObject(raw);
  onlyKeys(b, ['segment_id', 'group_id', 'rule', 'deliver_to', 'as_of']);
  if (['segment_id', 'group_id', 'rule'].filter((k) => b[k] != null).length !== 1) throw badRequest('audience needs exactly one of segment_id, group_id or rule');
  let deliver_to = oneOf(b.deliver_to, 'audience.deliver_to', DELIVER_TO);
  let rule: Rule;
  let source: StoredAudience['source'];
  if (b.segment_id != null) {
    const id = uuid(b.segment_id, 'audience.segment_id');
    const seg = (await q.query('SELECT deliver_to, rule FROM mail_segments WHERE id = $1', [id])).rows[0];
    if (!seg) throw unprocessable('UNKNOWN_SEGMENT', 'audience.segment_id does not exist');
    rule = parseRule(seg.rule);
    deliver_to ??= seg.deliver_to;
    source = { segment_id: id };
  } else if (b.group_id != null) {
    const id = uuid(b.group_id, 'audience.group_id');
    const g = (await q.query('SELECT deliver_to FROM mail_groups WHERE id = $1', [id])).rows[0];
    if (!g) throw unprocessable('UNKNOWN_GROUP', 'audience.group_id does not exist');
    rule = { group_id: id };
    deliver_to ??= g.deliver_to;
    source = { group_id: id };
  } else {
    rule = parseRule(b.rule);
  }
  const as_of = date(b.as_of, 'audience.as_of');
  return { deliver_to: deliver_to ?? 'contacts', rule, ...(as_of ? { as_of } : {}), ...(source ? { source } : {}) };
}

/** Resolves the audience of a send NOW, with the real suppression table. Reads only. */
export function planAudience(q: Queryable, send: Pick<Send, 'audience' | 'type' | 'channels'>): Promise<AudienceResult> {
  const a = send.audience;
  const rule: Rule = a.as_of ? { ...a.rule, as_of: a.as_of } : a.rule;
  return resolveAudience(q, { deliver_to: a.deliver_to, rule, type: send.type, channels: send.channels, today: today() }, { suppressions: new DbSuppressions(q) });
}

// ---------------------------------------------------------------- freeze

const CHUNK = 100; // recipients per transaction: each row is about 4 index writes on DSQL, the limit is 3,000 per transaction

const placeholders = (rows: number, cols: number): string =>
  Array.from({ length: rows }, (_, r) => `(${Array.from({ length: cols }, (_, c) => `$${r * cols + c + 1}`).join(', ')})`).join(', ');

/**
 * Copies the audience into mail_recipients (and mail_recipient_players), then marks the send frozen and queued.
 * Re-runnable: a row that exists is kept (ON CONFLICT DO NOTHING), so a crash half way and a second call end in the same rows.
 * Skipped addresses are written too, with their reason, so every number on a report adds up.
 */
export class FreezeDeferred extends Error {}

export async function freezeSend(store: Store, send: Send, plan: AudienceResult, actor: string, opts: { deadline?: number } = {}): Promise<void> {
  const cp = new Map<string, string>();
  const norms = [...new Set([...plan.addresses, ...plan.skipped].map((a) => a.address_norm))];
  for (let i = 0; i < norms.length; i += 500) {
    const { rows } = await store.query(`SELECT id, channel, address_norm FROM contact_points WHERE address_norm = ANY($1::text[])`, [norms.slice(i, i + 500)]);
    for (const r of rows) cp.set(`${r.channel}\u0000${r.address_norm}`, r.id);
  }

  type Row = { channel: string; address: string; address_norm: string; greeting: string | null; first_name: string | null; status: string; skip: string | null; players: typeof plan.addresses[number]['players'] };
  const rows: Row[] = [
    ...plan.addresses.map((a) => ({ channel: a.channel, address: a.address, address_norm: a.address_norm, greeting: a.greeting_person_id, first_name: a.first_name, status: 'pending', skip: null, players: a.players })),
    ...plan.skipped.map((s) => ({ channel: s.channel, address: s.address_norm, address_norm: s.address_norm, greeting: null, first_name: null, status: 'skipped', skip: s.reason, players: [] })),
  ];
  for (let i = 0; i < rows.length; i += CHUNK) {
    if (opts.deadline && Date.now() > opts.deadline) throw new FreezeDeferred('out of time: the next run continues');
    const chunk = rows.slice(i, i + CHUNK);
    await inTransaction(store, async (q) => {
      const params: unknown[] = [];
      for (const r of chunk) params.push(send.id, r.channel, r.address, r.address_norm, cp.get(`${r.channel}\u0000${r.address_norm}`) ?? null, r.greeting, r.first_name, r.status, r.skip);
      const ins = await q.query(
        `INSERT INTO mail_recipients (send_id, channel, address, address_norm, contact_point_id, greeting_person_id, first_name, status, skip_reason)
         VALUES ${placeholders(chunk.length, 9)} ON CONFLICT (send_id, channel, address_norm) DO NOTHING RETURNING id, channel, address_norm`, params);
      const ids = new Map<string, string>(ins.rows.map((r: any) => [`${r.channel}\u0000${r.address_norm}`, r.id]));
      const pp: unknown[] = [];
      let n = 0;
      for (const r of chunk) {
        const rid = ids.get(`${r.channel}\u0000${r.address_norm}`);
        if (!rid) continue; // existed before: its player rows exist too (same transaction as the row)
        for (const p of r.players) { pp.push(rid, send.id, p.player_id, p.first_name, p.link_id, p.person_id); n++; }
      }
      if (n) await q.query(`INSERT INTO mail_recipient_players (recipient_id, send_id, player_id, player_first_name, link_id, person_id) VALUES ${placeholders(n, 6)} ON CONFLICT (recipient_id, player_id) DO NOTHING`, pp);
    });
  }
  await inTransaction(store, async (q) => {
    const up = await q.query(
      `UPDATE mail_sends SET frozen_at = NOW(), recipient_count = $2, status = 'queued', started_at = COALESCE(started_at, NOW()), updated_by = $3, updated_at = NOW()
       WHERE id = $1 AND frozen_at IS NULL AND status IN ('draft', 'scheduled')`, [send.id, plan.addresses.length, actor]);
    if (up.rowCount) await sendLog(q, send.id, 'frozen', { to_mail: plan.addresses.length, skipped: plan.skipped.length, as_of: plan.as_of }, actor);
  });
}

// ---------------------------------------------------------------- queue

/**
 * Puts every pending, not-yet-queued recipient on the queue, then moves the send from queued to sending.
 * Safe to call again (start, resume): rows already on the queue are not queued twice, rows a paused worker gave back are.
 * shortcut: if the process dies between the queue accepting a batch and the row update, that batch is queued twice on the next call.
 * The worker claims a row before it sends, so a double message sends nothing twice.
 */
export async function enqueueSend(store: Store, sendId: string, queue: QueueLike | null = getQueue()): Promise<{ enqueued: number; remaining: number }> {
  if (!queue) throw new HttpError(503, 'QUEUE_NOT_CONFIGURED', 'MAIL_SEND_QUEUE_URL is not set');
  let enqueued = 0;
  for (;;) {
    const s = (await store.query('SELECT status FROM mail_sends WHERE id = $1', [sendId])).rows[0];
    if (!s || (s.status !== 'queued' && s.status !== 'sending')) break;
    const { rows } = await store.query(`SELECT id FROM mail_recipients WHERE send_id = $1 AND status = 'pending' AND enqueued_at IS NULL ORDER BY id LIMIT 100`, [sendId]);
    if (!rows.length) break;
    const ids: string[] = rows.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 10) await queue.sendBatch(ids.slice(i, i + 10).map((id) => JSON.stringify({ send_id: sendId, recipient_id: id })));
    await store.query(`UPDATE mail_recipients SET enqueued_at = NOW(), updated_at = NOW() WHERE id = ANY($1::uuid[]) AND status = 'pending' AND enqueued_at IS NULL`, [ids]);
    enqueued += ids.length;
  }
  const remaining = Number((await store.query(`SELECT COUNT(*)::int AS n FROM mail_recipients WHERE send_id = $1 AND status = 'pending' AND enqueued_at IS NULL`, [sendId])).rows[0].n);
  if (!remaining) {
    await store.query(`UPDATE mail_sends SET status = 'sending', updated_at = NOW() WHERE id = $1 AND status = 'queued'`, [sendId]);
    await finishIfDone(store, sendId);
  }
  return { enqueued, remaining };
}

/** sent when no recipient is pending or sending. A row stuck in `sending` keeps the send open until the sweeper (M7b) turns it into `unknown`. */
export async function finishIfDone(q: Queryable, sendId: string): Promise<boolean> {
  const r = await q.query(
    `UPDATE mail_sends SET status = 'sent', finished_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND status IN ('queued', 'sending') AND frozen_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM mail_recipients WHERE send_id = $1 AND status IN ('pending', 'sending'))`, [sendId]);
  return !!r.rowCount;
}

/** Moves a send along an allowed arrow. 409 when the arrow does not exist or somebody else moved it first. */
export async function moveSend(q: Queryable, send: Pick<Send, 'id' | 'status'>, to: SendStatus, extra: { reason?: string | null; actor: string }): Promise<void> {
  if (!canMove(send.status, to)) throw new HttpError(409, 'BAD_STATE', `A send that is ${send.status} cannot become ${to}`);
  const r = await q.query(
    `UPDATE mail_sends SET status = $2, pause_reason = $3, paused_by = $4, updated_by = $4, updated_at = NOW() WHERE id = $1 AND status = $5`,
    [send.id, to, to === 'paused' ? extra.reason ?? null : null, extra.actor, send.status]);
  if (!r.rowCount) throw new HttpError(409, 'BAD_STATE', 'The send changed while you were looking. Reload it.');
}

// ---------------------------------------------------------------- what stops a send

export interface Blocker { code: string; message: string; status: number }
const B = (code: string, message: string, status = 409): Blocker => ({ code, message, status });

/** Cheap checks that do not need the audience. Used by create (to refuse early) and by blockers(). */
export async function inputBlockers(q: Queryable, send: Send, env: NodeJS.ProcessEnv = process.env, opts: { tokenKey?: boolean } = {}): Promise<Blocker[]> {
  const out: Blocker[] = [];
  const cv = (await q.query('SELECT lint FROM message_content_versions WHERE id = $1', [send.content_version_id])).rows[0];
  if (!cv) out.push(B('UNKNOWN_CONTENT_VERSION', 'The pinned content version does not exist', 422));
  else if (cv.lint?.ok !== true) out.push(B('CONTENT_LINT_ERRORS', 'The content has lint errors. Fix them and make a new send.', 422));
  try {
    await loadContent(q, send);
  } catch (e) {
    if (e instanceof HttpError) out.push(B(e.code, e.message, e.status));
    else out.push(B('RENDER_FAILED', 'The mail could not be rendered', 422));
  }
  const sender = await getSender(q, send.sender_id);
  if (!sender) out.push(B('UNKNOWN_SENDER', 'The sender does not exist', 422));
  else {
    if (!sender.active) out.push(B('SENDER_INACTIVE', 'The sender is switched off', 422));
    if (sender.kind !== send.type) out.push(B('SENDER_TYPE_MISMATCH', `This email is a "${kindName(send.type)}" email, but the From address is for "${kindName(sender.kind)}" emails. Pick a "${kindName(send.type)}" From address.`, 422));
    if (sender.channel !== 'email') out.push(B('CHANNEL_NOT_ENABLED', 'That sender is not an email sender', 422));
    if (!fromAddresses(env).includes(sender.from_address.toLowerCase())) out.push(B('FROM_NOT_ALLOWED', 'The sender address is not in MAIL_FROM_ADDRESSES'));
  }
  if (!configSetFor(send.type, env)) out.push(B('CONFIG_SET_MISSING', `No SES configuration set is set for ${send.type} mail`));
  if (send.type === 'guaranteed' && !send.purpose) out.push(B('PURPOSE_REQUIRED', 'A guaranteed send needs a typed purpose', 422));
  if (send.type === 'marketing') {
    if (!publicBase(env)) out.push(B('PUBLIC_BASE_URL_MISSING', 'MAIL_PUBLIC_BASE_URL is not set to an https address: a marketing mail has no unsubscribe link without it'));
    if (opts.tokenKey !== false && !loadKeys(env).length) out.push(B('TOKEN_KEY_MISSING', 'MAIL_TOKEN_KEY is not set: unsubscribe links cannot be signed'));
  }
  return out;
}

/**
 * Edit a draft send (PATCH /sends/:id). Only an unfrozen draft can change; anything else is 409 BAD_STATE.
 * Changing the content version recopies subject, preheader and the layout version from it. Changing the sender, the content or the
 * audience clears test_sent_at, because the test no longer shows what would be sent. Name and purpose alone leave it.
 */
export async function editDraft(q: Store, id: string, raw: unknown, actor: string): Promise<Send> {
  const b = bodyObject(raw);
  onlyKeys(b, ['name', 'sender_id', 'content_version_id', 'audience', 'purpose']);
  if (!Object.keys(b).length) throw badRequest('Send at least one of name, sender_id, content_version_id, audience, purpose');
  const send = await getSend(q, id);
  if (send.status !== 'draft' || send.frozen_at) throw conflict('BAD_STATE', `A send that is ${send.frozen_at && send.status === 'draft' ? 'frozen' : send.status} cannot be edited. Only a draft can.`);

  const sets: string[] = [];
  const vals: unknown[] = [id];
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  const changed: string[] = [];
  let resetTest = false;

  if (b.name !== undefined) { const name = text(b.name, 'name', { required: true, max: 160 }); set('name', name); if (name !== send.name) changed.push('name'); }
  if (b.purpose !== undefined) {
    const purpose = text(b.purpose, 'purpose', { max: 200 }) ?? null;
    if (send.type === 'guaranteed' && (!purpose || purpose.length < 5)) throw badRequest('A guaranteed send needs a typed purpose (at least 5 characters): why must everyone get it?', 'PURPOSE_REQUIRED');
    if (send.type === 'marketing' && purpose) throw badRequest('purpose is only for guaranteed sends');
    set('purpose', purpose);
    if (purpose !== send.purpose) changed.push('purpose');
  }
  if (b.sender_id !== undefined) {
    const senderId = uuid(b.sender_id, 'sender_id');
    if (!(await getSender(q, senderId))) throw unprocessable('UNKNOWN_SENDER', 'sender_id does not exist');
    set('sender_id', senderId);
    if (senderId !== send.sender_id) { changed.push('sender_id'); resetTest = true; }
  }
  if (b.content_version_id !== undefined) {
    const versionId = uuid(b.content_version_id, 'content_version_id');
    const cv = (await q.query(`SELECT id, subject, preheader, email_template_version_id FROM message_content_versions WHERE id = $1`, [versionId])).rows[0];
    if (!cv) throw unprocessable('UNKNOWN_CONTENT_VERSION', 'content_version_id does not exist');
    const { v, kind } = await getTemplateVersion(q, cv.email_template_version_id);
    if (kind !== send.type) throw unprocessable('TYPE_MISMATCH', typeMismatchText(kind, send.type));
    assertApproved(kind, v);
    set('content_version_id', versionId);
    set('email_template_version_id', cv.email_template_version_id);
    set('subject', cv.subject);
    set('preheader', cv.preheader);
    if (versionId !== send.content_version_id) { changed.push('content_version_id'); resetTest = true; }
  }
  if (b.audience !== undefined) {
    const audience = await parseAudienceBody(q, b.audience);
    set('audience', JSON.stringify(audience));
    if (!isDeepStrictEqual(audience, send.audience)) { changed.push('audience'); resetTest = true; }
  }
  if (resetTest) sets.push('test_sent_at = NULL');
  vals.push(actor);

  return inTransaction(q, async (t) => {
    const r = await t.query(
      `UPDATE mail_sends SET ${sets.join(', ')}, updated_by = $${vals.length}, updated_at = NOW() WHERE id = $1 AND status = 'draft' AND frozen_at IS NULL RETURNING ${SEND_COLS}`, vals);
    if (!r.rows[0]) throw conflict('BAD_STATE', 'This send changed while you were editing it. Reload it.');
    await sendLog(t, id, 'edited', { changed, test_cleared: resetTest && !!send.test_sent_at }, actor);
    return r.rows[0] as Send;
  });
}

/** Sent today, by the club's clock, across every send. Dry rows and skipped rows do not count. */
export async function sentToday(q: Queryable): Promise<number> {
  const zone = await getSetting(q, 'timezone');
  const r = await q.query(
    `SELECT COUNT(*)::int AS n FROM mail_recipients WHERE status IN ('sent', 'delivered', 'bounced', 'complained') AND (sent_at AT TIME ZONE $1)::date = $2::date`, [zone, today(zone)]);
  return Number(r.rows[0].n);
}

/** Every reason this send cannot start now, in the order a person should fix them. Empty list = it can start. */
export async function blockers(q: Queryable, send: Send, plan: AudienceResult | null, env: NodeJS.ProcessEnv = process.env, opts: { tokenKey?: boolean } = {}): Promise<Blocker[]> {
  const out: Blocker[] = [];
  if (sendMode(env).mode === 'off') out.push(B('SEND_MODE_OFF', 'Sending is switched off (MAIL_SEND_MODE is off)'));
  if (await isKilled(q)) out.push(B('KILL_SWITCH_ON', 'The kill switch is on. An admin must turn it off.'));
  if (!['draft', 'scheduled', 'queued', 'sending'].includes(send.status)) out.push(B('BAD_STATE', `A send that is ${send.status} cannot be started`));
  if (!send.frozen_at) {
    if (!send.test_sent_at) out.push(B('TEST_SEND_REQUIRED', 'Send a test of this mail first'));
    out.push(...(await inputBlockers(q, send, env, opts)));
    if (plan) {
      if (!plan.suppression_checked) out.push(B('SUPPRESSION_NOT_CHECKED', 'Opt-outs and bounces were not checked', 500));
      if (plan.empty) out.push(B('EMPTY_AUDIENCE', 'Nobody would get this mail. Check the audience.', 422));
      const cap = Number(await getSetting(q, 'daily_cap'));
      const used = await sentToday(q);
      if (plan.addresses.length && used + plan.addresses.length > cap) out.push(B('DAILY_CAP_EXCEEDED', `Today's limit is ${cap}. ${used} already sent, this send would add ${plan.addresses.length}.`));
    }
  }
  return out;
}
