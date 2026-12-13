// The shared fakes (fake SES, fake SNS, fake clock) behave as the later PRs will rely on.
import { today, now } from '../../src/lib/clock';
import { useFakeClock } from '../helpers/clock';
import { FakeSes } from '../helpers/fake-ses';
import { sesBounce, sesComplaint, sesDelivery, snsEnvelope, sqsRecord } from '../helpers/fake-sns';
import { assertFakeAddress, EMAILS } from '../helpers/fixtures';

describe('FakeSes', () => {
  const msg = { to: [EMAILS.joey], subject: 'Hi' };

  it('records what was sent and returns distinct message ids', async () => {
    const ses = new FakeSes();
    const a = await ses.send(msg);
    const b = await ses.send(msg);
    expect(a.messageId).not.toBe(b.messageId);
    expect(ses.sent).toHaveLength(2);
  });

  it('refuses a real-looking address, whatever the mode', async () => {
    const ses = new FakeSes();
    const real = 'pat' + '@' + 'gmail.com';
    await expect(ses.send({ to: [real], subject: 'x' })).rejects.toThrow(/real-looking/);
    expect(ses.sent).toHaveLength(0);
  });

  it('throttles, rejects and suspends with the AWS error names', async () => {
    const ses = new FakeSes();
    ses.failNext('throttle');
    await expect(ses.send(msg)).rejects.toMatchObject({ name: 'ThrottlingException' });
    ses.failNext('MessageRejected');
    await expect(ses.send(msg)).rejects.toMatchObject({ name: 'MessageRejected' });
    ses.mode = 'suspended';
    await expect(ses.send(msg)).rejects.toMatchObject({ name: 'AccountSuspendedException' });
    expect(ses.sent).toHaveLength(0);
    expect(ses.calls).toHaveLength(3);
  });

  it('crash_after_send: the mail is recorded as sent but the caller gets an error', async () => {
    const ses = new FakeSes();
    ses.mode = 'crash_after_send';
    await expect(ses.send(msg)).rejects.toThrow();
    expect(ses.sent).toHaveLength(1);
  });

  it('hang never answers', async () => {
    const ses = new FakeSes();
    ses.mode = 'hang';
    const winner = await Promise.race([ses.send(msg).then(() => 'answered'), new Promise((r) => setTimeout(() => r('timeout'), 20))]);
    expect(winner).toBe('timeout');
  });
});

describe('fake SNS builders', () => {
  it('wraps an SES event the way SQS delivers it', () => {
    const rec = sqsRecord(sesBounce({ messageId: 'm1', to: [EMAILS.jane] }));
    const env = JSON.parse(rec.body);
    expect(env.Type).toBe('Notification');
    const ev = JSON.parse(env.Message);
    expect(ev.eventType).toBe('Bounce');
    expect(ev.bounce.bouncedRecipients[0].emailAddress).toBe(EMAILS.jane);
  });

  it('delivery, complaint and raw bodies', () => {
    expect(sesDelivery({ messageId: 'm' }).eventType).toBe('Delivery');
    expect(sesComplaint({ messageId: 'm' }).complaint.complaintFeedbackType).toBe('abuse');
    expect(sqsRecord('{not json', { raw: true }).body).toBe('{not json');
    expect(snsEnvelope({ a: 1 }).Message).toBe('{"a":1}');
  });

  it('only uses fake addresses by default', () => {
    for (const a of sesBounce({ messageId: 'm' }).bounce.bouncedRecipients) assertFakeAddress(a.emailAddress);
  });
});

describe('fake clock', () => {
  const clock = useFakeClock('2026-12-13T12:00:00Z');
  it('freezes now() and today(), and advances', () => {
    expect(now().toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(today()).toBe('2026-12-13');
    clock.advance(24 * 3600_000);
    expect(today()).toBe('2026-12-14');
  });
  it('uses the club zone: 03:00 UTC is still the evening before in Denver', () => {
    clock.set('2026-12-14T03:00:00Z');
    expect(today()).toBe('2026-12-13');
  });
});
