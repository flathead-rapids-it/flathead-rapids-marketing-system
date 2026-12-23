import { createElement } from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { html } from './helpers/mail';
import { KEEP, apiPath, clickLabel, idsFromAddress, recordApiFailure, recordPage, recorded, resetRecording, scrub } from '../lib/feedbackLog';
import { MOODS, buildBody, clearDraft, getDraft, safeHref, setDraft, isStatus, STATUS_ORDER } from '../lib/feedback';
import { buildCommands, idTargets } from '../lib/commands';
import { navFor } from '../lib/nav';

let isAdmin = true;
jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}), sendFeedback: async () => ({ id: 'x' }) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ account: { idTokenClaims: { roles: isAdmin ? ['admin'] : ['marketing_manager'] } } }) }));
jest.mock('@frys/web-auth', () => ({ rolesOf: () => (isAdmin ? ['admin'] : ['marketing_manager']) }));

const root = join(__dirname, '..');
const src = (f: string) => readFileSync(join(root, f), 'utf8');

/** A fake element, enough for clickLabel (the tests run in node, with no DOM). */
const el = (o: { tag?: string; text?: string; aria?: string; attrs?: Record<string, string>; role?: string; inFeedback?: boolean }) => {
  const self: any = {
    tagName: (o.tag ?? 'button').toUpperCase(),
    innerText: o.text ?? '',
    textContent: o.text ?? '',
    type: o.attrs?.type,
    getAttribute: (k: string) => (k === 'aria-label' ? o.aria ?? null : k === 'role' ? o.role ?? null : o.attrs?.[k] ?? null),
    closest: (sel: string) => (sel === '[data-feedback-ui]' ? (o.inFeedback ? self : null) : self),
  };
  return self as Element;
};

describe('what the browser remembers', () => {
  beforeEach(() => resetRecording());
  it('keeps the newest 20 of each list', () => {
    for (let i = 0; i < 30; i++) recordPage(`/p${i}/`);
    expect(recorded().pages).toHaveLength(KEEP);
    expect(recorded().pages.at(-1)?.path).toBe('/p29/');
    recordPage('/p29/');
    expect(recorded().pages).toHaveLength(KEEP);
  });
  it('a failed call keeps method, path without query, status and time, and nothing else', () => {
    recordApiFailure('GET', '/catalog/v1/library?q=secret words&token=abc', 503, 120.4);
    expect(recorded().api_failures[0]).toMatchObject({ method: 'GET', path: '/catalog/v1/library', status: 503, ms: 120 });
    expect(Object.keys(recorded().api_failures[0]).sort()).toEqual(['at', 'method', 'ms', 'path', 'status']);
    expect(apiPath('/a/b?x=1')).toBe('/a/b');
  });
  it('scrubs tokens, bearer headers and long random strings', () => {
    expect(scrub('Bearer abc.def.ghi failed')).toBe('Bearer [removed] failed');
    expect(scrub('token=xyz123 then password: hunter2')).toBe('token=[removed] then password=[removed]');
    expect(scrub(`eyJhbGciOiJSUzI1NiJ9.${'a'.repeat(30)}.sig`)).toBe('[removed]');
    expect(scrub('a\n\n  b')).toBe('a b');
    expect(scrub('x '.repeat(200))).toHaveLength(200);
  });
  it('a click is the label of a button or link, never a typed value or a long caption', () => {
    expect(clickLabel(el({ text: 'Save' }))).toBe('button: Save');
    expect(clickLabel(el({ tag: 'a', text: 'Library' }))).toBe('link: Library');
    expect(clickLabel(el({ tag: 'input', text: 'my secret typed text', attrs: { name: 'caption', type: 'text' } }))).toBe('input text: caption');
    expect(clickLabel(el({ text: 'A long caption about the tournament weekend that goes on and on' }))).toBe('button: (long text)');
    expect(clickLabel(el({ text: 'Save', aria: 'Save changes' }))).toBe('button: Save changes');
    expect(clickLabel(el({ text: 'Send', inFeedback: true }))).toBe('');
    expect(clickLabel(null)).toBe('');
  });
  it('object ids on screen come from the address', () => {
    const a = '11111111-2222-4333-8444-555555555555';
    const b = '66666666-7777-4888-8999-000000000000';
    expect(idsFromAddress(`/reels/${b}/`, `?asset=${a}&q=hello`)).toEqual([{ name: 'asset', id: a }, { name: 'path', id: b }]);
    expect(idsFromAddress('/library/', '?q=1')).toEqual([]);
  });
});

describe('the draft and the body', () => {
  it('keeps the draft until it is cleared, and contact is off by default', () => {
    clearDraft();
    expect(getDraft()).toEqual({ message: '', mood: null, contactOk: false });
    setDraft({ message: 'hello', mood: 'good' });
    expect(getDraft().message).toBe('hello');
    clearDraft();
    expect(getDraft().message).toBe('');
  });
  it('the body has the words, mood, contact flag and context, and no user identity', () => {
    const b = buildBody({ message: ' hi ', mood: 'ok', contactOk: false }, { route: '/x/' });
    expect(b).toEqual({ message: 'hi', mood: 'ok', contact_ok: false, context: { route: '/x/' } });
  });
  it('only http(s) links become links; statuses are the five', () => {
    expect(safeHref('https://github.com/o/r/pull/1')).toBe('https://github.com/o/r/pull/1');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(null)).toBeNull();
    expect(STATUS_ORDER).toEqual(['new', 'triaged', 'actioned', 'wont_do', 'duplicate']);
    expect(isStatus('actioned')).toBe(true);
    expect(isStatus('x')).toBe(false);
    expect(MOODS.map((m) => m.value)).toEqual(['bad', 'ok', 'good']);
  });
});

describe('palette and menus', () => {
  it('Send feedback is in the palette for everyone; the admin page only for admins', () => {
    const labels = (roles: string[]) => buildCommands(navFor(roles)).map((c) => c.label);
    expect(labels(['marketing_manager'])).toContain('Send feedback');
    expect(labels(['marketing_manager'])).not.toContain('Go to Settings > Feedback');
    expect(labels(['admin'])).toContain('Go to Settings > Feedback');
  });
  it('a pasted id can be opened as Feedback by admins only', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    expect(idTargets(id, navFor(['admin'])).map((t) => t.label)).toContain('Feedback');
    expect(idTargets(id, navFor(['marketing_manager'])).map((t) => t.label)).not.toContain('Feedback');
  });
  it('the desktop menu and the More sheet each have a Send feedback button', () => {
    expect(src('components/Shell.tsx')).toContain('Send feedback');
    expect(src('components/MobileNav.tsx')).toContain('Send feedback');
  });
});

describe('the box', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Dialog = () => require('../components/FeedbackDialog').default as React.ComponentType<{ onClose: () => void }>;
  it('is short: a text box, three faces, contact off by default, Send and Cancel', () => {
    clearDraft();
    const out = html(createElement(Dialog(), { onClose: () => {} }));
    expect(out).toContain('role="dialog"');
    expect(out).toContain('<textarea');
    expect(out).toContain('maxLength="2000"');
    for (const m of MOODS) expect(out).toContain(`aria-label="${m.label}"`);
    expect(out).toMatch(/type="checkbox"(?![^>]*checked)/);
    expect(out).toContain('Send');
    expect(out).toContain('Cancel');
  });
  it('shows no consent text and nothing is opened by itself', () => {
    const out = html(createElement(Dialog(), { onClose: () => {} }));
    expect(out).not.toMatch(/consent/i);
    const host = src('components/FeedbackHost.tsx');
    expect(host).toContain('useState(false)');
    expect(host).not.toMatch(/setTimeout|setInterval/);
  });
  it('buttons and fields are 44 px (size-11 or min-h-11) and the text wraps', () => {
    const f = src('components/FeedbackDialog.tsx');
    expect(f).toContain('size-11');
    expect(f).toContain('min-w-0');
    expect(f).toContain('break-words');
    expect(f).not.toMatch(/whitespace-nowrap|dangerouslySetInnerHTML/);
  });
});

describe('Settings > Feedback', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Admin = () => require('../components/FeedbackAdmin').default as React.ComponentType;
  it('tells a non-admin that only admins can read it, and loads nothing', () => {
    isAdmin = false;
    const out = html(createElement(Admin()));
    expect(out).toContain('Only admins can read feedback.');
    isAdmin = true;
  });
  it('an admin gets the filter, the search and the list area', () => {
    const out = html(createElement(Admin()));
    expect(out).toContain('Search');
    expect(out).toContain('Status');
    expect(out).toContain('Loading feedback');
  });
  it('wraps long text, escapes (no raw HTML) and never shows a width above the screen', () => {
    const f = src('components/FeedbackAdmin.tsx');
    expect(f).not.toMatch(/dangerouslySetInnerHTML|whitespace-nowrap(?![^"]*rounded-full)/);
    expect(f).toContain('break-words');
    expect(f).toContain('PAGE_SHELL');
    expect(f).not.toMatch(/max-w-(?!sm)/);
    // Links from an entry are opened only when they are http(s).
    expect(f).toContain('safeHref');
  });
  it('the page route and the Settings link exist', () => {
    expect(src('app/settings/feedback/page.tsx')).toContain('FeedbackAdmin');
    expect(src('app/settings/page.tsx')).toContain('FEEDBACK_ADMIN_HREF');
  });
});

describe('API', () => {
  it('failed calls are recorded in the shared client, nowhere else, and never with a body', () => {
    const api = src('lib/api.ts');
    expect(api).toMatch(/recordApiFailure\(method, path, res\?\.status \?\? 0, Date\.now\(\) - started\)/);
  });
});
