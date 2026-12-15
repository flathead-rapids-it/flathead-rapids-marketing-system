// The shared frame of the Email and People areas (PR 1): tab strips, the sending bar, route constants, stubs, and the owner rules.
const React = jest.requireActual<typeof import('react')>('react');
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { html } from './helpers/mail';

let mockPath: string | null = '/mail/';
jest.mock('next/navigation', () => ({ usePathname: () => mockPath }));
jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

import { PeoplePage } from '../components/people/parts';
import { BusyButton, Confirm } from '../components/mail/parts';
import { StatusView, statusLine, stopText, useSendStatus, STATUS_POLL_MS } from '../components/mail/StatusBar';
import * as routes from '../lib/mail-routes';
import { sendHref, reportHref } from '../lib/mail-api';

const root = join(__dirname, '..');
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []; });
const read = (f: string) => readFileSync(f, 'utf8');

// A tiny hook runner (the repo has no DOM or test renderer): one slot per hook call, effects run after each render, cleanups on unmount.
function hooks() {
  const slots: unknown[] = []; const deps: unknown[] = []; const cleanups: Array<(() => void) | void> = []; const pending: Array<() => void> = [];
  let i = 0;
  const useState = (init: unknown) => { const n = i++; if (!(n in slots)) slots[n] = typeof init === 'function' ? (init as () => unknown)() : init; return [slots[n], (v: unknown) => { slots[n] = typeof v === 'function' ? (v as (x: unknown) => unknown)(slots[n]) : v; }]; };
  const useRef = (init: unknown) => { const n = i++; if (!(n in slots)) slots[n] = { current: init }; return slots[n]; };
  const useEffect = (fn: () => (() => void) | void, d?: unknown[]) => {
    const n = i++;
    if (n in deps && JSON.stringify(deps[n]) === JSON.stringify(d)) return;
    deps[n] = d;
    pending.push(() => { if (typeof cleanups[n] === 'function') (cleanups[n] as () => void)(); cleanups[n] = fn(); });
  };
  const spies = [
    jest.spyOn(React, 'useState').mockImplementation(useState as never), jest.spyOn(React, 'useRef').mockImplementation(useRef as never),
    jest.spyOn(React, 'useEffect').mockImplementation(useEffect as never), jest.spyOn(React, 'useCallback').mockImplementation(((f: unknown) => f) as never),
    jest.spyOn(React, 'useId').mockImplementation(() => 'id1'),
  ];
  return {
    slots,
    render<T>(fn: () => T): T { i = 0; const out = fn(); const run = pending.splice(0); run.forEach((f) => f()); return out; },
    unmount() { cleanups.forEach((c) => typeof c === 'function' && c()); },
    restore() { spies.forEach((x) => x.mockRestore()); },
  };
}

const page = (path: string | null) => { mockPath = path; return html(createElement(PeoplePage, { title: 'T', linkParams: {}, children: null })); };

describe('the frame', () => {
  it('shows the Email tabs and the sending bar on every /mail/ page, with the right tab marked', () => {
    const out = page('/mail/sends/view/');
    expect(out).toContain('aria-label="Email sections"');
    for (const t of ['Overview', 'Emails', 'Templates', 'Reports', 'Settings']) expect(out).toContain(`>${t}</a>`);
    expect(out).toMatch(/aria-current="page"[^>]*>Emails<\/a>/);
    expect(out).toContain('Checking the sending state');
    expect(out).toContain('sticky top-0 z-30');
  });
  it('marks Overview only on /mail/ itself, and no tab on a page that has no tab yet', () => {
    expect(page('/mail/')).toMatch(/aria-current="page"[^>]*>Overview<\/a>/);
    expect(page('/mail/suppressions/')).not.toContain('aria-current');
  });
  it('shows the People tabs, with no sending bar, on /people/ pages', () => {
    const out = page('/people/teams/view/');
    expect(out).toContain('aria-label="People sections"');
    for (const t of ['People', 'Teams', 'Seasons', 'Groups', 'Import', 'Opted out']) expect(out).toContain(`>${t}</a>`);
    expect(out).toMatch(/aria-current="page"[^>]*>Teams<\/a>/);
    expect(out).not.toContain('Checking the sending state');
    expect(page('/people/view/')).toMatch(/aria-current="page"[^>]*>People<\/a>/);
  });
  it('shows neither on any other path', () => {
    for (const p of ['/library/', '/mailing/', null]) expect(page(p)).not.toContain('sections"');
  });
  it('keeps the title row, the ID chip place and Copy link under the frame', () => {
    const out = page('/mail/reports/');
    expect(out.indexOf('Email sections')).toBeLessThan(out.indexOf('<h1'));
    expect(out).toContain('Copy link');
  });
});

describe('the sending bar', () => {
  const ok = (paused: boolean, mode = 'live') => ({ mode, mode_note: null, kill_switch: { paused, reason: null, set_by: null, updated_at: null } });
  const bar = (control: ReturnType<typeof ok> | null, sending: number | null, admin = false) => html(createElement(StatusView, { control, sending, admin, busy: false, error: null, onStop: () => {}, onResume: () => {} }));
  it('says the mode and how many emails are going out', () => {
    expect(statusLine('live', 2)).toBe('Sending: LIVE. 2 emails sending now');
    expect(statusLine('live', 1)).toContain('1 email sending now');
    expect(statusLine('off', 0)).toBe('Sending: OFF. No emails sending now');
    expect(statusLine('live', null)).toBe('Sending: LIVE');
    expect(bar(ok(false), 2)).toContain('Stop all sending');
  });
  it('asks once, with the number', () => {
    expect(stopText(3)).toBe('Stop all sending now? 3 emails are sending. Nothing more goes out until an admin resumes.');
    expect(stopText(1)).toContain('1 email is sending');
    expect(stopText(0)).toContain('No emails are sending');
  });
  it('after a stop, shows Resume to an admin and "Ask an admin" to anyone else, in the same place', () => {
    expect(bar(ok(true), 0, true)).toContain('Resume sending');
    expect(bar(ok(true), 0, false)).toContain('Ask an admin to resume');
    expect(bar(ok(true), 0, false)).not.toContain('Resume sending');
    expect(bar(ok(true), 0, true)).toContain('Sending is stopped');
  });
  it('shows a plain wait line until the service answers', () => {
    expect(bar(null, null)).toContain('Checking the sending state');
  });
  it('polls every 10 seconds while visible, and keeps the last good answer when a check fails', async () => {
    jest.useFakeTimers();
    const h = hooks();
    const doc = { visibilityState: 'visible', addEventListener: jest.fn(), removeEventListener: jest.fn() };
    (global as unknown as { document: unknown }).document = doc;
    let fail = false;
    const good = { mode: 'live', mode_note: null, kill_switch: { paused: false, reason: null, set_by: null, updated_at: null } };
    const api = { sendControl: jest.fn(async () => { if (fail) throw new Error('down'); return { data: good }; }), sends: jest.fn(async () => ({ data: [] })) } as never;
    try {
      const use = () => h.render(() => useSendStatus(api));
      use(); await jest.advanceTimersByTimeAsync(0);
      expect(use().control).toEqual(good);
      const calls = (api as { sendControl: jest.Mock }).sendControl.mock.calls.length;
      await jest.advanceTimersByTimeAsync(STATUS_POLL_MS);
      expect((api as { sendControl: jest.Mock }).sendControl.mock.calls.length).toBe(calls + 1);
      doc.visibilityState = 'hidden';
      await jest.advanceTimersByTimeAsync(STATUS_POLL_MS * 2);
      expect((api as { sendControl: jest.Mock }).sendControl.mock.calls.length).toBe(calls + 1);
      doc.visibilityState = 'visible'; fail = true;
      await jest.advanceTimersByTimeAsync(STATUS_POLL_MS);
      const r = use();
      expect(r.control).toEqual(good);
      expect(r.stale).toBe(true);
      h.unmount();
      expect(doc.removeEventListener).toHaveBeenCalled();
    } finally { h.restore(); jest.useRealTimers(); delete (global as unknown as { document?: unknown }).document; }
  });
  it('keeps Stop all sending on screen when the state is unknown or the check failed', () => {
    const view = (stale: boolean) => html(createElement(StatusView, { control: null, sending: null, admin: false, busy: false, error: null, stale, onStop: () => {}, onResume: () => {} }));
    expect(view(true)).toContain('Could not check the sending state');
    for (const stale of [false, true]) expect(view(stale)).toContain('Stop all sending');
  });
});

describe('BusyButton and Confirm', () => {
  it('is disabled and aria-busy at once while busy, and plain otherwise', () => {
    const on = html(createElement(BusyButton, { busy: true, busyLabel: 'Working…' }, 'Send'));
    expect(on).toContain('disabled=""');
    expect(on).toContain('aria-busy="true"');
    const off = html(createElement(BusyButton, { busy: false }, 'Send'));
    expect(off).not.toContain('aria-busy');
    expect(off).not.toContain('disabled=""');
  });
  it('shows no spinner on the first paint, a spinner after 300 ms (label kept, hidden), and "Still working..." after 3 s', () => {
    jest.useFakeTimers();
    const h = hooks();
    const draw = (props: Record<string, unknown>) => renderToStaticMarkup(h.render(() => BusyButton({ busy: true, ...props, children: 'Send' }) as React.ReactElement));
    try {
      expect(draw({})).not.toContain('animate-spin');
      jest.advanceTimersByTime(300); draw({});
      const spin = draw({});
      expect(spin).toContain('animate-spin');
      expect(spin).toContain('invisible'); // no busyLabel: the label stays (hidden) so the width holds, and the spinner does not sit on it
      expect(spin).not.toContain('Still working');
      jest.advanceTimersByTime(2700); draw({});
      expect(draw({})).toContain('Still working…');
    } finally { h.restore(); jest.useRealTimers(); }
  });
  it('puts wrapperClassName on the wrapper and className on the button, and fills the button for w-full', () => {
    const out = html(createElement(BusyButton, { wrapperClassName: 'w-full ml-auto', className: 'px-9' }, 'Send'));
    expect(out).toMatch(/^<span class="[^"]*\bw-full\b[^"]*\bml-auto\b[^"]*">/);
    expect(out).toMatch(/<button[^>]*class="[^"]*\bw-full\b[^"]*\bpx-9\b/);
    expect(out).not.toMatch(/<button[^>]*ml-auto/);
    expect(html(createElement(BusyButton, null, 'Send'))).not.toContain('w-full');
  });
  it('once it asks, shows Back on the left and the action on the right, and the sheet is capped to 80% of the screen', () => {
    const h = hooks();
    const draw = (sheet: boolean) => renderToStaticMarkup(h.render(() => Confirm({ text: 'Sure?', yes: 'Yes, do it', onYes: () => {}, sheet, children: () => 'OPEN' }) as React.ReactElement));
    try {
      expect(draw(false)).toBe('OPEN');
      h.slots[0] = true;
      const out = draw(false);
      expect(out.indexOf('>Back<')).toBeGreaterThan(-1);
      expect(out.indexOf('>Back<')).toBeLessThan(out.indexOf('Yes, do it'));
      expect(out).not.toContain('max-h-[80dvh]');
      const sheet = draw(true);
      expect(sheet).toContain('max-h-[80dvh]');
      expect(sheet).toContain('fixed');
      expect(sheet.indexOf('OPEN')).toBeLessThan(sheet.indexOf('Sure?')); // the trigger stays in the bar
    } finally { h.restore(); }
  });
  it('does not raise when onYes throws: the question stays open', async () => {
    const h = hooks();
    try {
      h.render(() => Confirm({ text: 't', yes: 'y', onYes: async () => { throw new Error('no'); }, children: () => null }));
      h.slots[0] = true;
      const el = h.render(() => Confirm({ text: 't', yes: 'y', onYes: async () => { throw new Error('no'); }, children: () => null }));
      const find = (n: unknown): { main: React.ReactElement<{ onClick: () => Promise<void> }> } | null => {
        const e = n as { props?: { main?: unknown; children?: unknown } } | null;
        if (!e || typeof e !== 'object' || !e.props) return null;
        if (e.props.main) return e.props as never;
        for (const c of ([] as unknown[]).concat(e.props.children ?? [])) { const f = find(c); if (f) return f; }
        return null;
      };
      const row = { props: find(el)! };
      await expect(row.props.main.props.onClick()).resolves.toBeUndefined();
      expect(h.slots[0]).toBe(true);
    } finally { h.restore(); }
  });
});

describe('route constants', () => {
  const consts = Object.entries(routes).filter(([, v]) => typeof v === 'string' && v.startsWith('/')) as [string, string][];
  it('has every constant the design lists', () => {
    for (const k of ['OVERVIEW', 'EMAILS_LIST', 'EMAIL_CALENDAR', 'EMAIL_VIEW', 'EMAIL_NEW', 'TEMPLATES', 'TEMPLATE_DESIGN', 'TEMPLATE_LAYOUT', 'TEMPLATE_LAYOUTS', 'REPORTS', 'REPORT_VIEW', 'SETTINGS', 'LIVE_CHECK', 'OPTED_OUT', 'OPTED_OUT_VIEW']) expect(consts.map(([n]) => n)).toContain(k);
    expect(routes.EMAIL_EDIT).toBeNull();
  });
  it.each(consts)('%s (%s) is a page that exists, so no tab can lead to a 404', (_n, path) => {
    expect(existsSync(join(root, 'app', path, 'page.tsx'))).toBe(true);
  });
  it('keeps today\'s links: the href helpers give the same address as before', () => {
    expect(sendHref('a b')).toBe('/mail/sends/view/?id=a%20b');
    expect(reportHref('x')).toBe('/mail/reports/view/?id=x');
    expect(routes.layoutHref('x')).toBe('/mail/templates/edit/?id=x');
    expect(routes.messageHref('m', 'l')).toBe('/mail/messages/edit/?id=m&layout=l');
    expect(routes.messageHref('m')).toBe('/mail/messages/edit/?id=m');
    expect(routes.suppressionHref('s')).toBe('/mail/suppressions/view/?id=s');
  });
  it('points every tab at a constant', () => {
    expect(routes.MAIL_TABS.map((t) => t.href)).toEqual([routes.OVERVIEW, routes.EMAILS_LIST, routes.TEMPLATES, routes.REPORTS, routes.SETTINGS]);
    expect(routes.PEOPLE_TABS.map((t) => t.href)).toEqual([routes.PEOPLE, routes.TEAMS, routes.SEASONS, routes.GROUPS, routes.IMPORT, routes.OPTED_OUT]);
  });
  // Ratchet: these files still hold a hard-coded /mail/ or /people/ link. Their owner PR replaces them with the constants and deletes the line here.
  // A file not in this list may not add one.
  const LEGACY = [
    'components/mail/LiveCheck.tsx', 'components/mail/MailSettings.tsx', 'components/mail/MessageEdit.tsx', 'components/mail/ReportView.tsx', 'components/mail/SendView.tsx',
    'components/mail/SendWizard.tsx', 'components/mail/SendsPage.tsx', 'components/mail/SuppressionView.tsx', 'components/mail/SuppressionsPage.tsx', 'components/mail/TemplateEdit.tsx',
    'components/mail/TemplatesPage.tsx', 'components/people/GroupsPage.tsx', 'components/people/ImportPage.tsx', 'components/people/MailHub.tsx', 'components/people/PeopleList.tsx',
    'components/people/PersonView.tsx', 'components/people/SeasonsPage.tsx', 'components/people/TeamView.tsx', 'components/people/TeamsPage.tsx',
  ];
  it('lets no new file hard-code a /mail/ or /people/ link (the old ones are listed above and shrink)', () => {
    const hard = [...files(join(root, 'components')), ...files(join(root, 'app'))]
      .filter((f) => f.endsWith('.tsx') && /['"`]\/(mail|people)\//.test(read(f)))
      .map((f) => f.slice(root.length + 1));
    expect(hard.filter((f) => !LEGACY.includes(f))).toEqual([]);
    expect(LEGACY.filter((f) => !hard.includes(f))).toEqual([]);
  });
});

describe('stubs for old addresses', () => {
  const spec: routes.StubSpec = {
    to: '/mail/emails/', keep: ['page', 'id'], rename: { content: 'template' },
    values: { status: { to: 'tab', map: { draft: 'drafts', scheduled: 'scheduled', sent: 'sent' } } },
  };
  it('maps known values and keeps id, page and size as they are', () => {
    expect(routes.stubTarget('?status=draft&page=2', spec)).toEqual({ ok: true, href: '/mail/emails/?page=2&tab=drafts' });
    expect(routes.stubTarget('?content=abc', spec)).toEqual({ ok: true, href: '/mail/emails/?template=abc' });
    expect(routes.stubTarget('', spec)).toEqual({ ok: true, href: '/mail/emails/' });
    expect(routes.stubTarget('?id=a%20b', spec)).toEqual({ ok: true, href: '/mail/emails/?id=a+b' });
  });
  it('does not redirect on a value it does not know, and drops params it does not list', () => {
    expect(routes.stubTarget('?status=weird', spec)).toEqual({ ok: false });
    expect(routes.stubTarget('?step=audience&type=marketing', spec)).toEqual({ ok: true, href: '/mail/emails/' });
  });
  it('is shown inside Shell, so a signed-out person signs in before any redirect', () => {
    const shell = read(join(root, 'components/Shell.tsx'));
    const at = shell.lastIndexOf('{children}');
    for (const guard of ['if (!account) {', "if (!hasAnyRole(account, ['marketing_manager'])) {"]) {
      expect(shell.indexOf(guard)).toBeGreaterThan(-1);
      expect(shell.indexOf(guard)).toBeLessThan(at);
    }
    expect(read(join(root, 'components/mail/RouteStub.tsx'))).toContain('window.location.replace');
  });
});

describe('every page is one Shell around one PeoplePage', () => {
  const pages = [...files(join(root, 'app/mail')), ...files(join(root, 'app/people'))].filter((f) => f.endsWith('page.tsx'));
  it('has page files to check', () => expect(pages.length).toBeGreaterThan(10));
  it.each(pages.map((f) => [f.slice(root.length + 1), f]))('%s renders exactly one Shell', (_n, f) => {
    expect((read(f).match(/<Shell>/g) ?? []).length).toBe(1);
  });
  it('sends every Email and People component that draws a page through PeoplePage', () => {
    const NOT_PAGES = ['RouteStub.tsx', 'MailTabs.tsx', 'StatusBar.tsx', 'AreaTabs.tsx', 'PersonPicker.tsx'];
    for (const f of [...files(join(root, 'components/mail')), ...files(join(root, 'components/people'))]) {
      const name = f.slice(f.lastIndexOf('/') + 1);
      const t = read(f);
      if (NOT_PAGES.includes(name) || name === 'parts.tsx' || !/export default function/.test(t)) continue;
      expect(`${name}: ${t.includes('<PeoplePage')}`).toBe(`${name}: true`);
      expect(t).not.toContain('<main');
    }
  });
});

describe('owner rules, checked in the source', () => {
  const src = [...files(join(root, 'components/mail')), ...files(join(root, 'components/people')), ...files(join(root, 'app/mail')), ...files(join(root, 'app/people')), ...files(join(root, 'lib/mail-routes')), join(root, 'lib/mail-api.ts'), join(root, 'components/people/AreaTabs.tsx')];
  it('has no max width and no consent or age wording', () => {
    for (const f of src) {
      const t = read(f);
      expect(t).not.toMatch(/\bmax-w-/);
      expect(t).not.toMatch(/\bmx-auto\b/);
      expect(t).not.toMatch(/consent|under 1[38]\b|age restriction|COPPA|minors?\b/i);
    }
  });
  it('has no link to a mailbox anywhere in the Email area', () => {
    for (const f of src) expect(read(f)).not.toMatch(/mailto:|outlook\.office|mailbox/i);
  });
  it('never touches the send mode: no write call and no MAIL_SEND_MODE', () => {
    for (const f of src) {
      const t = read(f);
      expect(t).not.toMatch(/MAIL_SEND_MODE|MAIL_LIVE_OK/);
      expect(t).not.toMatch(/send-mode|set-mode|\/mode\b/i);
    }
  });
  it('gives every raw button a 44 px height (a min-h-11 class, or one of the shared button styles that has it)', () => {
    expect(read(join(root, 'components/ui.tsx'))).toMatch(/const base = [^\n]*min-h-11/);
    for (const f of src.filter((x) => x.endsWith('.tsx'))) {
      const t = read(f);
      for (const m of t.matchAll(/<button\b(?:=>|[^>])*>/g)) {
        expect(`${f}: ${m[0]}`).toMatch(/className=\{?`?[^]*(min-h-11|\$\{(secondary|primary|danger|next)\}|\$\{on \? secondary|\{(secondary|primary|danger|next)\}|VARIANT)/);
      }
    }
  });
  it('keeps the left nav sticky and the frame out of it', () => {
    const shell = read(join(root, 'components/Shell.tsx'));
    expect(shell).toContain('md:sticky md:top-0');
    expect(read(join(root, 'components/people/parts.tsx'))).not.toContain("'../Shell'");
  });
});
