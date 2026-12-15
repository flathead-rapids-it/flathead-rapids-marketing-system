// Sends (M7a): create, review, test send, start, pause, resume, cancel, status, and the global kill switch.
// Sending itself happens in the queue worker (src/worker/send.ts) through the one gate in lib/ses.ts. Nothing here talks to SES
// except the test send, and that goes through the same gate. Scheduling and the sweeper are M7b.
import { Router } from 'express';
import { actorOf, adminOnly, staff } from '../lib/auth.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, HttpError, unprocessable } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { getQueue } from '../lib/queue.js';
import { isAllowListed, sendMode, sendViaSes, SesSendError } from '../lib/ses.js';
import { killState, sendLog, setKill } from '../lib/send-control.js';
import { sendDeps } from '../lib/send-deps.js';
import { buildMail, getSender, loadContent } from '../lib/send-message.js';
import { LIVE_STATUSES } from '../lib/send-state.js';
import { blockers, editDraft, enqueueSend, freezeSend, getSend, inputBlockers, moveSend, parseAudienceBody, planAudience, sentToday, SEND_COLS, type Blocker, type Send } from '../lib/sends.js';
import { getSetting } from '../lib/settings.js';
import { getTemplateVersion, assertApproved } from '../lib/templates.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, int, normEmail, oneOf, onlyKeys, text } from '../lib/validate.js';

export const router = Router();

const LIST_CAP = 200;
const cut = <T>(list: T[]) => ({ items: list.slice(0, LIST_CAP), total: list.length, truncated: list.length > LIST_CAP });

function refuse(b: Blocker): never {
  throw new HttpError(b.status, b.code, b.message);
}

async function counts(sendId: string) {
  const { rows } = await getStore().query(`SELECT status, skip_reason, COUNT(*)::int AS n FROM mail_recipients WHERE send_id = $1 GROUP BY status, skip_reason`, [sendId]);
  const by_status: Record<string, number> = {};
  const skipped_by_reason: Record<string, number> = {};
  for (const r of rows) {
    by_status[r.status] = (by_status[r.status] ?? 0) + r.n;
    if (r.skip_reason) skipped_by_reason[r.skip_reason] = (skipped_by_reason[r.skip_reason] ?? 0) + r.n;
  }
  return { by_status, skipped_by_reason };
}

// ---------------------------------------------------------------- create and read

router.post('/sends', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'type', 'sender_id', 'content_version_id', 'audience', 'channels', 'purpose']);
  const name = text(b.name, 'name', { required: true, max: 160 })!;
  const type = oneOf(b.type, 'type', ['marketing', 'guaranteed'] as const, { required: true })!;
  const channels = b.channels === undefined ? ['email'] : Array.isArray(b.channels) && b.channels.length && b.channels.every((c) => typeof c === 'string') ? [...new Set(b.channels as string[])] : (() => { throw badRequest('channels must be a list of text'); })();
  if (channels.some((c) => c !== 'email')) throw unprocessable('CHANNEL_NOT_ENABLED', 'Only email is enabled. Text messages (sms) are not enabled.');
  const purpose = text(b.purpose, 'purpose', { max: 200 });
  if (type === 'guaranteed' && (!purpose || purpose.length < 5)) throw badRequest('A guaranteed send needs a typed purpose (at least 5 characters): why must everyone get it?', 'PURPOSE_REQUIRED');
  if (type === 'marketing' && purpose) throw badRequest('purpose is only for guaranteed sends');
  const senderId = uuid(b.sender_id, 'sender_id');
  const versionId = uuid(b.content_version_id, 'content_version_id');

  const q = getStore();
  const cv = (await q.query(`SELECT id, subject, preheader, email_template_version_id FROM message_content_versions WHERE id = $1`, [versionId])).rows[0];
  if (!cv) throw unprocessable('UNKNOWN_CONTENT_VERSION', 'content_version_id does not exist');
  const { v, kind } = await getTemplateVersion(q, cv.email_template_version_id);
  if (kind !== type) throw unprocessable('TYPE_MISMATCH', `This content uses a ${kind} layout, so it can only be a ${kind} send`);
  assertApproved(kind, v);
  const sender = await getSender(q, senderId);
  if (!sender) throw unprocessable('UNKNOWN_SENDER', 'sender_id does not exist');
  const audience = await parseAudienceBody(q, b.audience);

  const actor = actorOf(req);
  const row = await inTransaction(q, async (t) => {
    const ins = await t.query(
      `INSERT INTO mail_sends (name, type, purpose, sender_id, content_version_id, email_template_version_id, subject, preheader, audience, channels, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING ${SEND_COLS}`,
      [name, type, purpose ?? null, senderId, versionId, cv.email_template_version_id, cv.subject, cv.preheader, JSON.stringify(audience), JSON.stringify(channels), actor]);
    await sendLog(t, ins.rows[0].id, 'created', { type, content_version_id: versionId, sender_id: senderId }, actor);
    return ins.rows[0] as Send;
  });
  // Tell the person now what would stop this send, so they fix it before the review screen.
  const problems = await inputBlockers(q, row);
  res.status(201).json({ data: row, problems });
}));

// Edit a draft (not scheduled, not frozen). Changing the sender, content or audience clears test_sent_at, so the test must be sent again.
router.patch('/sends/:id', staff(), h(async (req, res) => {
  const q = getStore();
  const row = await editDraft(q, uuid(req.params.id, 'id'), req.body, actorOf(req));
  res.json({ data: row, problems: await inputBlockers(q, row) });
}));

router.get('/sends', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 50, 200);
  const status = oneOf(req.query.status, 'status', ['draft', 'scheduled', 'queued', 'sending', 'paused', 'sent', 'canceled', 'failed'] as const);
  const { rows } = await getStore().query(
    `SELECT ${SEND_COLS} FROM mail_sends ${status ? 'WHERE status = $3' : ''} ORDER BY created_at DESC, id LIMIT $1 OFFSET $2`,
    status ? [limit, offset, status] : [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.get('/sends/:id', staff(), h(async (req, res) => {
  const send = await getSend(getStore(), uuid(req.params.id, 'id'));
  res.json({ data: { ...send, ...(await counts(send.id)) } });
}));

router.get('/sends/:id/recipients', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  await getSend(getStore(), id);
  const { limit, offset } = paging(req, 100, 500);
  const status = oneOf(req.query.status, 'status', ['pending', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'skipped', 'failed', 'unknown', 'dry'] as const);
  const { rows } = await getStore().query(
    `SELECT id, channel, address, status, skip_reason, first_name, ses_message_id, attempts, sent_at, error FROM mail_recipients WHERE send_id = $1 ${status ? 'AND status = $4' : ''} ORDER BY address_norm LIMIT $2 OFFSET $3`,
    status ? [id, limit, offset, status] : [id, limit, offset]);
  res.json({ data: rows, limit, offset });
}));

// ---------------------------------------------------------------- review

router.get('/sends/:id/review', staff(), h(async (req, res) => {
  const q = getStore();
  const send = await getSend(q, uuid(req.params.id, 'id'));
  const { mode } = sendMode();
  const kill = await killState(q);
  const sender = await getSender(q, send.sender_id);
  const base = {
    send: { id: send.id, name: send.name, type: send.type, status: send.status, purpose: send.purpose, subject: send.subject, preheader: send.preheader, frozen_at: send.frozen_at, test_sent_at: send.test_sent_at },
    sender: sender ? { from_address: sender.from_address, display_name: sender.display_name, reply_to: sender.reply_to } : null,
    mode, kill_switch: kill,
  };
  if (send.frozen_at) {
    // Already frozen: these are the rows that will be (or were) mailed.
    const c = await counts(send.id);
    const toMail = send.recipient_count ?? 0;
    res.json({ data: { ...base, frozen: true, counts: { addresses_to_mail: toMail, ...c }, blockers: await blockers(q, send, null) } });
    return;
  }
  const plan = await planAudience(q, send);
  const bl = await blockers(q, send, plan);
  const content = await loadContent(q, send).catch(() => null);
  const samples = content && sender
    ? plan.addresses.slice(0, 3).map((a) => {
        const m = buildMail(send, sender, content, { to: a.address, first_name: a.first_name, players: a.players.map((p) => p.first_name), contactPointId: null, sendId: null, recipientId: null });
        return { to: a.address, from: `${m.fromName} <${m.fromAddress}>`, reply_to: m.replyTo ?? null, subject: m.subject, headers: m.headers, text: m.text, html: m.html };
      })
    : [];
  const allowed = plan.addresses.filter((a) => isAllowListed(a.address)).length;
  const cap = Number(await getSetting(q, 'daily_cap'));
  res.json({
    data: {
      ...base, frozen: false, as_of: plan.as_of, deliver_to: plan.deliver_to,
      counts: plan.counts,
      allowlist: { enabled: mode === 'allowlist', would_send: mode === 'allowlist' ? allowed : plan.addresses.length, of: plan.addresses.length },
      daily_cap: { cap, used: await sentToday(q) },
      skipped: cut(plan.skipped),
      no_reachable_address: cut(plan.no_reachable_address),
      only_suppressed: cut(plan.only_suppressed),
      no_birth_year: cut(plan.no_birth_year),
      warnings: plan.warnings, empty: plan.empty, samples, blockers: bl,
    },
  });
}));

// ---------------------------------------------------------------- test send

router.post('/sends/:id/test', staff(), h(async (req, res) => {
  const q = getStore();
  const send = await getSend(q, uuid(req.params.id, 'id'));
  if (!LIVE_STATUSES.includes(send.status)) throw conflict('BAD_STATE', `A send that is ${send.status} cannot be tested`);
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['to', 'sample']);
  const own = normEmail((req as any).user?.email);
  // Typed free addresses are refused: a typo would mail a stranger. Only the allow-list or the signed-in person's own address.
  const wanted: unknown[] = b.to === undefined ? [own] : Array.isArray(b.to) ? b.to : (() => { throw badRequest('to must be a list of addresses'); })();
  if (!wanted.length || wanted.length > 5) throw badRequest('Send a test to 1 to 5 addresses');
  const to = [...new Set(wanted.map((a) => normEmail(a) ?? (() => { throw badRequest(`Not an email address: ${String(a).slice(0, 80)}`); })()))];
  for (const a of to) if (a !== own && !isAllowListed(a)) throw new HttpError(403, 'TEST_ADDRESS_NOT_ALLOWED', 'A test goes only to your own address or an allow-listed address');
  const sample = b.sample === undefined ? {} : bodyObject(b.sample);
  onlyKeys(sample, ['first_name', 'player_first_names']);
  const names = sample.player_first_names === undefined ? ['Sample'] : Array.isArray(sample.player_first_names) && sample.player_first_names.length <= 5 && sample.player_first_names.every((n) => typeof n === 'string' && n.length <= 40) ? (sample.player_first_names as string[]) : (() => { throw badRequest('player_first_names must be up to 5 short names'); })();
  const first = text(sample.first_name, 'sample.first_name', { max: 60 }) ?? null;

  const sender = await getSender(q, send.sender_id);
  if (!sender) throw unprocessable('UNKNOWN_SENDER', 'The sender does not exist');
  const content = await loadContent(q, send);
  const deps = sendDeps();
  const results: { to: string; outcome: string; reason?: string; message_id?: string; error?: string }[] = [];
  for (const addr of to) {
    // sendId is null: a test is not a recipient, is not in the reports, and its unsubscribe link points at no address.
    const mail = buildMail(send, sender, content, { to: addr, first_name: first, players: names, contactPointId: null, sendId: null, recipientId: null }, { subjectPrefix: '[TEST] ' });
    try {
      const r = await sendViaSes(mail, { ses: deps.ses, limiter: deps.limiter, timeoutMs: deps.timeoutMs, q });
      results.push(r.outcome === 'sent' ? { to: addr, outcome: 'sent', message_id: r.messageId } : r.outcome === 'dryrun' ? { to: addr, outcome: 'dryrun' } : { to: addr, outcome: 'blocked', reason: r.reason });
    } catch (e) {
      if (!(e instanceof SesSendError)) throw e;
      results.push({ to: addr, outcome: 'error', reason: e.kind, error: e.message });
    }
  }
  const ok = results.some((r) => r.outcome === 'sent' || r.outcome === 'dryrun');
  const actor = actorOf(req);
  await inTransaction(q, async (t) => {
    if (ok) await t.query(`UPDATE mail_sends SET test_sent_at = NOW(), updated_by = $2, updated_at = NOW() WHERE id = $1`, [send.id, actor]);
    await sendLog(t, send.id, 'test_sent', { count: to.length, results: results.map((r) => r.outcome) }, actor);
  });
  res.json({ data: { results, test_recorded: ok } });
}));

// ---------------------------------------------------------------- start, pause, resume, cancel

router.post('/sends/:id/start', staff(), h(async (req, res) => {
  const q = getStore();
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['expected_count']);
  const send = await getSend(q, uuid(req.params.id, 'id'));
  const actor = actorOf(req);
  if (send.status === 'paused') throw conflict('SEND_PAUSED', 'This send is paused. Resume it instead.');
  if (!send.frozen_at) {
    const plan = await planAudience(q, send);
    const bl = await blockers(q, send, plan);
    if (bl.length) refuse(bl[0]);
    const expected = int(b.expected_count, 'expected_count', 0, 1000000);
    if (expected === undefined) throw badRequest('expected_count is required: the number you saw on the review screen', 'EXPECTED_COUNT_REQUIRED');
    if (expected !== plan.addresses.length) throw conflict('COUNT_CHANGED', `The audience now has ${plan.addresses.length} addresses, not ${expected}. Review it again.`);
    await freezeSend(q, send, plan, actor);
    await sendLog(q, send.id, 'started', { to_mail: plan.addresses.length }, actor);
  } else {
    const bl = await blockers(q, send, null);
    if (bl.length) refuse(bl[0]);
  }
  const progress = await enqueueSend(q , send.id, getQueue());
  res.status(202).json({ data: { ...(await getSend(q, send.id)), ...(await counts(send.id)) }, progress });
}));

router.post('/sends/:id/pause', staff(), h(async (req, res) => {
  const q = getStore();
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['reason']);
  const send = await getSend(q, uuid(req.params.id, 'id'));
  const actor = actorOf(req);
  await moveSend(q, send, 'paused', { reason: text(b.reason, 'reason', { max: 200 }) ?? 'paused by staff', actor });
  await sendLog(q, send.id, 'paused', { reason: b.reason ?? null }, actor);
  res.json({ data: await getSend(q, send.id) });
}));

router.post('/sends/:id/resume', staff(), h(async (req, res) => {
  const q = getStore();
  const send = await getSend(q, uuid(req.params.id, 'id'));
  if (send.status !== 'paused') throw conflict('BAD_STATE', `A send that is ${send.status} cannot be resumed`);
  const bl = await blockers(q, { ...send, status: 'queued' }, null);
  if (bl.length) refuse(bl[0]);
  const actor = actorOf(req);
  await moveSend(q, send, 'queued', { actor });
  await sendLog(q, send.id, 'resumed', {}, actor);
  const progress = await enqueueSend(q , send.id, getQueue());
  res.json({ data: { ...(await getSend(q, send.id)), ...(await counts(send.id)) }, progress });
}));

router.post('/sends/:id/cancel', staff(), h(async (req, res) => {
  const q = getStore();
  const send = await getSend(q, uuid(req.params.id, 'id'));
  const actor = actorOf(req);
  await moveSend(q, send, 'canceled', { actor });
  // Rows not sent yet are skipped here, in slices (DSQL limits one transaction). Rows a worker already holds finish; the gate stops the rest.
  let skipped = 0;
  for (;;) {
    const r = await q.query(
      `UPDATE mail_recipients SET status = 'skipped', skip_reason = 'canceled', updated_at = NOW()
       WHERE id IN (SELECT id FROM mail_recipients WHERE send_id = $1 AND status = 'pending' LIMIT 300)`, [send.id]);
    if (!r.rowCount) break;
    skipped += r.rowCount;
  }
  await sendLog(q, send.id, 'canceled', { skipped }, actor);
  res.json({ data: { ...(await getSend(q, send.id)), ...(await counts(send.id)) } });
}));

// ---------------------------------------------------------------- the kill switch

router.get('/send-control', staff(), h(async (_req, res) => {
  const { mode, reason } = sendMode();
  res.json({ data: { mode, mode_note: reason ?? null, kill_switch: await killState(getStore()) } });
}));

// Anyone on staff may stop everything; only an admin may start it again.
router.post('/send-control/pause', staff(), h(async (req, res) => {
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['reason']);
  await setKill(getStore(), true, text(b.reason, 'reason', { max: 200 }) ?? 'paused by staff', actorOf(req));
  res.json({ data: { kill_switch: await killState(getStore()) } });
}));

router.post('/send-control/resume', adminOnly(), h(async (req, res) => {
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['reason']);
  await setKill(getStore(), false, text(b.reason, 'reason', { max: 200 }) ?? null, actorOf(req));
  res.json({ data: { kill_switch: await killState(getStore()) } });
}));

