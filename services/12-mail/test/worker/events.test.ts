// The SES events worker against fake SNS/SQS payloads (plan review U19, U20, U21): hard bounce, soft bounces, complaint,
// duplicates, out of order, unknown message id, bad JSON, the race with the send worker, and the reputation guard.
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { MAIL, TODAY } from '../helpers/audience-world';
import { joeyOnTeam, suppress, useSendWorld } from '../helpers/sends-world';
import { sesBounce, sesClick, sesComplaint, sesDelivery, sesOpen, sesReject, snsEnvelope, sqsBatch, sqsRecord } from '../helpers/fake-sns';
import { handleEvents } from '../../src/worker/events';
import { handler } from '../../src/events-lambda';
import { parseBody, parseEvent, reputationGuard, GUARD } from '../../src/lib/events';
import { getStore } from '../../src/lib/db';

useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('live');

/** A started and fully sent send for the Joey family (3 addresses), SES answers still to come. */
async function sent(type: 'marketing' | 'guaranteed' = 'marketing') {
  const { team } = await joeyOnTeam();
  const send = await w.mkSend({ type, team });
  await w.go(send.id);
  expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
  const mail = (to: string) => {
    const m = w.mails().find((x) => x.to[0] === to)!;
    // SES echoes our tags back, each value in a list.
    const tags = Object.fromEntries(Object.entries(m.tags ?? {}).map(([k, v]) => [k, [v]]));
    return { messageId: m.messageId, to: [to], tags };
  };
  return { send, mail };
}
const run = (...events: unknown[]) => handleEvents(sqsBatch(...events.map((e) => sqsRecord(e, { raw: true }))));
const status = async (sendId: string, address: string) => (await w.rows(`SELECT status FROM mail_recipients WHERE send_id = $1 AND address_norm = $2`, [sendId, address]))[0].status as string;
const supps = (address: string) => w.rows(`SELECT scope, source, reason_code, reason_text FROM mail_suppressions WHERE address_norm = $1 ORDER BY scope`, [address]);
const events = (type?: string) => w.rows(`SELECT event_type, address_norm, send_id, recipient_id FROM mail_events ${type ? `WHERE event_type = '${type}'` : ''}`);

describe('delivery', () => {
  it('moves the row to delivered, and a repeat of the same event changes nothing', async () => {
    const { send, mail } = await sent();
    const d = sesDelivery(mail(MAIL.dad));
    expect(await run(d)).toMatchObject({ applied: 1, duplicates: 0 });
    expect(await status(send.id, MAIL.dad)).toBe('delivered');
    expect(await run(d, d)).toMatchObject({ applied: 0, duplicates: 2 });
    expect(await events('delivery')).toHaveLength(1);
    expect(await status(send.id, MAIL.mom)).toBe('sent');
  });

  it('reads an event inside an SNS envelope as well as a raw one', async () => {
    const { send, mail } = await sent();
    await handler(sqsBatch(sqsRecord(sesDelivery(mail(MAIL.mom)))));
    expect(await status(send.id, MAIL.mom)).toBe('delivered');
  });
});

describe('bounce', () => {
  it('a permanent bounce marks the row, suppresses the address for ALL mail, and writes the contact history once', async () => {
    const { send, mail } = await sent();
    const b = sesBounce({ ...mail(MAIL.dad), type: 'Permanent', subType: 'General' });
    await run(b, b);
    expect(await status(send.id, MAIL.dad)).toBe('bounced');
    expect(await supps(MAIL.dad)).toEqual([{ scope: 'all', source: 'bounce', reason_code: 'other', reason_text: 'hard bounce General' }]);
    expect(await w.rows(`SELECT event FROM mail_contact_events WHERE event = 'bounce'`)).toHaveLength(1);
    expect(await supps(MAIL.mom)).toEqual([]);
  });

  it('the address is skipped by the next send, marketing and guaranteed', async () => {
    const { send, mail } = await sent();
    await run(sesBounce({ ...mail(MAIL.dad), type: 'Permanent' }));
    const { team } = { team: (await w.rows(`SELECT audience FROM mail_sends WHERE id = $1`, [send.id]))[0].audience.rule.team_id };
    for (const type of ['marketing', 'guaranteed'] as const) {
      const next = await w.mkSend({ type, team });
      const review = await w.review(next.id);
      expect(review.counts.addresses_to_mail).toBe(2);
      expect(review.skipped.items.map((s: any) => [s.address_norm, s.reason])).toContainEqual([MAIL.dad, 'bounced']);
    }
  });

  it('a Delivery that arrives AFTER a bounce does not undo it, and a Complaint after a bounce moves on', async () => {
    const { send, mail } = await sent();
    await run(sesBounce({ ...mail(MAIL.dad), type: 'Permanent' }));
    await run(sesDelivery(mail(MAIL.dad)));
    expect(await status(send.id, MAIL.dad)).toBe('bounced');
    await run(sesComplaint(mail(MAIL.dad)));
    expect(await status(send.id, MAIL.dad)).toBe('complained');
    await run(sesBounce({ ...mail(MAIL.dad), type: 'Permanent', at: Date.UTC(2026, 11, 14) }));
    expect(await status(send.id, MAIL.dad)).toBe('complained');
  });

  it('a Bounce then Delivery in the normal order ends bounced; Delivery then Bounce too', async () => {
    const { send, mail } = await sent();
    await run(sesDelivery(mail(MAIL.mom)), sesBounce({ ...mail(MAIL.mom), type: 'Permanent' }));
    expect(await status(send.id, MAIL.mom)).toBe('bounced');
  });

  it('soft bounces change nothing until the third one inside 30 days', async () => {
    const { send, mail } = await sent();
    const day = (n: number) => Date.UTC(2026, 11, n, 8);
    await run(sesBounce({ ...mail(MAIL.dad), type: 'Transient', subType: 'MailboxFull', at: day(1) }));
    await run(sesBounce({ ...mail(MAIL.dad), type: 'Transient', subType: 'MailboxFull', at: day(2) }));
    expect(await supps(MAIL.dad)).toEqual([]);
    expect(await status(send.id, MAIL.dad)).toBe('sent');
    await run(sesBounce({ ...mail(MAIL.dad), type: 'Undetermined', at: day(3) }));
    expect(await supps(MAIL.dad)).toMatchObject([{ scope: 'all', source: 'bounce', reason_text: expect.stringContaining('repeated soft bounce') }]);
    expect(await status(send.id, MAIL.dad)).toBe('sent'); // this mail may still have arrived
  });

  it('soft bounces more than 30 days apart do not add up', async () => {
    const { mail } = await sent();
    for (const at of [Date.UTC(2026, 8, 1), Date.UTC(2026, 9, 15), Date.UTC(2026, 11, 13)]) await run(sesBounce({ ...mail(MAIL.dad), type: 'Transient', at }));
    expect(await supps(MAIL.dad)).toEqual([]);
  });
});

describe('complaint', () => {
  it('marketing: the row is complained and the address is suppressed for all mail', async () => {
    const { send, mail } = await sent('marketing');
    await run(sesComplaint(mail(MAIL.mom)));
    expect(await status(send.id, MAIL.mom)).toBe('complained');
    expect(await supps(MAIL.mom)).toMatchObject([{ scope: 'all', source: 'complaint' }]);
  });

  it('guaranteed: a complaint suppresses too (the M5 decision)', async () => {
    const { send, mail } = await sent('guaranteed');
    await run(sesComplaint(mail(MAIL.joey)));
    expect(await status(send.id, MAIL.joey)).toBe('complained');
    expect(await supps(MAIL.joey)).toMatchObject([{ scope: 'all', source: 'complaint' }]);
  });

  it('a not-spam notice is recorded and changes nothing', async () => {
    const { send, mail } = await sent();
    await run(sesComplaint({ ...mail(MAIL.mom), feedbackType: 'not-spam' }));
    expect(await status(send.id, MAIL.mom)).toBe('sent');
    expect(await supps(MAIL.mom)).toEqual([]);
    expect(await events('complaint')).toHaveLength(1);
  });

  it('an earlier opt-out stays, and the new all-mail complaint row is one the recipient cannot undo', async () => {
    const { mail } = await sent();
    await suppress(MAIL.mom, 'unsubscribed');
    await run(sesComplaint(mail(MAIL.mom)));
    expect(await w.rows(`SELECT scope, source FROM mail_suppressions WHERE address_norm = $1 ORDER BY scope`, [MAIL.mom])).toEqual([{ scope: 'all', source: 'complaint' }, { scope: 'marketing', source: 'link' }]);
  });
});

describe('what is not ours, and what is broken', () => {
  it('an unknown message id is stored with no recipient and changes nothing', async () => {
    const { send } = await sent();
    await run(sesBounce({ messageId: 'someone-elses-mail', to: [MAIL.dad], type: 'Permanent' }));
    expect(await supps(MAIL.dad)).toEqual([]);
    expect(await status(send.id, MAIL.dad)).toBe('sent');
    expect(await events('bounce')).toEqual([{ event_type: 'bounce', address_norm: MAIL.dad, send_id: null, recipient_id: null }]);
  });

  it('a bounce of a TEST mail (a tag with no recipient) suppresses nobody', async () => {
    const { send } = await sent();
    await run(sesBounce({ messageId: 'test-mail-1', to: [MAIL.dad], type: 'Permanent', tags: { send_id: [send.id] } }));
    expect(await supps(MAIL.dad)).toEqual([]);
  });

  it('a tag cannot attach another message id to a row that already has one', async () => {
    const { send, mail } = await sent();
    const m = mail(MAIL.dad);
    await run(sesBounce({ messageId: 'forged', to: [MAIL.mom], type: 'Permanent', tags: { send_id: [send.id], recipient_id: m.tags.recipient_id } }));
    expect(await status(send.id, MAIL.dad)).toBe('sent');
    expect(await w.rows(`SELECT ses_message_id FROM mail_recipients WHERE address_norm = $1`, [MAIL.dad])).not.toEqual([{ ses_message_id: 'forged' }]);
  });

  it('bad JSON fails the batch AFTER the good records were applied; a repeat then changes nothing', async () => {
    const { send, mail } = await sent();
    const batch = sqsBatch(sqsRecord('{nope', { raw: true }), sqsRecord(sesDelivery(mail(MAIL.dad)), { raw: true }), sqsRecord({ eventType: 'Bounce', mail: {} }, { raw: true }));
    await expect(handler(batch as any)).rejects.toThrow('2 of 3 records failed');
    expect(await status(send.id, MAIL.dad)).toBe('delivered');
    await expect(handler(batch as any)).rejects.toThrow();
    expect(await events('delivery')).toHaveLength(1);
  });

  it('an event type we do not store (a subscription notice, a new SES type) is ignored, not failed', async () => {
    const r = await handleEvents(sqsBatch(sqsRecord({ eventType: 'Subscription', mail: { messageId: 'x' } }, { raw: true }), sqsRecord(snsEnvelope('{"Type":"SubscriptionConfirmation"}'), { raw: true })));
    expect(r.ignored).toBe(2);
  });

  it('the SES validation note is ignored with no database write; any other non-JSON body still fails; a real Open still stores', async () => {
    const { mail } = await sent();
    const note = 'Successfully validated SNS topic for Amazon SES event publishing.';
    const count = async () => (await w.rows(`SELECT count(*)::int AS n FROM mail_events`))[0].n as number;
    const before = await count();
    const r = await handleEvents(sqsBatch(sqsRecord(note, { raw: true }), sqsRecord(`  ${note}\n`, { raw: true })));
    expect(r).toEqual({ applied: 0, duplicates: 0, ignored: 2, failed: 0 });
    expect(await count()).toBe(before);
    await expect(handleEvents(sqsBatch(sqsRecord(`${note} extra`, { raw: true })))).rejects.toThrow('1 of 1 records failed');
    await expect(handleEvents(sqsBatch(sqsRecord('hello', { raw: true })))).rejects.toThrow('1 of 1 records failed');
    expect(await handleEvents(sqsBatch(sqsRecord(sesOpen({ ...mail(MAIL.dad), at: 1_000 }), { raw: true })))).toMatchObject({ applied: 1, ignored: 0 });
    expect(await count()).toBe(before + 1);
  });

  it('a recipient with no contact point cannot be suppressed, so the batch fails and is retried (never dropped)', async () => {
    const { send, mail } = await sent();
    await getStore().query(`UPDATE mail_recipients SET contact_point_id = NULL, address_norm = 'ghost@example.test' WHERE send_id = $1 AND address_norm = $2`, [send.id, MAIL.dad]);
    await expect(run(sesBounce({ ...mail(MAIL.dad), type: 'Permanent' }))).rejects.toThrow('1 of 1');
    expect(await events('bounce')).toHaveLength(0); // the whole transaction rolled back, so the retry applies it
  });
});

describe('Reject, open, click', () => {
  it('a Reject turns a sent row into failed', async () => {
    const { send, mail } = await sent();
    await run(sesReject(mail(MAIL.joey)));
    expect(await status(send.id, MAIL.joey)).toBe('failed');
    expect(await w.rows(`SELECT event FROM mail_send_log WHERE event = 'ses_reject'`)).toHaveLength(1);
  });

  it('open and click are stored per message, repeats dedupe, and they never change a status', async () => {
    const { send, mail } = await sent();
    const m = mail(MAIL.dad);
    await run(sesOpen({ ...m, at: 1_000 }), sesOpen({ ...m, at: 1_000 }), sesOpen({ ...m, at: 2_000 }), sesClick({ ...m, at: 3_000, link: 'https://example.com/a' }));
    expect(await events('open')).toHaveLength(2);
    expect(await events('click')).toHaveLength(1);
    expect(await status(send.id, MAIL.dad)).toBe('sent');
  });
});

describe('tracking events (open and click)', () => {
  const snapshot = async () => ({
    rows: await w.rows(`SELECT address_norm, status FROM mail_recipients ORDER BY address_norm`),
    supps: await w.rows(`SELECT address_norm, scope, source FROM mail_suppressions ORDER BY address_norm, scope`),
  });

  it('a click is stored once with its link and its recipient, even when SES delivers it twice', async () => {
    const { send, mail } = await sent();
    const c = sesClick({ ...mail(MAIL.dad), at: 3_000, link: 'https://example.com/schedule' });
    expect(await run(c)).toMatchObject({ applied: 1, duplicates: 0 });
    expect(await run(c)).toMatchObject({ applied: 0, duplicates: 1 });
    const rows = await w.rows(`SELECT address_norm, send_id, recipient_id, detail FROM mail_events WHERE event_type = 'click'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ address_norm: MAIL.dad, send_id: send.id });
    expect(rows[0].recipient_id).toBeTruthy();
    expect(JSON.parse(typeof rows[0].detail === 'string' ? rows[0].detail : JSON.stringify(rows[0].detail))).toEqual({ link: 'https://example.com/schedule' });
  });

  it('two different links, or the same link at another time, are separate clicks', async () => {
    const { mail } = await sent();
    const m = mail(MAIL.mom);
    await run(sesClick({ ...m, at: 1_000, link: 'https://example.com/a' }), sesClick({ ...m, at: 1_000, link: 'https://example.com/b' }), sesClick({ ...m, at: 2_000, link: 'https://example.com/a' }));
    expect(await events('click')).toHaveLength(3);
  });

  it('an open or click for a message we do not know is stored with no send and no recipient, and changes nothing', async () => {
    await sent();
    const before = await snapshot();
    const ghost = { messageId: 'ses-unknown-1', to: ['stranger@example.test'], tags: {} };
    expect(await run(sesOpen({ ...ghost, at: 1_000 }), sesClick({ ...ghost, at: 2_000, link: 'https://example.com/a' }))).toMatchObject({ applied: 2 });
    expect(await events('open')).toEqual([{ event_type: 'open', address_norm: null, send_id: null, recipient_id: null }]);
    expect(await events('click')).toHaveLength(1);
    expect(await snapshot()).toEqual(before);
  });

  it('opens and clicks never change a status, an opt-out, a suppression or a bounce, not even after a bounce or a complaint', async () => {
    const { send, mail } = await sent();
    await run(sesBounce({ ...mail(MAIL.dad), type: 'Permanent', subType: 'General' }), sesComplaint(mail(MAIL.mom)), sesDelivery(mail(MAIL.joey)));
    const before = await snapshot();
    expect(before.supps.length).toBeGreaterThan(0);
    await run(...[MAIL.dad, MAIL.mom, MAIL.joey].flatMap((a, i) => [sesOpen({ ...mail(a), at: 1_000 + i }), sesClick({ ...mail(a), at: 5_000 + i, link: 'https://example.com/a' })]));
    expect(await snapshot()).toEqual(before);
    expect(await status(send.id, MAIL.dad)).toBe('bounced');
    expect(await status(send.id, MAIL.mom)).toBe('complained');
    expect(await status(send.id, MAIL.joey)).toBe('delivered');
    expect(await events('click')).toHaveLength(3);
  });
});

describe('the race with the send worker', () => {
  it('an event that arrives before the worker has written the message id still finds the row, and the worker keeps the status', async () => {
    const { team } = await joeyOnTeam();
    const send = await w.mkSend({ team });
    await w.go(send.id);
    const real = w.ses.send.bind(w.ses);
    // SES answers: the Delivery event reaches the events worker before the send worker has stored anything.
    w.ses.send = async (msg: any) => {
      const out = await real(msg);
      if (msg.tags?.recipient_id) await run(sesDelivery({ messageId: out.messageId, to: msg.to, tags: { send_id: [msg.tags.send_id], recipient_id: [msg.tags.recipient_id] } }));
      return out;
    };
    expect(await w.drain()).toEqual(['sent', 'sent', 'sent']);
    const rows = await w.rows(`SELECT status, ses_message_id, sent_at FROM mail_recipients WHERE send_id = $1`, [send.id]);
    expect(rows.map((r) => r.status)).toEqual(['delivered', 'delivered', 'delivered']);
    expect(rows.every((r) => r.ses_message_id && r.sent_at)).toBe(true);
    expect((await w.rows(`SELECT status FROM mail_sends WHERE id = $1`, [send.id]))[0].status).toBe('sent');
  });
});

describe('reputation guard', () => {
  /** n extra rows on the send, `bounced` of them bounced and `complained` complained, the rest delivered. */
  async function crowd(sendId: string, n: number, bounced: number, complained = 0) {
    await getStore().query(`DELETE FROM mail_recipients WHERE send_id = $1 AND status <> 'skipped'`, [sendId]);
    for (let i = 0; i < n; i++) {
      const st = i < bounced ? 'bounced' : i < bounced + complained ? 'complained' : 'delivered';
      await getStore().query(`INSERT INTO mail_recipients (send_id, address, address_norm, status) VALUES ($1, $2, $2, $3)`, [sendId, `p${i}@example.test`, st]);
    }
  }
  const sendRow = async (id: string) => (await w.rows(`SELECT status, pause_reason FROM mail_sends WHERE id = $1`, [id]))[0];

  it('pauses a live send over 5% bounces, and not at exactly 5%', async () => {
    const { team } = await joeyOnTeam();
    const a = await w.mkSend({ team });
    await w.go(a.id);
    await crowd(a.id, 100, 5);
    expect(await reputationGuard(getStore(), a.id)).toBeNull();
    await crowd(a.id, 100, 6);
    expect(await reputationGuard(getStore(), a.id)).toBe('bounce_rate');
    expect(await sendRow(a.id)).toEqual({ status: 'paused', pause_reason: 'bounce_rate' });
    expect(await w.rows(`SELECT detail FROM mail_send_log WHERE send_id = $1 AND event = 'paused'`, [a.id])).toHaveLength(1);
  });

  it('pauses over 0.3% complaints (1 in 100 is enough)', async () => {
    const { team } = await joeyOnTeam();
    const a = await w.mkSend({ team });
    await w.go(a.id);
    await crowd(a.id, 100, 0, 1);
    expect(await reputationGuard(getStore(), a.id)).toBe('complaint_rate');
    expect((await sendRow(a.id)).pause_reason).toBe('complaint_rate');
  });

  it(`does not judge fewer than ${GUARD.minSample} mails`, async () => {
    const { team } = await joeyOnTeam();
    const a = await w.mkSend({ team });
    await w.go(a.id);
    await crowd(a.id, GUARD.minSample - 1, 20);
    expect(await reputationGuard(getStore(), a.id)).toBeNull();
    expect((await sendRow(a.id)).status).toBe('sending');
  });

  it('a send that is already sent is left alone', async () => {
    const { send } = await sent();
    await crowd(send.id, 100, 20);
    await reputationGuard(getStore(), send.id);
    expect((await sendRow(send.id)).status).toBe('sent');
  });
});

describe('parsing', () => {
  it('reads both notificationType and eventType, and "Rendering Failure"', () => {
    const base = { mail: { messageId: 'm1', timestamp: '2026-12-13T12:00:00Z', destination: ['a@example.test'] } };
    expect(parseEvent({ ...base, notificationType: 'Bounce', bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'A@Example.test' }] } })?.addresses).toEqual(['a@example.test']);
    expect(parseEvent({ ...base, eventType: 'Rendering Failure', failure: { errorMessage: 'x' } })?.type).toBe('rendering_failure');
    expect(parseEvent({ ...base, eventType: 'DeliveryDelay', deliveryDelay: { delayedRecipients: [{ emailAddress: 'a@example.test' }] } })?.type).toBe('delivery_delay');
  });

  it('refuses a body that is not an object', () => {
    expect(() => parseBody('[1')).toThrow('not JSON');
    expect(() => parseBody('7')).toThrow('not an object');
  });
});
