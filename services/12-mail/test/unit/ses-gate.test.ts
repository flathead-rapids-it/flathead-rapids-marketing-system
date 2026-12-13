// The send gate: every mode x allow-listed x kill switch, the header and From rules, the rate limiter and the SES error classes.
import { getStore } from '../../src/lib/db';
import { setKill } from '../../src/lib/send-control';
import { classifySesError, isAllowListed, RateLimiter, sendMode, sendViaSes, SesSendError, type OutMail } from '../../src/lib/ses';
import { FakeSes } from '../helpers/fake-ses';
import { useTestDb } from '../helpers/pg';
import { D, FROM, noLimit } from '../helpers/sends-world';

useTestDb();

const ENV = (mode: string, liveOk = false): NodeJS.ProcessEnv => ({
  MAIL_SEND_MODE: mode, MAIL_LIVE_OK: liveOk ? '1' : '', MAIL_FROM_ADDRESSES: `${FROM.marketing},${FROM.guaranteed}`,
  MAIL_CONFIG_SET_MARKETING: 'frys-marketing', MAIL_CONFIG_SET_GUARANTEED: 'frys-guaranteed', MAIL_ALLOWED_RECIPIENTS: 'listed@example.org',
});
const mail = (to: string, over: Partial<OutMail> = {}): OutMail => ({
  type: 'marketing', fromAddress: FROM.marketing, fromName: 'Flathead Rapids', to, subject: 'Hello', html: '<p>Hi</p>', text: 'Hi', headers: {}, ...over,
});
const SIM = 'success@simulator.amazonses.com';
const OTHER = 'someone@example.org';

describe('send gate matrix', () => {
  type Mode = 'off' | 'dryrun' | 'allowlist' | 'live' | 'unknown' | '';
  const modes: { mode: Mode; liveOk: boolean }[] = [
    { mode: 'off', liveOk: false }, { mode: 'dryrun', liveOk: false }, { mode: 'allowlist', liveOk: false },
    { mode: 'live', liveOk: false }, { mode: 'live', liveOk: true }, { mode: 'unknown', liveOk: true }, { mode: '', liveOk: false },
  ];
  // An oracle written from the rules, not from the code.
  const oracle = (m: Mode, liveOk: boolean, allowed: boolean, kill: boolean): string => {
    if (m === 'off' || m === 'unknown' || m === '') return 'blocked:mode_off';
    if (m === 'live' && !liveOk) return 'blocked:live_not_ok';
    if (kill) return 'blocked:kill_switch';
    if (m === 'allowlist' && !allowed) return 'blocked:not_allowlisted';
    if (m === 'dryrun') return 'dryrun';
    return 'sent';
  };
  for (const { mode, liveOk } of modes) for (const allowed of [true, false]) for (const kill of [false, true]) {
    it(`mode=${mode || 'unset'} live_ok=${liveOk} allow-listed=${allowed} kill=${kill}`, async () => {
      await setKill(getStore(), kill, 'test', 'test');
      const ses = new FakeSes();
      const r = await sendViaSes(mail(allowed ? SIM : OTHER), { ses, limiter: noLimit(), env: ENV(mode, liveOk) });
      const got = r.outcome === 'blocked' ? `blocked:${r.reason}` : r.outcome;
      expect(got).toBe(oracle(mode, liveOk, allowed, kill));
      expect(ses.calls).toHaveLength(got === 'sent' ? 1 : 0); // SES is only ever called on "sent"
    });
  }

  it('an address on MAIL_ALLOWED_RECIPIENTS is allow-listed, and so is any simulator address; a look-alike is not', () => {
    const env = ENV('allowlist');
    expect(isAllowListed('listed@example.org', env)).toBe(true);
    expect(isAllowListed('LISTED@example.org', env)).toBe(true);
    expect(isAllowListed('bounce@simulator.amazonses.com', env)).toBe(true);
    expect(isAllowListed('x@simulator.amazonses.com.example.org', env)).toBe(false);
    expect(isAllowListed('listed@example.org.example.net', env)).toBe(false);
  });

  it('the mode is read as written: unknown and unset are off, live needs the flag', () => {
    expect(sendMode({ MAIL_SEND_MODE: 'LIVE', MAIL_LIVE_OK: '1' }).mode).toBe('live');
    expect(sendMode({ MAIL_SEND_MODE: 'live', MAIL_LIVE_OK: 'true' }).mode).toBe('off');
    expect(sendMode({ MAIL_SEND_MODE: 'live' })).toEqual({ mode: 'off', reason: 'live_not_ok' });
    expect(sendMode({}).mode).toBe('off');
    expect(sendMode({ MAIL_SEND_MODE: 'yes' }).mode).toBe('off');
  });
});

describe('send gate rules', () => {
  const env = ENV('live', true);
  it('refuses a From address that is not in MAIL_FROM_ADDRESSES, and a missing configuration set', async () => {
    const ses = new FakeSes();
    expect(await sendViaSes(mail(SIM, { fromAddress: `other@${D}` }), { ses, limiter: noLimit(), env })).toEqual({ outcome: 'blocked', reason: 'from_not_allowed' });
    expect(await sendViaSes(mail(SIM), { ses, limiter: noLimit(), env: { ...env, MAIL_FROM_ADDRESSES: '' } })).toEqual({ outcome: 'blocked', reason: 'from_not_allowed' });
    expect(await sendViaSes(mail(SIM), { ses, limiter: noLimit(), env: { ...env, MAIL_CONFIG_SET_MARKETING: '' } })).toEqual({ outcome: 'blocked', reason: 'no_config_set' });
    expect(ses.calls).toHaveLength(0);
  });

  it('uses the configuration set of the send type and the From name and Reply-To it was given', async () => {
    const ses = new FakeSes();
    await sendViaSes(mail(SIM, { replyTo: 'shared@example.org' }), { ses, limiter: noLimit(), env });
    await sendViaSes(mail(SIM, { type: 'guaranteed', fromAddress: FROM.guaranteed }), { ses, limiter: noLimit(), env });
    expect(ses.sent.map((m) => m.configurationSet)).toEqual(['frys-marketing', 'frys-guaranteed']);
    expect(ses.sent[0].from).toBe(`Flathead Rapids <${FROM.marketing}>`);
    expect((ses.sent[0] as any).replyTo).toBe('shared@example.org');
  });

  it('refuses a line break in any header value and a recipient that is not exactly one address', async () => {
    const ses = new FakeSes();
    for (const bad of [mail(SIM, { subject: 'Hi\r\nBcc: x@example.org' }), mail(SIM, { fromName: 'A\nB' }), mail(SIM, { headers: { 'X-A': 'b\nc' } }), mail('a@example.org, b@example.org'), mail('a@example.org\nb@example.org'), mail('<a@example.org>')]) {
      expect(await sendViaSes(bad, { ses, limiter: noLimit(), env })).toEqual({ outcome: 'blocked', reason: 'bad_message' });
    }
    expect(ses.calls).toHaveLength(0);
  });

  it('a paused, canceled or unknown send is refused; a queued or sending one is let through', async () => {
    const q = getStore();
    const ins = async (status: string) => (await q.query(
      `INSERT INTO mail_sends (name, type, status, sender_id, content_version_id, email_template_version_id, subject, preheader, audience)
       VALUES ('s', 'marketing', $1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 's', 'p', '{}') RETURNING id`, [status])).rows[0].id as string;
    const ses = new FakeSes();
    const out: Record<string, string> = {};
    for (const s of ['draft', 'queued', 'sending', 'paused', 'canceled', 'sent', 'failed']) {
      const r = await sendViaSes(mail(SIM, { sendId: await ins(s) }), { ses, limiter: noLimit(), env });
      out[s] = r.outcome === 'blocked' ? r.reason : r.outcome;
    }
    expect(out).toEqual({ draft: 'send_paused', queued: 'sent', sending: 'sent', paused: 'send_paused', canceled: 'send_canceled', sent: 'send_paused', failed: 'send_paused' });
    expect(await sendViaSes(mail(SIM, { sendId: '99999999-9999-4999-8999-999999999999' }), { ses, limiter: noLimit(), env })).toEqual({ outcome: 'blocked', reason: 'send_paused' });
  });

  it('the kill switch is looked at again after the wait for the rate limit, and a database error never lets a mail through', async () => {
    const ses = new FakeSes();
    const q = getStore();
    // The limiter sleeps; while it sleeps somebody pulls the kill switch.
    const limiter = new RateLimiter(() => 0, async () => { await setKill(q, true, 'pulled while waiting', 'test'); });
    await sendViaSes(mail(SIM), { ses, limiter, env }); // first call: no wait
    const second = await sendViaSes(mail(SIM), { ses, limiter, env });
    expect(second).toEqual({ outcome: 'blocked', reason: 'kill_switch' });
    expect(ses.sent).toHaveLength(1);
    const broken = { query: async () => { throw new Error('database down'); } };
    await expect(sendViaSes(mail(SIM), { ses, limiter: noLimit(), env, q: broken })).rejects.toThrow('database down');
    expect(ses.sent).toHaveLength(1);
  });

  it('turns SES failures into SesSendError with a kind, and a hang into an ambiguous timeout', async () => {
    const ses = new FakeSes();
    const kinds: Record<string, string> = {};
    for (const m of ['throttle', 'rejected', 'suspended', 'crash_after_send'] as const) {
      ses.mode = m;
      try { await sendViaSes(mail(SIM), { ses, limiter: noLimit(), env }); } catch (e) { kinds[m] = (e as SesSendError).kind; }
    }
    expect(kinds).toEqual({ throttle: 'throttle', rejected: 'rejected', suspended: 'suspended', crash_after_send: 'ambiguous' });
    ses.mode = 'hang';
    await expect(sendViaSes(mail(SIM), { ses, limiter: noLimit(), env, timeoutMs: 20 })).rejects.toMatchObject({ kind: 'ambiguous' });
  });

  it('classifies SES errors', () => {
    expect(classifySesError({ name: 'ThrottlingException' })).toBe('throttle');
    expect(classifySesError({ name: 'TooManyRequestsException' })).toBe('throttle');
    expect(classifySesError({ name: 'InternalServiceErrorException', $metadata: { httpStatusCode: 500 } })).toBe('throttle');
    expect(classifySesError({ name: 'AccountSuspendedException' })).toBe('suspended');
    expect(classifySesError({ name: 'SendingPausedException' })).toBe('suspended');
    expect(classifySesError({ name: 'MessageRejected' })).toBe('rejected');
    expect(classifySesError({ name: 'TimeoutError' })).toBe('ambiguous');
    expect(classifySesError({ code: 'ECONNRESET' })).toBe('ambiguous');
    expect(classifySesError({ name: 'NotFoundException' })).toBe('fatal');
    expect(classifySesError(new Error('boom'))).toBe('fatal');
  });
});

describe('rate limiter', () => {
  it('never lets more than N calls through in one second (fake time)', async () => {
    let t = 0;
    const starts: number[] = [];
    const lim = new RateLimiter(() => t, async (ms) => { t += ms; });
    for (let i = 0; i < 20; i++) { await lim.take(5); starts.push(t); }
    // any window of 1000 ms holds at most 5 calls
    for (const s of starts) expect(starts.filter((x) => x >= s && x < s + 1000).length).toBeLessThanOrEqual(5);
    expect(starts[19] - starts[0]).toBeGreaterThanOrEqual(3800); // 19 gaps of 200 ms
  });
  it('does not wait when calls come slower than the rate', async () => {
    let t = 0; let slept = 0;
    const lim = new RateLimiter(() => t, async (ms) => { slept += ms; t += ms; });
    for (let i = 0; i < 5; i++) { await lim.take(5); t += 1000; }
    expect(slept).toBe(0);
  });
});
