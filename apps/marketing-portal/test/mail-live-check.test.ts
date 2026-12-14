import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'fs';
import { join } from 'path';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

import { LiveCheckBody, WARNING } from '../components/mail/LiveCheck';
import { SIM_DOMAIN, freshSteps, isCheck, isSimulator, newLabel, runLiveCheck, safeAddress, simAddress, verdict, type Step } from '../lib/mail-live-check';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

interface Opts { mode?: string; paused?: boolean; reportNeverArrives?: boolean; lintBad?: boolean; failOn?: string; noSender?: boolean }

/** A fake mail API that plays the service and SES. It records every call. */
function fake(o: Opts = {}) {
  const calls: { method: string; path: string; body?: any }[] = [];
  const sends: string[] = [];
  let polls = 0;
  const req = async (method: string, path: string, body?: any): Promise<any> => {
    calls.push({ method, path, body });
    const p = path.replace('/mail/v1', '');
    if (o.failOn && p.startsWith(o.failOn)) throw Object.assign(new Error('Boom from the service'), { status: 500, code: 'BOOM' });
    if (p === '/send-control') return { data: { mode: o.mode ?? 'allowlist', mode_note: null, kill_switch: { paused: o.paused ?? false, reason: o.paused ? 'on' : null } } };
    if (p === '/senders') return { data: o.noSender ? [] : [{ id: 'sender-1', kind: 'marketing', active: true, from_address: 'news@flatheadrapids.com' }, { id: 'sender-2', kind: 'guaranteed', active: true, from_address: 'office@flatheadrapids.com' }] };
    if (p.startsWith('/templates?')) return { data: [] };
    if (p === '/templates' && method === 'POST') return { data: { template: { id: 'tpl-1' }, version: { id: 'tv-1', mjml: '{{slot:headline}}{{slot_p:body}}{{slot:button_url}}{{slot:subject}}', lint: { ok: true, errors: [], warnings: [] } } } };
    if (p.startsWith('/contents?')) return { data: [] };
    if (p === '/contents' && method === 'POST') return { data: { id: 'c-1' } };
    if (p === '/contents/c-1') return { data: { version: null } };
    if (p === '/contents/c-1/versions') return { data: { id: 'cv-1', version: 1, lint: o.lintBad ? { ok: false, errors: [{ message: 'Add a footer.' }] } : { ok: true, errors: [] } } };
    if (p === '/people') return { data: { id: `p-${calls.length}` } };
    if (/^\/people\/[^/]+\/addresses$/.test(p)) return { data: {} };
    if (p === '/groups') return { data: { id: 'g-1', member_count: 3 } };
    if (p === '/sends' && method === 'POST') { const id = `s-${sends.length + 1}`; sends.push(id); return { data: { id } }; }
    if (/\/test$/.test(p)) return { data: { test_recorded: true, results: [] } };
    if (/\/review$/.test(p)) {
      const first = p.includes('s-1');
      return { data: first ? { counts: { addresses_to_mail: 3 }, samples: ['success', 'bounce', 'complaint'].map((k) => ({ to: `${k}+abc123@${SIM_DOMAIN}` })), blockers: [] } : { counts: { addresses_to_mail: 1 }, skipped: { items: [{ reason: 'bounced' }, { reason: 'complained' }] }, blockers: [] } };
    }
    if (/\/start$/.test(p)) return { data: {} };
    if (/\/report$/.test(p)) {
      polls++;
      const ok = !o.reportNeverArrives && polls >= 2;
      return { data: { headline: { mailed: 3, delivered: ok ? 1 : 0, bounced: ok ? 1 : 0, complained: ok ? 1 : 0 }, other: { failed: 0, unknown: 0, accepted_no_result_yet: ok ? 0 : 3 } } };
    }
    if (p.startsWith('/suppressions')) {
      if (p.includes('bounce')) return { data: [{ scope: 'all', source: 'bounce' }] };
      if (p.includes('complaint')) return { data: [{ scope: 'all', source: 'complaint' }] };
      return { data: [] };
    }
    if (/\/events/.test(p)) return { data: [{ event_type: 'delivery' }, { event_type: 'bounce' }, { event_type: 'complaint' }] };
    if (/\/cancel$/.test(p)) return { data: {} };
    throw new Error(`unexpected call ${method} ${path}`);
  };
  return { api: { request: req as never }, calls };
}

async function run(o: Opts = {}, extra: Partial<Parameters<typeof runLiveCheck>[1]> = {}) {
  const f = fake(o);
  const seen: Step[][] = [];
  let t = 0;
  const steps = await runLiveCheck(f.api, { label: 'abc123', onUpdate: (s) => seen.push(s), sleep: async () => { t += 5000; }, now: () => t, pollMs: 5000, waitMs: 20_000, ...extra });
  return { ...f, steps, seen };
}

const mailedAddresses = (calls: { method: string; path: string; body?: any }[]) =>
  calls.flatMap((c) => [c.body?.address, ...(c.body?.to ?? [])]).filter((a): a is string => typeof a === 'string');

describe('addresses', () => {
  it('builds only simulator addresses and refuses anything else', () => {
    expect(simAddress('bounce', 'run2')).toBe(`bounce+run2@${SIM_DOMAIN}`);
    expect(() => simAddress('bounce', 'a b')).toThrow();
    expect(() => safeAddress('someone@gmail.com')).toThrow(/simulator/);
    expect(() => safeAddress(`success@evil.${SIM_DOMAIN}.example.org`)).toThrow();
    expect(() => safeAddress(`other@${SIM_DOMAIN}`)).toThrow();
    expect(isSimulator(`complaint+x1@${SIM_DOMAIN}`)).toBe(true);
  });
  it('makes a fresh label each run, letters and digits only', () => {
    const a = newLabel(1_800_000_000_000, 0.1), b = newLabel(1_800_000_000_001, 0.9);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-z0-9]{1,20}$/);
  });
  it('hard-codes the domain: the source has no other mail domain except the sender', () => {
    const root = join(__dirname, '..');
    for (const f of ['lib/mail-live-check.ts', 'components/mail/LiveCheck.tsx']) {
      const t = readFileSync(join(root, f), 'utf8');
      const found = (t.match(/[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g) ?? []).filter((a) => !/^(success|bounce|complaint)@$/.test(a));
      for (const a of found) expect(a).toMatch(/^news@flatheadrapids\.com$|^[A-Za-z0-9._+-]*@\$?\{?SIM/);
      expect(t).not.toMatch(/MAIL_SEND_MODE|MAIL_LIVE_OK|send-mode|set-mode/);
    }
  });
});

describe('a full run', () => {
  it('passes all 11 checks in order and uses only simulator addresses', async () => {
    const { steps, calls } = await run();
    expect(steps.filter(isCheck)).toHaveLength(11);
    expect(steps.map((s) => s.status)).toEqual(steps.map(() => 'pass'));
    expect(verdict(steps, false).kind).toBe('pass');
    const addrs = mailedAddresses(calls);
    expect(addrs).toHaveLength(4); // 3 saved addresses + 1 test recipient
    for (const a of addrs) expect(isSimulator(a)).toBe(true);
    expect(addrs.filter((a) => a.startsWith('success+abc123@'))).toHaveLength(2);
  });
  it('creates the layout from the newsletter starter and the sender is picked by itself', async () => {
    const { calls } = await run();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/mail/v1/templates')?.body).toEqual({ name: expect.any(String), starter_key: 'newsletter' });
    expect(calls.find((c) => c.path === '/mail/v1/sends' && c.method === 'POST')?.body).toMatchObject({ type: 'marketing', sender_id: 'sender-1', content_version_id: 'cv-1' });
  });
  it('runs the steps in the same order as the script', async () => {
    const { calls } = await run();
    const order = ['GET /mail/v1/send-control', 'GET /mail/v1/senders', 'POST /mail/v1/people', 'POST /mail/v1/groups', 'POST /mail/v1/sends', 'POST /mail/v1/sends/s-1/test', 'GET /mail/v1/sends/s-1/review',
      'POST /mail/v1/sends/s-1/start', 'GET /mail/v1/sends/s-1/report', 'GET /mail/v1/suppressions', 'GET /mail/v1/sends/s-1/events', 'POST /mail/v1/sends/s-2/cancel'];
    let at = -1;
    for (const o of order) {
      const i = calls.findIndex((c, n) => n > at && `${c.method} ${c.path}`.startsWith(o));
      expect(i).toBeGreaterThan(at);
      at = i;
    }
  });
  it('shows each step as pending, then running, then PASS or FAIL', async () => {
    const { seen } = await run();
    expect(seen[0].every((s) => s.status === 'pending' || s.status === 'running')).toBe(true);
    const states = seen.map((s) => s.find((x) => x.key === 'test')!.status);
    expect(states.indexOf('running')).toBeLessThan(states.indexOf('pass'));
  });
  it('never starts the second send', async () => {
    const { calls } = await run();
    expect(calls.filter((c) => /\/start$/.test(c.path)).map((c) => c.path)).toEqual(['/mail/v1/sends/s-1/start']);
    expect(calls.some((c) => c.path === '/mail/v1/sends/s-2/cancel')).toBe(true);
  });
});

describe('refusals and failures', () => {
  it.each([['off'], ['dryrun'], ['live']])('refuses to start when the mode is %s, and writes nothing', async (mode) => {
    const { steps, calls } = await run({ mode });
    expect(steps[0].status).toBe('fail');
    expect(steps[0].plain).toMatch(mode === 'live' ? /not run on live/ : /Terraform/);
    expect(calls.every((c) => c.method === 'GET' && c.path === '/mail/v1/send-control')).toBe(true);
    expect(steps.slice(1).every((s) => s.status === 'pending')).toBe(true);
    expect(verdict(steps, false).kind).toBe('fail');
  });
  it('refuses to start while the kill switch is on', async () => {
    const { steps, calls } = await run({ paused: true });
    expect(steps.find((s) => s.key === 'kill')!.status).toBe('fail');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('says plainly when there is no marketing sender', async () => {
    const { steps, calls } = await run({ noSender: true });
    expect(steps.find((s) => s.key === 'ready')!.plain).toContain('news@flatheadrapids.com');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('fails the set up when the message does not pass lint', async () => {
    const { steps } = await run({ lintBad: true });
    expect(steps.find((s) => s.key === 'ready')).toMatchObject({ status: 'fail' });
    expect(steps.find((s) => s.key === 'ready')!.plain).toContain('Add a footer.');
  });
  it('fails the report step when Amazon never answers, keeps going, and shows the raw answer', async () => {
    const { steps, calls } = await run({ reportNeverArrives: true });
    const r = steps.find((s) => s.key === 'report')!;
    expect(r.status).toBe('fail');
    expect(r.plain).toContain('still waiting 3');
    expect(r.raw).toMatchObject({ headline: { mailed: 3 } });
    expect(steps.find((s) => s.key === 'second')!.status).toBe('pass');
    expect(calls.filter((c) => /\/start$/.test(c.path))).toHaveLength(1);
  });
  it('turns an API error into a FAIL with the service words, and stops', async () => {
    const { steps } = await run({ failOn: '/groups' });
    const p = steps.find((s) => s.key === 'people')!;
    expect(p.status).toBe('fail');
    expect(p.plain).toContain('Boom from the service');
    expect(steps.find((s) => s.key === 'test')!.status).toBe('pending');
  });
  it('stops at the next step when Stop all sending was pressed', async () => {
    let n = 0;
    const { steps, calls } = await run({}, { shouldStop: () => ++n > 4 });
    expect(steps.some((s) => s.status === 'fail' && s.plain.startsWith('Stopped'))).toBe(true);
    expect(calls.some((c) => /\/start$/.test(c.path))).toBe(false);
  });
});

describe('the page', () => {
  const props = { steps: freshSteps(), running: false, control: null, label: null, sendId: null, onRun: () => {}, onStop: () => {}, stopping: false, error: null };
  it('shows the warning, Run live check, Stop all sending and the verdict for an admin', () => {
    const out = html(createElement(LiveCheckBody, { ...props, admin: true }));
    expect(out).toContain('Run live check');
    expect(out).toContain('Stop all sending');
    expect(out).toContain('Verdict');
    expect(out).toContain(WARNING.replace(/'/g, '&#x27;'));
    expect(out).toContain('3 test mails');
    expect(out).toContain('Terraform');
    expect(out).not.toMatch(/MAIL_SEND_MODE/);
  });
  it('shows no run button to someone who is not an admin', () => {
    const out = html(createElement(LiveCheckBody, { ...props, admin: false }));
    expect(out).toContain('Only an admin');
    expect(out).not.toContain('Run live check');
  });
  it('lists every step and folds the raw answer away', () => {
    const steps = freshSteps().map((s, i) => (i === 0 ? { ...s, status: 'fail' as const, plain: 'Sending mode is "off".', raw: { data: { mode: 'off' } } } : s));
    const out = html(createElement(LiveCheckBody, { ...props, steps, admin: true, sendId: '11111111-2222-3333-4444-555555555555', label: 'abc123' }));
    expect(out).toContain('FAIL');
    expect(out).toContain('Show the raw answer');
    expect(out).toContain('<details>');
    expect(out).toContain('Copy Send ID');
    expect(out).toContain('abc123');
    expect((out.match(/<li /g) ?? []).length).toBe(freshSteps().length);
  });
});
