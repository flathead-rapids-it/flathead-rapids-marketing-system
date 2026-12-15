import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { ApiError } from '../lib/api';
import { countFrom, scheduleText, sendNowText, submitGate } from '../components/mail/SendActions';
import type { MailApi, Send } from '../lib/mail-api';
import { duplicateBody } from '../lib/mail-calendar';
import { cancelText } from '../lib/mail-api';
import { createElement } from 'react';
import SendActions from '../components/mail/SendActions';
import { html, SEND } from './helpers/mail';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const root = join(__dirname, '..');
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []; });
const read = (f: string) => readFileSync(f, 'utf8');

describe('one send gate', () => {
  const all = [...files(join(root, 'components')), ...files(join(root, 'app'))];
  it('lets only SendActions.tsx call startSend or scheduleSend', () => {
    const users = all.filter((f) => /\.(startSend|scheduleSend)\(/.test(read(f))).map((f) => f.slice(root.length + 1));
    expect(users).toEqual(['components/mail/SendActions.tsx']);
  });
  it('defines the two calls only in lib/mail-api.ts, and nothing else in lib calls them', () => {
    const lib = files(join(root, 'lib')).filter((f) => /\.(startSend|scheduleSend)\(|\b(startSend|scheduleSend):/.test(read(f))).map((f) => f.slice(root.length + 1));
    expect(lib).toEqual(['lib/mail-api.ts']);
  });
  it('sends pause, resume, cancel, unschedule and the test through the same module (the Emails list may also cancel a draft, by design 3.2)', () => {
    const t = read(join(root, 'components/mail/SendActions.tsx'));
    for (const c of ['pauseSend', 'resumeSend', 'cancelSend', 'unscheduleSend', 'testSend']) expect(t).toContain(`api.${c}(`);
    for (const f of all.filter((x) => !x.endsWith('SendActions.tsx'))) expect(`${f}: ${/\.(pauseSend|resumeSend|unscheduleSend|testSend)\(/.test(read(f))}`).toBe(`${f}: false`);
    const cancel = all.filter((f) => /\.cancelSend\(/.test(read(f))).map((f) => f.slice(root.length + 1));
    expect(cancel.every((f) => ['components/mail/SendActions.tsx', 'components/mail/EmailsList.tsx'].includes(f))).toBe(true);
  });
  it('has no raw send path or destructured startSend outside lib/mail-api.ts and the admin live check', () => {
    const everything = [...all, ...files(join(root, 'lib'))];
    const raw = /sends\/\$\{[^}]+\}\/(start|schedule|unschedule|pause|resume|cancel|test)\b|sends\/[a-z0-9_-]+\/(start|schedule|unschedule|pause|resume|cancel|test)\b|\['(startSend|scheduleSend)'\]|\{[^{}]*\b(startSend|scheduleSend)\b[^{}]*\}\s*=/;
    const users = everything.filter((f) => raw.test(read(f))).map((f) => f.slice(root.length + 1)).sort();
    expect(users).toEqual(['lib/mail-api.ts', 'lib/mail-live-check.ts']);
  });
  it('mails only simulator addresses from the live check', () => {
    const lc = require('../lib/mail-live-check');
    for (const k of lc.KINDS) expect(lc.isSimulator(lc.simAddress(k, 'abc123'))).toBe(true);
    expect(() => lc.safeAddress('person@example.com')).toThrow('simulator');
    expect(() => lc.safeAddress('success@simulator.amazonses.com.evil.com')).toThrow();
  });
  it('keeps the props contract of design 6.1', () => {
    const t = read(join(root, 'components/mail/SendActions.tsx'));
    expect(t).toMatch(/send: Send;\s*api: MailApi;\s*admin: boolean;/);
    expect(t).toContain('review?: boolean;');
    expect(t).toContain('onChanged: () => void;');
    expect(t).toContain("layout: 'detail' | 'checklist';");
  });
  it('tells the person the audience is read again when sending starts, and has no mailbox link or consent words', () => {
    const t = read(join(root, 'components/mail/SendActions.tsx'));
    expect(t).toContain('The audience is read again when sending starts, not when you schedule it.');
    expect(t).not.toMatch(/mailto:|mailbox|consent/i);
  });
});

const err409 = (n: number) => new ApiError(`The audience now has ${n} addresses, not 400. Review it again.`, 409, 'COUNT_CHANGED');
const fakeApi = (over: Partial<Record<'startSend' | 'scheduleSend', jest.Mock>>) =>
  ({ startSend: jest.fn(), scheduleSend: jest.fn(), ...over }) as unknown as MailApi & { startSend: jest.Mock; scheduleSend: jest.Mock };

describe('submitGate (the portal never calls the real service here)', () => {
  it('starts once with the count that was shown', async () => {
    const api = fakeApi({ startSend: jest.fn().mockResolvedValue({}) });
    expect(await submitGate(api, 'id1', 'now', '', 412)).toEqual({ done: expect.stringContaining('Started') });
    expect(api.startSend).toHaveBeenCalledTimes(1);
    expect(api.startSend).toHaveBeenCalledWith('id1', 412);
    expect(api.scheduleSend).not.toHaveBeenCalled();
  });
  it('schedules once with the time and the shown count, and passes on the service warning', async () => {
    const api = fakeApi({ scheduleSend: jest.fn().mockResolvedValue({ data: { club_time: 'Fri 9:00', zone: 'America/Denver' }, warnings: [{ code: 'KILL_SWITCH_ON', message: 'Sending is stopped; it will wait.' }] }) });
    const r = await submitGate(api, 'id1', 'later', '2026-12-20T09:00', 412);
    expect(r).toEqual({ done: 'Scheduled for Fri 9:00 (America/Denver). Sending is stopped; it will wait.' });
    expect(api.scheduleSend).toHaveBeenCalledWith('id1', { scheduled_at: '2026-12-20T09:00', expected_count: 412 });
    expect(api.startSend).not.toHaveBeenCalled();
  });
  it('answers a 409 COUNT_CHANGED with the new count and makes exactly one request (no retry)', async () => {
    const api = fakeApi({ startSend: jest.fn().mockRejectedValue(err409(430)) });
    const r = await submitGate(api, 'id1', 'now', '', 400);
    expect(r).toEqual({ changed: expect.stringContaining('now has 430 addresses') });
    expect(api.startSend).toHaveBeenCalledTimes(1);
    const api2 = fakeApi({ scheduleSend: jest.fn().mockRejectedValue(err409(430)) });
    expect(await submitGate(api2, 'id1', 'later', '2026-12-20T09:00', 400)).toHaveProperty('changed');
    expect(api2.scheduleSend).toHaveBeenCalledTimes(1);
  });
  it('lets every other error through, so the modal shows it', async () => {
    const api = fakeApi({ startSend: jest.fn().mockRejectedValue(new ApiError('Send yourself a test first', 409, 'TEST_SEND_REQUIRED')) });
    await expect(submitGate(api, 'id1', 'now', '', 5)).rejects.toThrow('test first');
    expect(api.startSend).toHaveBeenCalledTimes(1);
  });
  it('reads the new count from the service text', () => {
    expect(countFrom(err409(430))).toBe(430);
    expect(countFrom(new ApiError('x', 409, 'BAD_STATE'))).toBeNull();
    expect(countFrom(new Error('x'))).toBeNull();
  });
  it('treats a count of 0 as a changed count, not as a generic error', async () => {
    expect(countFrom(err409(0))).toBe(0);
    const api = fakeApi({ startSend: jest.fn().mockRejectedValue(err409(0)) });
    expect(await submitGate(api, 'id1', 'now', '', 5)).toHaveProperty('changed');
  });
});

describe('button words', () => {
  it('repeat the count, and a guaranteed email says it ignores opt-outs', () => {
    expect(sendNowText(412, false)).toBe('Send to 412 addresses');
    expect(sendNowText(1, false)).toBe('Send to 1 address');
    expect(sendNowText(3, true)).toBe('Send to 3 addresses, ignoring opt-outs');
    expect(scheduleText('2026-12-20 09:00')).toBe('Schedule for 2026-12-20 09:00');
  });
});

describe('the three fixed slots', () => {
  const draw = (status: Send['status'], layout: 'detail' | 'checklist' = 'detail') =>
    html(createElement(SendActions, { send: { ...SEND, status }, api: {} as MailApi, admin: false, onChanged: () => undefined, layout }));
  it.each([
    ['draft', 'Review and send', 'Cancel'],
    ['scheduled', 'Reschedule', 'Cancel schedule'],
    ['sending', 'Pause', 'Cancel sending'],
    ['paused', 'Resume', 'Cancel sending'],
    ['sent', 'View report', null],
    ['canceled', 'View report', null],
  ] as const)('%s: slot 1 %s, slot 2 Duplicate, slot 3 %s', (status, one, three) => {
    const out = draw(status);
    const at = (t: string) => out.indexOf(`>${t}<`);
    expect(at(one)).toBeGreaterThan(-1);
    expect(at('Duplicate')).toBeGreaterThan(at(one));
    if (three) expect(at(three)).toBeGreaterThan(at('Duplicate'));
    expect(out.match(/sm:order-[123]/g)).toEqual(['sm:order-1', 'sm:order-2', 'sm:order-3']);
  });
  it('shows the test row only on a draft, and the checklist layout only moves the buttons', () => {
    expect(draw('draft')).toContain('Send a test to me');
    expect(draw('sent')).not.toContain('Send a test to me');
    expect(draw('draft', 'checklist')).toContain('data-layout="checklist"');
    expect(draw('draft')).not.toContain('role="dialog"');
  });
  it('asks a short question to remove a draft, and the full one once mail may have gone out', () => {
    expect(cancelText('draft')).toBe('Remove this draft? It moves to Canceled.');
    for (const s of ['scheduled', 'sending', 'paused'] as const) expect(cancelText(s)).toContain('cannot be taken back');
  });
  it('shows an Audience ID chip only for a group or segment, and a readable date on Problems (source rules)', () => {
    expect(read(join(root, 'components/mail/SendView.tsx'))).toContain('{(gid ?? sid) && <IdChip');
    expect(read(join(root, 'components/mail/ProblemsList.tsx'))).toContain('since {dayLabel(fromDay)}');
  });
  it('opens the Review modal from ?review=1 only on a draft or a scheduled email', () => {
    const open = (status: Send['status']) => html(createElement(SendActions, { send: { ...SEND, status }, api: {} as MailApi, admin: false, review: true, onChanged: () => undefined, layout: 'detail' }));
    expect(open('draft')).toContain('role="dialog"');
    expect(open('scheduled')).toContain('role="dialog"');
    for (const s of ['sending', 'queued', 'sent', 'paused', 'canceled', 'failed'] as const) expect(open(s)).not.toContain('role="dialog"');
  });
  it('builds the Duplicate body with the one shared helper', () => {
    expect(read(join(root, 'components/mail/SendActions.tsx'))).toContain('duplicateBody(send)');
    const g = duplicateBody({ ...SEND, type: 'guaranteed', purpose: 'Rules change' });
    expect(g).toMatchObject({ name: 'Copy of Saturday games', type: 'guaranteed', purpose: 'Rules change' });
    expect(duplicateBody(SEND)).not.toHaveProperty('purpose');
  });
});
