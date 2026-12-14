// The live-check script (scripts/ses-simulator-check.ts) run against the real app and a FakeSes, with the test playing SES's part:
// it answers each mail the way the mailbox simulator does. This proves the script's logic and what it expects from the system.
// It was never run against real SES.
import fs from 'node:fs';
import path from 'node:path';
import { api } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { TODAY } from '../helpers/audience-world';
import { useSendWorld } from '../helpers/sends-world';
import { sesBounce, sesComplaint, sesDelivery, sqsBatch, sqsRecord } from '../helpers/fake-sns';
import { handleEvents } from '../../src/worker/events';
import { addressFor, runCheck, SIM_DOMAIN, type Call } from '../../scripts/ses-simulator-check';

useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const w = useSendWorld('allowlist');

const call: Call & { log: string[] } = Object.assign(async (method: 'GET' | 'POST', path: string, body?: unknown) => {
  call.log.push(`${method} ${path}`);
  const r = method === 'GET' ? await api().get(path).set(manager()) : await api().post(path).set(manager()).send(body as object);
  return { status: r.status, body: r.body };
}, { log: [] as string[] });
beforeEach(() => { call.log.length = 0; });

/** Plays the mailbox simulator: answers every mail it has not answered yet, as SES would through SNS and SQS. */
function simulator() {
  const answered = new Set<string>();
  return async () => {
    await w.drain();
    for (const m of w.ses.sent) {
      if (answered.has(m.messageId) || m.subject.startsWith('[TEST]')) continue;
      answered.add(m.messageId);
      const to = m.to[0];
      const tags = Object.fromEntries(Object.entries(m.tags ?? {}).map(([k, v]) => [k, [v]]));
      const base = { messageId: m.messageId, to: [to], tags };
      const events = to.startsWith('bounce') ? [sesBounce({ ...base, type: 'Permanent', subType: 'General' })]
        : to.startsWith('complaint') ? [sesDelivery(base), sesComplaint(base)] : [sesDelivery(base)];
      await handleEvents(sqsBatch(...events.map((e) => sqsRecord(e, { raw: true }))));
    }
  };
}

async function ids() {
  const sender = await w.mkSender('marketing');
  const cv = await w.mkContent('marketing');
  return { senderId: sender.id as string, contentVersionId: cv.id };
}
const run = async (extra: Record<string, unknown> = {}) => runCheck(call, { ...(await ids()), domain: SIM_DOMAIN, sleep: async () => {}, pollMs: 0, onPoll: simulator(), ...extra });
const failed = (cs: { name: string; ok: boolean }[]) => cs.filter((c) => !c.ok).map((c) => c.name);

describe('ses-simulator-check', () => {
  it('passes against a system that works, and mails only success@, bounce@ and complaint@', async () => {
    const checks = await run();
    expect(failed(checks)).toEqual([]);
    expect(checks.map((c) => c.name)).toHaveLength(11);
    const mails = w.ses.sent.map((m) => m.to[0]).sort();
    expect(mails).toEqual([`bounce@${SIM_DOMAIN}`, `complaint@${SIM_DOMAIN}`, `success@${SIM_DOMAIN}`, `success@${SIM_DOMAIN}`]); // the [TEST] mail went to success@ too
    // the second send was reviewed and canceled, never started
    const sends = await w.rows(`SELECT status, frozen_at FROM mail_sends ORDER BY created_at`);
    expect(sends.map((s) => s.status)).toEqual(['sent', 'canceled']);
    expect(sends[1].frozen_at).toBeNull();
  });

  it('a second run with the same addresses stops at the review (the bad ones are suppressed now); with a label it passes again', async () => {
    expect(failed(await run())).toEqual([]);
    const again = await run();
    expect(failed(again)).toEqual(['review: 3 addresses, only simulator addresses, no blockers']);
    const labeled = await run({ label: 'run2' });
    expect(failed(labeled)).toEqual([]);
    expect(w.ses.sent.map((m) => m.to[0])).toContain(`bounce+run2@${SIM_DOMAIN}`);
  });

  it('does nothing but read when the mode is off or the kill switch is on', async () => {
    process.env.MAIL_SEND_MODE = 'off';
    expect(failed(await run())).toEqual(['send mode lets the simulator through']);
    expect(call.log.every((l) => l.startsWith('GET'))).toBe(true);
    process.env.MAIL_SEND_MODE = 'allowlist';
    await api().post('/send-control/pause').set(manager()).send({ reason: 'test' });
    call.log.length = 0;
    expect(failed(await run())).toEqual(['kill switch is off']);
    expect(call.log.filter((l) => l.startsWith('POST'))).toEqual([]);
  });

  it('refuses live mode unless --allow-live is given', async () => {
    process.env.MAIL_SEND_MODE = 'live';
    process.env.MAIL_LIVE_OK = '1';
    expect(failed(await run())).toEqual(['send mode lets the simulator through']);
    expect(failed(await run({ allowLive: true }))).toEqual([]);
  });

  it('reports what is missing when SES never answers', async () => {
    let polls = 0;
    const checks = await run({ onPoll: async () => { await w.drain(); polls++; }, waitMs: 0, domain: SIM_DOMAIN });
    expect(polls).toBeGreaterThan(0);
    const bad = checks.filter((c) => !c.ok).map((c) => c.name);
    expect(bad).toContain('report: delivered 1, bounced 1, complained 1');
    expect(bad).toContain('bounce@ is suppressed for all mail (source bounce)');
    expect(checks.find((c) => c.name.startsWith('report:'))!.detail).toContain('still waiting 3');
  });
});

describe('the address guard', () => {
  it('builds only simulator addresses, with an optional plain label', () => {
    expect(addressFor('bounce', undefined)).toBe('bounce@simulator.amazonses.com');
    expect(addressFor('success', 'run2')).toBe('success+run2@simulator.amazonses.com');
    for (const bad of ['x y', '', 'a'.repeat(21), 'a+b']) expect(() => addressFor('success', bad)).toThrow('label');
  });

  it('the command line cannot change the domain, and the script runs nothing without --yes', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../scripts/ses-simulator-check.ts'), 'utf8');
    const cli = src.slice(src.indexOf('async function main'));
    expect(cli).not.toMatch(/domain/);
    expect(cli).toMatch(/a\.yes !== true\) \{ console\.log\('Nothing was done/);
    expect(src).not.toMatch(/process\.argv.*domain/);
  });
});
