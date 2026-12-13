// The send worker against a FakeSes and a fake queue: at-most-once, retries, pause, kill switch, cancel, modes, resume.
import { api } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { MAIL, onTeam, ownAddress, TODAY } from '../helpers/audience-world';
import { mkPerson } from '../helpers/api';
import { joeyOnTeam, useSendWorld } from '../helpers/sends-world';
import { MAX_TRIES, parseMessage, processRecipient } from '../../src/worker/send';
import { setKill } from '../../src/lib/send-control';
import { getStore } from '../../src/lib/db';
import { handler } from '../../src/send-lambda';

jest.mock('@frys/lambda-http', () => ({ ...jest.requireActual('@frys/lambda-http'), loadSecrets: async () => {} }));

useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('live');
const sentTo = () => w.mails().map((m) => m.to[0]).sort();
const ALL = [MAIL.dad, MAIL.joey, MAIL.mom].sort();

/** A started send for the Joey family with everything queued but nothing processed. */
async function started(type: 'marketing' | 'guaranteed' = 'marketing') {
  const { team, f } = await joeyOnTeam();
  const send = await w.mkSend({ type, team });
  await w.go(send.id);
  w.ses.reset();
  return { send, f, team };
}
const recipientId = async (sendId: string, address: string) => (await w.rows(`SELECT id FROM mail_recipients WHERE send_id = $1 AND address_norm = $2`, [sendId, address]))[0].id as string;
const row = async (sendId: string, address: string) => (await w.rows(`SELECT status, attempts, error, enqueued_at, ses_message_id, skip_reason FROM mail_recipients WHERE send_id = $1 AND address_norm = $2`, [sendId, address]))[0];
const sendStatus = async (id: string) => (await w.rows(`SELECT status, pause_reason, finished_at FROM mail_sends WHERE id = $1`, [id]))[0];

describe('start puts every pending row on the queue once', () => {
  it('queues one message per recipient, moves queued to sending, and a second start queues nothing more', async () => {
    const { send } = await started();
    expect(w.queue.bodies).toHaveLength(3);
    expect(w.queue.bodies.map((b) => JSON.parse(b).send_id)).toEqual([send.id, send.id, send.id]);
    expect((await sendStatus(send.id)).status).toBe('sending');
    const again = await w.start(send.id);
    expect(again.status).toBe(202);
    expect(again.body.progress).toEqual({ enqueued: 0, remaining: 0 });
    expect(w.queue.bodies).toHaveLength(3);
    expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
    expect(sentTo()).toEqual(ALL);
    expect((await sendStatus(send.id)).status).toBe('sent');
    // starting a finished send is refused
    expect((await w.start(send.id)).body.code).toBe('BAD_STATE');
  });

  it('a start that died half way is run again: every recipient ends up queued, and every recipient is mailed once', async () => {
    const { team, s } = await joeyOnTeam();
    for (let i = 0; i < 14; i++) {
      const p = await mkPerson({ first_name: 'Riley', last_name: 'Roe', is_player: true });
      await ownAddress(p.id, `riley${i}.roe@example.test`);
      await onTeam(s.u12.id, p.id, '2026-08-15');
    }
    const send = await w.mkSend({ team });
    await w.test(send.id);
    const n = (await w.review(send.id)).counts.addresses_to_mail;
    expect(n).toBe(17);
    // the queue accepts one batch of 10, then fails
    let calls = 0;
    const real = w.queue.sendBatch.bind(w.queue);
    w.queue.sendBatch = async (b) => { if (++calls === 2) throw new Error('SQS is down'); return real(b); };
    const first = await w.start(send.id, n);
    expect(first.status).toBe(500);
    expect((await sendStatus(send.id)).status).toBe('queued');
    w.queue.sendBatch = real;
    const second = await w.start(send.id);
    expect(second.status).toBe(202);
    expect((await sendStatus(send.id)).status).toBe('sending');
    const ids = new Set(w.queue.bodies.map((b) => JSON.parse(b).recipient_id));
    expect(ids.size).toBe(17); // all of them were queued, a few of them twice
    await w.drain();
    expect(w.mails()).toHaveLength(17);
    expect(new Set(sentTo()).size).toBe(17); // nobody twice
    expect((await sendStatus(send.id)).status).toBe('sent');
  });
});

describe('at most once', () => {
  it('the same message delivered twice, or two workers at once, send one mail', async () => {
    const { send } = await started();
    const body = w.queue.bodies[0];
    w.queue.bodies.push(body, body);
    const outcomes = await w.drain();
    expect(outcomes.filter((o) => o === 'sent')).toHaveLength(3);
    expect(outcomes.filter((o) => o === 'already')).toHaveLength(2);
    const m = parseMessage(body)!;
    const [a, b] = await Promise.all([processRecipient(m.send_id, m.recipient_id), processRecipient(m.send_id, m.recipient_id)]);
    expect([a, b]).toEqual(['already', 'already']);
    expect(w.mails()).toHaveLength(3);
    expect((await sendStatus(send.id)).status).toBe('sent');
  });

  it('crash after SES took the mail: the row stays sending, a retry sends nothing twice, the send stays open', async () => {
    const { send } = await started();
    w.ses.failNext('crash_after_send' as any);
    const outcomes = await w.drain();
    expect(outcomes.sort()).toEqual(['ambiguous', 'sent', 'sent']);
    expect(w.mails()).toHaveLength(3); // the crashed one DID leave
    const stuck = (await w.rows(`SELECT address_norm, status, error FROM mail_recipients WHERE send_id = $1 AND status = 'sending'`, [send.id]))[0];
    expect(stuck.error).toMatch(/connection reset/);
    // SQS shows the message again (visibility timeout): nothing happens
    const again = await processRecipient(send.id, (await recipientId(send.id, stuck.address_norm)));
    expect(again).toBe('already');
    expect(w.mails()).toHaveLength(3);
    expect((await sendStatus(send.id)).status).toBe('sending'); // M7b's sweeper turns the stuck row into unknown
  });
});

describe('SES errors', () => {
  it('a throttle is given back to SQS (throws) until it works; the row is pending again each time', async () => {
    const { send } = await started();
    w.ses.failNext('throttle', 2);
    const first = await w.drain();
    expect(first.filter((o) => o.startsWith('threw:'))).toEqual(['threw:throttle', 'threw:throttle']);
    expect(first.filter((o) => o === 'sent')).toHaveLength(1);
    const pending = await w.rows(`SELECT id, attempts, status FROM mail_recipients WHERE send_id = $1 AND status = 'pending'`, [send.id]);
    expect(pending).toHaveLength(2);
    expect(pending.every((p) => p.attempts === 1)).toBe(true);
    // SQS delivers them again
    for (const p of pending) w.queue.bodies.push(JSON.stringify({ send_id: send.id, recipient_id: p.id }));
    expect(await w.drain()).toEqual(['sent', 'sent']);
    expect(w.mails()).toHaveLength(3);
  });

  it(`after ${MAX_TRIES} throttled tries the row is failed with the error text and the send still finishes`, async () => {
    const { send } = await started();
    w.ses.mode = 'throttle';
    const id = await recipientId(send.id, MAIL.dad);
    const seen: string[] = [];
    for (let i = 1; i <= MAX_TRIES; i++) {
      try { seen.push(await processRecipient(send.id, id)); } catch (e: any) { seen.push(`threw:${e.kind}`); }
    }
    expect(seen).toEqual(['threw:throttle', 'threw:throttle', 'threw:throttle', 'failed']);
    const r = await row(send.id, MAIL.dad);
    expect(r).toMatchObject({ status: 'failed', attempts: MAX_TRIES });
    expect(r.error).toMatch(/gave up after 4 tries.*Throttling/);
    w.ses.mode = 'ok';
    await w.drain();
    expect(sentTo()).toEqual([MAIL.joey, MAIL.mom].sort());
    expect((await sendStatus(send.id)).status).toBe('sent'); // a failed row does not hold the send open
  });

  it('MessageRejected fails that one row and is not retried; the rest go out', async () => {
    const { send } = await started();
    w.ses.failNext('MessageRejected');
    const out = await w.drain();
    expect(out.sort()).toEqual(['failed', 'sent', 'sent']);
    const failed = (await w.rows(`SELECT error FROM mail_recipients WHERE send_id = $1 AND status = 'failed'`, [send.id]))[0];
    expect(failed.error).toMatch(/MessageRejected/);
    expect(w.ses.calls).toHaveLength(3); // one call each, no retry
  });

  it('a suspended account stops the whole send and turns the kill switch on; nothing more is sent until an admin resumes', async () => {
    const { send } = await started();
    w.ses.mode = 'suspended';
    const out = await w.drain();
    expect(out).toEqual(['suspended', 'held', 'held']);
    expect(w.ses.calls).toHaveLength(1); // the first call; the other two never reached SES
    expect(await sendStatus(send.id)).toMatchObject({ status: 'paused', pause_reason: 'ses_suspended' });
    expect((await api().get('/send-control').set(manager())).body.data.kill_switch).toMatchObject({ paused: true });
    expect(w.mails()).toHaveLength(0);
    // the account is fixed: admin lifts the switch, resume the send
    w.ses.reset();
    expect((await api().post(`/sends/${send.id}/resume`).set(manager()).send({})).body.code).toBe('KILL_SWITCH_ON');
    await api().post('/send-control/resume').set(as('admin')).send({});
    const r = await api().post(`/sends/${send.id}/resume`).set(manager()).send({});
    expect(r.status).toBe(200);
    await w.drain();
    expect(sentTo()).toEqual(ALL);
  });

  it('a configuration error (not a rejection) pauses the send so it does not fail every row', async () => {
    const { send } = await started();
    w.ses.mode = 'ok';
    const orig = w.ses.send.bind(w.ses);
    w.ses.send = async () => { throw Object.assign(new Error('Configuration set does not exist'), { name: 'NotFoundException' }); };
    const out = await w.drain();
    expect(out[0]).toBe('failed');
    expect(out.slice(1)).toEqual(['held', 'held']);
    expect(await sendStatus(send.id)).toMatchObject({ status: 'paused', pause_reason: 'ses_error' });
    w.ses.send = orig;
  });
});

describe('pause, kill switch, cancel', () => {
  it('pause mid-send: no message after the pause, given-back rows go on the queue again at resume, nobody is mailed twice', async () => {
    const { send } = await started();
    expect(await processFirst()).toBe('sent');
    expect((await api().post(`/sends/${send.id}/pause`).set(manager()).send({ reason: 'wrong date' })).body.data).toMatchObject({ status: 'paused', pause_reason: 'wrong date' });
    expect(await w.drain()).toEqual(['held', 'held']);
    expect(w.mails()).toHaveLength(1);
    expect((await w.rows(`SELECT 1 FROM mail_recipients WHERE send_id = $1 AND status = 'pending' AND enqueued_at IS NULL`, [send.id]))).toHaveLength(2);
    const r = await api().post(`/sends/${send.id}/resume`).set(manager()).send({});
    expect(r.status).toBe(200);
    expect(r.body.progress).toMatchObject({ enqueued: 2, remaining: 0 });
    await w.drain();
    expect(w.mails()).toHaveLength(3);
    expect(sentTo()).toEqual(ALL);
    expect((await sendStatus(send.id)).status).toBe('sent');
    // only a paused send can be resumed, only a running one paused
    expect((await api().post(`/sends/${send.id}/resume`).set(manager()).send({})).body.code).toBe('BAD_STATE');
    expect((await api().post(`/sends/${send.id}/pause`).set(manager()).send({})).body.code).toBe('BAD_STATE');
  });

  async function processFirst() {
    const body = w.queue.bodies.shift()!;
    const m = parseMessage(body)!;
    return processRecipient(m.send_id, m.recipient_id);
  }

  it('the kill switch flips mid-run and the very next message is not sent', async () => {
    const { send } = await started();
    expect(await processFirst()).toBe('sent');
    await setKill(getStore(), true, 'drill', 'test');
    expect(await w.drain()).toEqual(['held', 'held']);
    expect(w.mails()).toHaveLength(1);
    await setKill(getStore(), false, null, 'test');
    expect((await api().post(`/sends/${send.id}/start`).set(manager()).send({})).status).toBe(202); // start again gives the held rows back to the queue
    await w.drain();
    expect(w.mails()).toHaveLength(3);
  });

  it('cancel: pending rows are skipped as canceled, messages already queued send nothing, counts add up', async () => {
    const { send } = await started();
    expect(await processFirst()).toBe('sent');
    const r = await api().post(`/sends/${send.id}/cancel`).set(manager()).send({});
    expect(r.body.data).toMatchObject({ status: 'canceled', by_status: { sent: 1, skipped: 2 }, skipped_by_reason: { canceled: 2 } });
    expect(await w.drain()).toEqual(['already', 'already']);
    expect(w.mails()).toHaveLength(1);
    expect((await api().post(`/sends/${send.id}/cancel`).set(manager()).send({})).body.code).toBe('BAD_STATE');
    expect((await api().post(`/sends/${send.id}/start`).set(manager()).send({})).body.code).toBe('BAD_STATE');
  });

  it('a message that arrives for a canceled send, before the rows were skipped, is skipped by the worker', async () => {
    const { send } = await started();
    await getStore().query(`UPDATE mail_sends SET status = 'canceled' WHERE id = $1`, [send.id]);
    expect(await w.drain()).toEqual(['skipped_canceled', 'skipped_canceled', 'skipped_canceled']);
    expect(w.ses.calls).toHaveLength(0);
  });
});

describe('modes', () => {
  it('dryrun runs the whole pipeline, writes status dry, calls no SES (not even the test send), and the send finishes', async () => {
    w.env('MAIL_SEND_MODE', 'dryrun');
    const { send } = await started();
    expect(await w.drain()).toEqual(['dry', 'dry', 'dry']);
    expect(w.ses.calls).toHaveLength(0);
    expect(await w.statuses(send.id)).toEqual({ dry: 3 });
    expect((await sendStatus(send.id)).status).toBe('sent');
  });

  it('allowlist sends only to the allow-listed address; the others are skipped with a recorded reason', async () => {
    w.env('MAIL_SEND_MODE', 'allowlist');
    w.env('MAIL_ALLOWED_RECIPIENTS', MAIL.joey);
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    const rev0 = await w.review(send.id);
    expect(rev0.allowlist).toEqual({ enabled: true, would_send: 1, of: 3 });
    // the test send goes to the allow-listed address (own address is not listed)
    expect((await w.test(send.id, { to: [MAIL.joey] })).body.data.test_recorded).toBe(true);
    expect((await w.start(send.id, 3)).status).toBe(202);
    await w.drain();
    expect(sentTo()).toEqual([MAIL.joey]);
    expect(await w.statuses(send.id)).toEqual({ sent: 1, skipped: 2 });
    const skipped = await w.rows(`SELECT DISTINCT skip_reason FROM mail_recipients WHERE send_id = $1 AND status = 'skipped'`, [send.id]);
    expect(skipped).toEqual([{ skip_reason: 'not_allowlisted' }]);
  });

  it('mode off holds every message: nothing is sent, nothing is lost, and the rows go out after the mode is turned on', async () => {
    const { send } = await started();
    w.env('MAIL_SEND_MODE', 'off');
    expect(await w.drain()).toEqual(['held', 'held', 'held']);
    expect(w.ses.calls).toHaveLength(0);
    w.env('MAIL_SEND_MODE', 'live');
    expect((await api().post(`/sends/${send.id}/start`).set(manager()).send({})).body.progress.enqueued).toBe(3);
    await w.drain();
    expect(w.mails()).toHaveLength(3);
  });

  it('live without MAIL_LIVE_OK=1 sends nothing', async () => {
    const { send } = await started();
    w.env('MAIL_LIVE_OK', '');
    expect(await w.drain()).toEqual(['held', 'held', 'held']);
    expect(w.ses.calls).toHaveLength(0);
    expect(send.id).toBeTruthy();
  });
});

describe('the worker entry', () => {
  it('drops a message that is not {send_id, recipient_id} and handles a good one', async () => {
    expect(parseMessage('nope')).toBeNull();
    expect(parseMessage(JSON.stringify({ send_id: 'x', recipient_id: 'y' }))).toBeNull();
    const { send } = await started();
    const [first] = w.queue.bodies;
    await handler({ Records: [{ body: 'garbage' }, { body: first }] });
    expect(w.mails()).toHaveLength(1);
    expect((await w.statuses(send.id)).sent).toBe(1);
  });

  it('a recipient that does not exist, or belongs to another send, is ignored', async () => {
    const { send } = await started();
    const id = await recipientId(send.id, MAIL.dad);
    expect(await processRecipient('99999999-9999-4999-8999-999999999999', id)).toBe('gone');
    expect(await processRecipient(send.id, '99999999-9999-4999-8999-999999999999')).toBe('gone');
    expect(w.ses.calls).toHaveLength(0);
  });

  it('a text-message row is failed as not enabled and never reaches the gate', async () => {
    const { send } = await started();
    const id = await recipientId(send.id, MAIL.dad);
    await getStore().query(`UPDATE mail_recipients SET channel = 'sms' WHERE id = $1`, [id]);
    expect(await processRecipient(send.id, id)).toBe('failed');
    expect(w.ses.calls).toHaveLength(0);
    expect((await row(send.id, MAIL.dad)).error).toMatch(/not enabled/);
  });
});

void as;
