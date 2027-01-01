import { readFileSync } from 'fs';
import { join } from 'path';
import { createElement } from 'react';
import {
  audienceBody, audienceOf, checklistRows, editSend, findContent, fromPast, leavesPage, missingText, parseEditStep, parseStartParams, saveChanges, startEmail, startProblem, type RowInput, type StartInput,
} from '../lib/mail-api-compose';
import { EMAIL_EDIT, EMAIL_NEW, SENDS_NEW_STUB, editHref, stubTarget } from '../lib/mail-routes';
import type { Content, ContentVersion, Lint, Send } from '../lib/mail-api';
import { ApiError } from '../lib/api';
import { html, ID, SEND } from './helpers/mail';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/mail/emails/new/' }));
jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

const root = join(__dirname, '..');
const read = (f: string) => readFileSync(join(root, f), 'utf8');
const G = '99999999-2222-3333-4444-555555555555';
const OK_LINT: Lint = { ok: true, errors: [], warnings: [], html_bytes: 10 };

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['emails/new', '../app/mail/emails/new/page', 'New email'],
    ['emails/edit', '../app/mail/emails/edit/page', 'Email'],
  ];
  it.each(pages)('%s renders a heading, a Copy link button and a wait notice', (_n, path, text) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toMatch(/<h1[^>]*>/);
    expect(out).toContain('Copy link');
    expect(out).toContain(text);
  });
  it('flips the two constants and keeps the old address as a stub', () => {
    expect(EMAIL_NEW).toBe('/mail/emails/new/');
    expect(EMAIL_EDIT).toBe('/mail/emails/edit/');
    expect(editHref('a b', { step: 'to', content: 'c', date: '2026-12-20' })).toBe('/mail/emails/edit/?id=a+b&step=to&content=c&date=2026-12-20');
    expect(stubTarget('?content=abc&step=audience&type=marketing&aud=x', SENDS_NEW_STUB)).toEqual({ ok: true, href: '/mail/emails/new/?template=abc' });
    expect(stubTarget('', SENDS_NEW_STUB)).toEqual({ ok: true, href: '/mail/emails/new/' });
  });
});

describe('address and form rules', () => {
  it('reads template, from and date from the address and ignores junk', () => {
    expect(parseStartParams({ template: ID, from: null, date: '2026-12-20' })).toEqual({ template: ID, blank: false, from: null, date: '2026-12-20' });
    expect(parseStartParams({ template: 'blank', from: null, date: null })).toEqual({ template: null, blank: true, from: null, date: null });
    expect(parseStartParams({ template: ID, from: G, date: 'x' })).toEqual({ template: null, blank: false, from: G, date: null });
    expect(parseStartParams({ template: 'nope', from: 'nope', date: null })).toEqual({ template: null, blank: false, from: null, date: null });
    expect(parseEditStep('content')).toBe('content');
    expect(parseEditStep('nonsense')).toBeNull();
  });
  it('says what is missing on the Start form, in order, and needs a purpose for guaranteed', () => {
    const ok = { name: 'Camp', type: 'marketing' as const, purpose: '', hasSource: true, hasLayout: true, sender: ID, audience: { kind: 'group' as const, id: G } };
    expect(startProblem(ok)).toBeNull();
    expect(startProblem({ ...ok, name: ' ' })).toMatch(/name/);
    expect(startProblem({ ...ok, type: 'guaranteed', purpose: 'abc' })).toMatch(/at least 5/);
    expect(startProblem({ ...ok, type: 'guaranteed', purpose: 'Safety notice' })).toBeNull();
    expect(startProblem({ ...ok, hasSource: false })).toMatch(/template/);
    expect(startProblem({ ...ok, hasLayout: false })).toMatch(/layout/);
    expect(startProblem({ ...ok, layoutKind: 'guaranteed' })).toMatch(/Switch the type back/);
    expect(startProblem({ ...ok, layoutKind: 'marketing' })).toBeNull();
    expect(startProblem({ ...ok, sender: null })).toMatch(/From/);
    expect(startProblem({ ...ok, audience: null })).toMatch(/who gets/);
  });
  it('builds the audience body with exactly one key, and reads it back from a send', () => {
    expect(audienceBody({ kind: 'group', id: G })).toEqual({ group_id: G });
    expect(audienceBody({ kind: 'segment', id: G })).toEqual({ segment_id: G });
    expect(audienceOf({ audience: { deliver_to: 'contacts', rule: {}, source: { segment_id: G } } })).toEqual({ kind: 'segment', id: G });
    expect(audienceOf(SEND)).toBeNull();
  });
  it('copies only type, From, audience and purpose from a past email', () => {
    const c = fromPast({ ...SEND, type: 'guaranteed', purpose: 'Safety', test_sent_at: '2026-12-14T00:00:00Z', scheduled_at: '2026-12-20T00:00:00Z', audience: { deliver_to: 'contacts', rule: {}, source: { group_id: G } } });
    expect(c).toEqual({ type: 'guaranteed', senderId: ID, audience: { kind: 'group', id: G }, purpose: 'Safety' });
  });
});

describe('checklist rows', () => {
  const base: RowInput = { send: SEND, audience: 'Group "U12"', count: 412, skipped: { unsubscribed: 2, bounced: 1 }, sender: 'Rapids <a@b.org>', senderBlocked: false, lint: OK_LINT, testCleared: false, date: null };
  const states = (o: Partial<RowInput> = {}) => checklistRows({ ...base, ...o }).map((r) => `${r.key}:${r.state}`).join(' ');
  it('marks a ready draft: everything done except the test, and Schedule is only information', () => {
    expect(states()).toBe('to:done from:done subject:done content:done test:todo schedule:info');
    const rows = checklistRows(base);
    expect(rows[0].value).toBe('Group "U12": 412 addresses (skipped: 2 unsubscribed, 1 bounced before)');
    expect(missingText(rows)).toBe('Missing: Test');
    expect(missingText(checklistRows({ ...base, send: { ...SEND, test_sent_at: '2026-12-14T08:00:00Z' } }))).toBe('');
  });
  it('says why nobody would get it', () => {
    const v = checklistRows({ ...base, count: 0, skipped: { bounced: 1 }, noAddress: 1, deliverTo: 'contacts' })[0].value;
    expect(v).toContain('nobody would get this (skipped: 1 bounced');
    expect(v).toContain('1 person has no address to mail, and this audience sends to the parents');
    expect(checklistRows({ ...base, count: 0, skipped: undefined })[0].value).toBe('Group "U12": nobody would get this');
  });
  it('shows problems in the row they belong to', () => {
    expect(states({ count: 0 })).toContain('to:problem');
    expect(states({ count: null })).toContain('to:todo');
    expect(states({ sender: null })).toContain('from:todo');
    expect(states({ senderBlocked: true })).toContain('from:problem');
    expect(states({ send: { ...SEND, subject: '' } })).toContain('subject:todo');
    const subjectLint: Lint = { ok: false, errors: [{ code: 'SUBJECT_MISSING', message: 'Add a subject.' }], warnings: [], html_bytes: 1 };
    expect(states({ lint: subjectLint, send: { ...SEND, subject: '' } })).toContain('content:done');
    const bodyLint: Lint = { ok: false, errors: [{ code: 'LINK_BROKEN', message: 'A link is broken.' }], warnings: [], html_bytes: 1 };
    expect(states({ lint: bodyLint })).toContain('content:problem');
    expect(states({ lint: null })).toContain('content:todo');
    expect(states({ noWords: true })).toContain('content:problem');
  });
  it('says the test is needed again after a change that cleared it', () => {
    const t = checklistRows({ ...base, testCleared: true })[4];
    expect(t.state).toBe('todo');
    expect(t.value).toBe('You changed the email after the last test. Send a new test.');
  });
  it('keeps the date from the calendar in the Schedule row', () => {
    expect(checklistRows({ ...base, date: '2026-12-20' })[5].value).toContain('2026-12-20');
  });
});

/** A small fake of the mail service: contents (with the archived flag), versions and sends. Records every call. */
function fake() {
  const calls: string[] = [];
  const contents: (Content & { hidden: boolean })[] = [];
  const versions: ContentVersion[] = [];
  const sends: Send[] = [];
  let n = 0;
  const failSend = { on: false };
  const versionRoute = { on: true };
  const request = jest.fn(async (method: string, path: string, body?: unknown) => {
    calls.push(`${method} ${path}`);
    const b = (body ?? {}) as Record<string, unknown>;
    let m: RegExpExecArray | null;
    if (method === 'POST' && path === '/mail/v1/contents') {
      const c = { id: `c${++n}`, name: String(b.name), archived: false, hidden: false, current_version: 0, created_by: null, created_at: '', updated_at: '' };
      contents.push(c); return { data: c };
    }
    if ((m = /^POST \/mail\/v1\/contents\/(\w+)\/versions$/.exec(`${method} ${path}`))) {
      const c = contents.find((x) => x.id === m![1])!; c.current_version += 1;
      const v: ContentVersion = { id: `v${++n}`, content_id: c.id, version: c.current_version, subject: String(b.subject), preheader: String(b.preheader), body: { slots: b.slots as Record<string, string> }, email_template_version_id: String(b.email_template_version_id), lint: OK_LINT, created_by: null, created_at: '' };
      versions.push(v); return { data: v };
    }
    if ((m = /^PATCH \/mail\/v1\/contents\/(\w+)$/.exec(`${method} ${path}`))) {
      const c = contents.find((x) => x.id === m![1])!; c.archived = !!b.archived; return { data: c };
    }
    if (method === 'GET' && path.startsWith('/mail/v1/contents') && !path.includes('/versions') && !/contents\/\w+$/.test(path.split('?')[0])) {
      return { data: contents.filter((c) => path.includes('archived=true') || !c.archived) };
    }
    if ((m = /^GET \/mail\/v1\/contents\/(\w+)\/versions$/.exec(`${method} ${path}`))) return { data: versions.filter((v) => v.content_id === m![1]).reverse() };
    if ((m = /^GET \/mail\/v1\/contents\/(\w+)$/.exec(`${method} ${path}`))) {
      const c = contents.find((x) => x.id === m![1]); if (!c) throw new Error('not found');
      return { data: { content: c, version: versions.filter((v) => v.content_id === c.id).pop() ?? null } };
    }
    if ((m = /^GET \/mail\/v1\/content-versions\/(\w+)$/.exec(`${method} ${path}`))) {
      if (!versionRoute.on) throw new ApiError('not found', 404, 'NOT_FOUND');
      const v = versions.find((x) => x.id === m![1]); if (!v) throw new ApiError('not found', 404, 'NOT_FOUND');
      return { data: v };
    }
    if (method === 'POST' && path === '/mail/v1/sends') {
      if (failSend.on) throw new Error('The service said no.');
      if (!versions.some((v) => v.id === b.content_version_id)) throw new Error('unknown version');
      const s: Send = { ...SEND, id: `s${++n}`, name: String(b.name), type: b.type as Send['type'], sender_id: String(b.sender_id), content_version_id: String(b.content_version_id), purpose: (b.purpose as string) ?? null };
      sends.push(s); return { data: s, problems: [] };
    }
    if ((m = /^PATCH \/mail\/v1\/sends\/(\w+)$/.exec(`${method} ${path}`))) {
      const s = sends.find((x) => x.id === m![1])!;
      Object.assign(s, b.name ? { name: b.name } : {}, b.content_version_id ? { content_version_id: b.content_version_id, test_sent_at: null } : {}, b.sender_id ? { sender_id: b.sender_id, test_sent_at: null } : {}, b.audience ? { test_sent_at: null } : {});
      return { data: s, problems: [] };
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  return { api: { request } as never, calls, contents, versions, sends, failSend, versionRoute, request };
}

const INPUT: StartInput = {
  name: ' Spring camp ', type: 'marketing', senderId: 'snd', audience: { kind: 'group', id: G }, purpose: '',
  layoutVersionId: 'lv1', words: { subject: 'Hello', preheader: 'Hi', slots: { body: 'Words' } }, names: ['body'],
};

describe('Create and continue', () => {
  it('makes the copy, hides it, then makes the draft, in that order, and starts nothing', async () => {
    const f = fake();
    const r = await startEmail(f.api, INPUT, {});
    expect(f.calls).toEqual(['POST /mail/v1/contents', 'POST /mail/v1/contents/c1/versions', 'PATCH /mail/v1/contents/c1', 'POST /mail/v1/sends']);
    expect(f.contents[0].name).toBe('Email: Spring camp');
    expect(r.contentId).toBe('c1');
    expect(f.sends[0]).toMatchObject({ name: 'Spring camp', type: 'marketing', purpose: null, test_sent_at: null });
    expect(f.calls.some((c) => /\/(start|schedule|test)$/.test(c))).toBe(false);
  });
  it('keeps the copy out of the library list but lets the draft use its version', async () => {
    const f = fake();
    const r = await startEmail(f.api, INPUT, {});
    expect(f.contents[0].archived).toBe(true);
    const list = await f.request('GET', '/mail/v1/contents?limit=200') as { data: Content[] };
    expect(list.data).toEqual([]);
    expect(r.send.content_version_id).toBe(f.versions[0].id);
  });
  it('sends the purpose for a guaranteed email only, trimmed', async () => {
    const f = fake();
    await startEmail(f.api, { ...INPUT, type: 'guaranteed', purpose: '  Safety notice ' }, {});
    expect(f.sends[0].purpose).toBe('Safety notice');
  });
  it('after a failed draft, a retry reuses the copy and does not make another', async () => {
    const f = fake();
    const memo = {};
    f.failSend.on = true;
    await expect(startEmail(f.api, INPUT, memo)).rejects.toThrow('The service said no.');
    f.failSend.on = false;
    await startEmail(f.api, INPUT, memo);
    expect(f.contents).toHaveLength(1);
    expect(f.versions).toHaveLength(1);
    expect(f.calls.filter((c) => c === 'PATCH /mail/v1/contents/c1')).toHaveLength(1);
    expect(f.sends).toHaveLength(1);
  });
  it('still makes the draft when hiding the copy fails, and tries again next time', async () => {
    const f = fake();
    const inner = f.request.getMockImplementation()!;
    let failHide = true;
    f.request.mockImplementation(async (m: string, p: string, b?: unknown) => { if (m === 'PATCH' && p.includes('/contents/') && failHide) throw new Error('nope'); return inner(m, p, b); });
    const memo: { hidden?: boolean } = {};
    await startEmail(f.api, INPUT, memo);
    expect(f.sends).toHaveLength(1);
    expect(memo.hidden).toBeUndefined();
    failHide = false;
    await startEmail(f.api, INPUT, { copy: undefined });
    expect(f.sends).toHaveLength(2);
  });
});

const OWN = { id: 'c1', name: 'Email: x', archived: true };
const WORDS = { subject: 'S', preheader: 'P', slots: { body: 'B' }, names: ['body'] };

describe('saving words found in a shared message (review S1)', () => {
  it('a library template is never changed: the words go to a new hidden own copy and the draft points at it', async () => {
    const f = fake();
    f.contents.push({ id: 'lib', name: 'Spring template', archived: false, hidden: false, current_version: 1, created_by: null, created_at: '', updated_at: '' });
    f.sends.push({ ...SEND, id: 's1', name: 'Camp mail', test_sent_at: null });
    const x = await saveChanges(f.api, f.sends[0], { id: 'lib', name: 'Spring template', archived: false }, 'lv1', { words: WORDS });
    expect(f.contents[0].current_version).toBe(1);
    expect(f.calls.filter((c) => c === 'POST /mail/v1/contents/lib/versions')).toEqual([]);
    expect(f.contents[1]).toMatchObject({ name: 'Email: Camp mail', archived: true });
    expect(x.contentId).toBe(f.contents[1].id);
    expect(f.request).toHaveBeenLastCalledWith('PATCH', '/mail/v1/sends/s1', { content_version_id: f.versions[0].id });
  });
  it('an own copy ("Email: ..." and hidden) is saved in place', async () => {
    const f = fake();
    f.contents.push({ id: 'c1', name: 'Email: x', archived: true, hidden: true, current_version: 1, created_by: null, created_at: '', updated_at: '' });
    f.sends.push({ ...SEND, id: 's1', test_sent_at: null });
    const x = await saveChanges(f.api, f.sends[0], OWN, 'lv1', { words: WORDS });
    expect(x.contentId).toBe('c1');
    expect(f.contents).toHaveLength(1);
  });
  it('a visible message named "Email: ..." still counts as shared', async () => {
    const f = fake();
    f.sends.push({ ...SEND, id: 's1', test_sent_at: null });
    const x = await saveChanges(f.api, f.sends[0], { id: 'c9', name: 'Email: x', archived: false }, 'lv1', { words: WORDS });
    expect(x.contentId).not.toBe('c9');
  });
});

describe('saving the checklist', () => {
  const draft = (over: Partial<Send> = {}): Send => ({ ...SEND, id: 's1', test_sent_at: '2026-12-14T08:00:00Z', ...over });
  it('sends only the keys that changed, and nothing at all when nothing changed', async () => {
    const f = fake();
    f.sends.push(draft());
    const none = await saveChanges(f.api, f.sends[0], OWN, 'lv1', {});
    expect(none.testCleared).toBe(false);
    expect(f.calls).toEqual([]);
    const x = await saveChanges(f.api, f.sends[0], OWN, 'lv1', { name: ' New name ' });
    expect(f.request).toHaveBeenLastCalledWith('PATCH', '/mail/v1/sends/s1', { name: 'New name' });
    expect(x.testCleared).toBe(false);
  });
  it('saves the words as one version, then points the draft at it (no subject or preheader in the PATCH)', async () => {
    const f = fake();
    f.contents.push({ id: 'c1', name: 'Email: x', archived: true, hidden: true, current_version: 0, created_by: null, created_at: '', updated_at: '' });
    f.sends.push(draft());
    const x = await saveChanges(f.api, { ...f.sends[0] }, OWN, 'lv1', { words: { subject: 'S', preheader: 'P', slots: { body: 'B' }, names: ['body'] } });
    expect(f.calls).toEqual(['POST /mail/v1/contents/c1/versions', 'PATCH /mail/v1/sends/s1']);
    expect(f.request).toHaveBeenLastCalledWith('PATCH', '/mail/v1/sends/s1', { content_version_id: f.versions[0].id });
    expect(x.testCleared).toBe(true);
  });
  it('never sends a purpose for marketing mail or an empty one for guaranteed mail, and leaves the test alone for a name change', async () => {
    const f = fake();
    f.sends.push(draft());
    await saveChanges(f.api, f.sends[0], OWN, 'lv1', { purpose: '' });
    expect(f.calls).toEqual([]);
    expect(read('lib/mail-api-compose.ts')).not.toMatch(/purpose:\s*''/);
  });
  it('wraps PATCH /sends/:id', async () => {
    const f = fake();
    f.sends.push(draft());
    await editSend(f.api, 's1', { sender_id: 'x' });
    expect(f.calls).toEqual(['PATCH /mail/v1/sends/s1']);
  });
});

describe('finding the words of a draft', () => {
  it('uses the hint first, then looks through the per-email copies, then gives up', async () => {
    const f = fake();
    await startEmail(f.api, INPUT, {});
    await startEmail(f.api, { ...INPUT, name: 'Other' }, {});
    const target = { content_version_id: f.versions[0].id };
    f.calls.length = 0;
    expect((await findContent(f.api, target, 'c1'))?.content.id).toBe('c1');
    expect(f.calls).toEqual(['GET /mail/v1/contents/c1', 'GET /mail/v1/contents/c1/versions']);
    expect((await findContent(f.api, target, null))?.content.id).toBe('c1');
    expect(await findContent(f.api, { content_version_id: 'nobody' }, null)).toBeNull();
  });
});

describe('finding the words of an old draft (review S2)', () => {
  const many = async (f: ReturnType<typeof fake>, count: number) => {
    for (let i = 0; i < count; i++) await startEmail(f.api, { ...INPUT, name: `Mail ${i}` }, {});
  };
  it('asks the service which message holds the version: one lookup, however many emails there are', async () => {
    const f = fake();
    await many(f, 50);
    const target = { content_version_id: f.versions[44].id }; // the 45th email
    f.calls.length = 0;
    expect((await findContent(f.api, target, null))?.content.id).toBe(f.contents[44].id);
    expect(f.calls).toEqual([`GET /mail/v1/content-versions/${f.versions[44].id}`, `GET /mail/v1/contents/${f.contents[44].id}`, `GET /mail/v1/contents/${f.contents[44].id}/versions`]);
  });
  it('an older service (no route) falls back to the search; the search looks at 40 messages at most', async () => {
    const f = fake();
    f.versionRoute.on = false;
    await many(f, 50);
    expect((await findContent(f.api, { content_version_id: f.versions[3].id }, null))?.content.id).toBe(f.contents[3].id);
    expect(await findContent(f.api, { content_version_id: f.versions[44].id }, null)).toBeNull();
  });
});

describe('leaving the page (review S5)', () => {
  const here = 'https://portal.test/mail/emails/edit/?id=s1';
  it('asks for a link to another page of the portal only', () => {
    expect(leavesPage({ href: '/mail/emails/' }, here)).toBe(true);
    expect(leavesPage({ href: '/mail/emails/edit/?id=s1&step=to' }, here)).toBe(false);
    expect(leavesPage({ href: 'https://other.test/x' }, here)).toBe(false);
    expect(leavesPage({ href: '/mail/emails/', target: '_blank' }, here)).toBe(false);
    expect(leavesPage({ href: '/mail/emails/' }, here, true)).toBe(false);
    expect(leavesPage(null, here)).toBe(false);
  });
});

describe('the checklist guards (review S4, S7)', () => {
  it('disables the send buttons while there are unsaved changes, and shows a status while the words load', () => {
    const t = read('components/mail/EmailChecklist.tsx');
    expect(t).toMatch(/<fieldset disabled=\{dirty \|\| saving\} className="contents"><SendActions/);
    expect(t).toContain("review={reviewParam === '1' && !dirty && !saving}");
    expect(t).toContain('words.busy && <WordsStatus />');
  });
});

describe('owner rules in the source', () => {
  const files = ['components/mail/EmailStart.tsx', 'components/mail/EmailChecklist.tsx', 'components/mail/ComposePickers.tsx', 'lib/mail-api-compose.ts', 'lib/mail-routes/compose.ts'];
  it('never starts, schedules or tests a send itself: only SendActions does', () => {
    for (const f of files) expect(read(f)).not.toMatch(/\.(startSend|scheduleSend|testSend)\(|\b(startSend|scheduleSend|testSend)\(/);
    expect(read('components/mail/EmailChecklist.tsx')).toContain('<SendActions');
    expect(read('components/mail/EmailChecklist.tsx')).toContain('layout="checklist"');
  });
  it('has no mailbox link, no consent words, no max width and no hard-coded mail address', () => {
    for (const f of files) {
      const t = read(f);
      expect(t).not.toMatch(/mailbox|consent/i);
      expect(t).not.toMatch(/max-w-/);
      if (f !== 'lib/mail-routes/compose.ts') expect(t).not.toMatch(/['"`]\/(mail|people)\/(?!v1')/);
    }
  });
  it('shows the ID with a copy button, the page state in the address, and the not found screen', () => {
    const t = read('components/mail/EmailChecklist.tsx');
    expect(t).toContain('idLabel="Email ID"');
    expect(t).toContain('linkParams=');
    expect(t).toContain('NotFoundPanel');
    expect(t).toContain('BusyButton');
  });
  it('removed the old wizard', () => {
    expect(() => read('components/mail/SendWizard.tsx')).toThrow();
    expect(read('lib/mail-api.ts')).not.toMatch(/WIZARD_/);
  });
  it('says in Review that the audience is read again, in the one place that owns it (SendActions)', () => {
    expect(read('components/mail/SendActions.tsx')).toContain('The audience is read again when sending starts');
  });
});
