import { createElement } from 'react';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { LayoutRows, MessageRows } from '../components/mail/TemplatesPage';
import { LintPanel, PreviewFrame } from '../components/mail/parts';
import { KindPicker } from '../components/mail/KindPicker';
import { contentBody, lintSummary, namesFor, needsApproval, slotField, slotNames, type Content, type ContentVersion } from '../lib/mail-api';
import { LIBRARY_PAGE, isDirty, limiter, matchName, oldView, pageOf, parseStart, startValue, templateUseHref } from '../lib/mail-api-templates';
import * as routes from '../lib/mail-routes';
import { html, ID, lint, tpl } from './helpers/mail';

jest.mock('next/navigation', () => ({ usePathname: () => '/mail/templates/', useRouter: () => ({ push: () => {} }) }));
jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

const root = join(__dirname, '..');
const msgRow = (id: string, name: string, extra: Partial<Content> = {}): Content => ({ id, name, archived: false, current_version: 1, created_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...extra });

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['templates', '../app/mail/templates/page', 'Loading templates'],
    ['templates/design', '../app/mail/templates/design/page', 'Loading this template'],
    ['templates/layout', '../app/mail/templates/layout/page', 'Loading this layout'],
    ['templates/layouts', '../app/mail/templates/layouts/page', 'Loading layouts'],
  ];
  it.each(pages)('%s renders a heading, a Copy link button and a wait notice', (_n, path, text) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toMatch(/<h1[^>]*>/);
    expect(out).toContain('Copy link');
    expect(out).toContain(text);
  });
  it('flipped the constants and every one is an existing page', () => {
    expect([routes.TEMPLATES, routes.TEMPLATE_DESIGN, routes.TEMPLATE_LAYOUT, routes.TEMPLATE_LAYOUTS]).toEqual(['/mail/templates/', '/mail/templates/design/', '/mail/templates/layout/', '/mail/templates/layouts/']);
    for (const r of [routes.TEMPLATES, routes.TEMPLATE_DESIGN, routes.TEMPLATE_LAYOUT, routes.TEMPLATE_LAYOUTS]) expect(existsSync(join(root, 'app', r, 'page.tsx'))).toBe(true);
  });
});

describe('advanced layout editor', () => {
  it('links "MJML code" to the official docs and try-it-live in a new tab', () => {
    const src = readFileSync(join(root, 'components/mail/TemplateEdit.tsx'), 'utf8');
    for (const [url, text] of [['https://documentation.mjml.io/', 'MJML code'], ['https://mjml.io/try-it-live', 'Try MJML live']]) {
      const a = src.match(new RegExp(`<a [^>]*href="${url.replace(/[./]/g, '\\$&')}"[^>]*>${text}<span className="sr-only">[^<]*opens in a new tab`));
      expect(a).not.toBeNull();
      expect(a![0]).toContain('target="_blank" rel="noopener noreferrer"');
    }
  });
});

describe('old addresses are stubs', () => {
  it('keeps message and layout IDs and drops the rest', () => {
    expect(routes.stubTarget('?id=m1&layout=l1&size=desktop&x=1', { to: routes.TEMPLATE_DESIGN, keep: ['id', 'layout', 'size'] })).toEqual({ ok: true, href: '/mail/templates/design/?id=m1&layout=l1&size=desktop' });
    expect(routes.stubTarget('?id=l1&size=phone', { to: routes.TEMPLATE_LAYOUT, keep: ['id', 'size'] })).toEqual({ ok: true, href: '/mail/templates/layout/?id=l1&size=phone' });
  });
  it('keeps the old pages as thin stub pages inside Shell', () => {
    for (const [file, to] of [['app/mail/messages/edit/page.tsx', 'TEMPLATE_DESIGN'], ['app/mail/templates/edit/page.tsx', 'TEMPLATE_LAYOUT']]) {
      const t = readFileSync(join(root, file), 'utf8');
      expect(t).toContain('<RouteStub');
      expect(t).toContain(to);
      expect((t.match(/<Shell>/g) ?? []).length).toBe(1);
    }
  });
  it('reads the old ?view= values of the library', () => {
    expect(oldView(null)).toBeNull();
    expect(oldView('layouts')).toBe('layouts');
    expect(oldView('messages')).toBe('messages');
    expect(oldView('weird')).toBe('unknown');
    expect(routes.stubTarget('?view=layouts&archived=1&q=x', { to: routes.TEMPLATE_LAYOUTS, keep: ['archived'] })).toEqual({ ok: true, href: '/mail/templates/layouts/?archived=1' });
  });
});

describe('library helpers', () => {
  it('searches by name, every word, case blind', () => {
    const rows = [msgRow('1', 'December news'), msgRow('2', 'Camp invite'), msgRow('3', 'Spring camp news')];
    expect(matchName(rows, 'NEWS').map((r) => r.id)).toEqual(['1', '3']);
    expect(matchName(rows, 'camp news').map((r) => r.id)).toEqual(['3']);
    expect(matchName(rows, '  ')).toBe(rows);
    expect(matchName(rows, null)).toBe(rows);
  });
  it('pages the list and pulls a bad page back into range', () => {
    const rows = Array.from({ length: LIBRARY_PAGE * 2 + 1 }, (_, i) => i);
    expect(pageOf(rows, 1)).toMatchObject({ page: 1, pages: 3 });
    expect(pageOf(rows, 3).rows).toEqual([LIBRARY_PAGE * 2]);
    expect(pageOf(rows, 99).page).toBe(3);
    expect(pageOf(rows, -4).page).toBe(1);
    expect(pageOf([], 1)).toEqual({ rows: [], page: 1, pages: 1 });
  });
  it('round trips the start-from choice and rejects junk', () => {
    expect(parseStart(startValue({ kind: 'starter', key: 'newsletter' }))).toEqual({ kind: 'starter', key: 'newsletter' });
    expect(parseStart(startValue({ kind: 'layout', id: ID }))).toEqual({ kind: 'layout', id: ID });
    expect(parseStart('nope')).toBeNull();
    expect(parseStart('other:x')).toBeNull();
    expect(parseStart('starter:')).toBeNull();
  });
  it('sends Use this template to the Start page, with the template param', () => {
    expect(routes.EMAIL_NEW).toBe('/mail/emails/new/');
    expect(templateUseHref('a b')).toBe('/mail/emails/new/?template=a%20b');
  });
  it('runs at most four thumbnail jobs at once, in order', async () => {
    const run = limiter(4);
    let live = 0; let peak = 0; const order: number[] = [];
    const jobs = Array.from({ length: 10 }, (_, i) => run(async () => { live += 1; peak = Math.max(peak, live); order.push(i); await new Promise((r) => setTimeout(r, 1)); live -= 1; return i; }));
    expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(peak).toBe(4);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it('knows when the form differs from the saved version', () => {
    const saved = { subject: 'S', preheader: 'P', body: { slots: { a: 'x' } } } as unknown as ContentVersion;
    expect(isDirty({ subject: 'S', preheader: 'P', slots: { a: 'x' } }, saved, ['a'])).toBe(false);
    expect(isDirty({ subject: 'S', preheader: 'P', slots: {} }, saved, ['a'])).toBe(true);
    expect(isDirty({ subject: 'S2', preheader: 'P', slots: { a: 'x' } }, saved, ['a'])).toBe(true);
    expect(isDirty({ subject: '', preheader: '', slots: {} }, null, ['a'])).toBe(false);
    expect(isDirty({ subject: 'x', preheader: '', slots: {} }, null, ['a'])).toBe(true);
  });
});

describe('template kind', () => {
  it('shows News and updates or Service on each card, and "No kind yet" before a save', () => {
    const out = html(createElement(MessageRows, { rows: [msgRow('a1', 'One', { kind: 'marketing' }), msgRow('b2', 'Two', { kind: 'guaranteed' }), msgRow('c3', 'Three', { current_version: 0 })] }));
    expect(out).toContain('News and updates');
    expect(out).toContain('Service');
    expect(out).toContain('No kind yet');
  });
  it('the picker has two required plain choices and marks the chosen one', () => {
    const out = html(createElement(KindPicker, { value: 'guaranteed', onChange: () => {} }));
    expect(out).toContain('News and updates');
    expect((out.match(/type="radio"/g) ?? []).length).toBe(2);
    expect((out.match(/required/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(out).toMatch(/checked[^>]*>/);
    expect(html(createElement(KindPicker, { value: null, onChange: () => {} }))).not.toMatch(/checked=""/);
  });
});

describe('library cards', () => {
  const api = { request: () => new Promise(() => {}) } as never;
  it('shows Use this template, Edit and the ID for a saved template, with an ID chip and the editor link', () => {
    const out = html(createElement(MessageRows, { rows: [msgRow(ID, 'December news')], api }));
    expect(out).toContain('December news');
    expect(out).toContain('Use this template');
    expect(out).toContain('Copy Template ID');
    expect(out).toContain(`/mail/templates/design/?id=${ID}`);
    expect(out).toContain('Duplicate');
    expect(out).toContain('Archive');
  });
  it('says what to do when a template cannot be used yet', () => {
    const none = html(createElement(MessageRows, { rows: [msgRow(ID, 'Empty one', { current_version: 0 })], api }));
    expect(none).toContain('Nothing saved yet');
    expect(none).toContain('Save it once to use it.');
    expect(none).not.toContain('Use this template');
    const old = html(createElement(MessageRows, { rows: [msgRow(ID, 'Old one', { archived: true })], api }));
    expect(old).toContain('Restore it to use it.');
    expect(old).toContain('Restore');
  });
  it('has the same two actions in the same order on every card', () => {
    const out = html(createElement(MessageRows, { rows: [msgRow('a1', 'One'), msgRow('b2', 'Two')], api }));
    const cards = out.split('<li ').slice(1);
    expect(cards.length).toBe(2);
    for (const c of cards) expect(c.indexOf('Use this template')).toBeLessThan(c.indexOf('>Edit<'));
  });
});

describe('templates and messages', () => {
  it('finds the slots of a layout and turns them into fields', () => {
    const mjml = '<mj-text>{{slot:headline}}</mj-text>{{slot_p:body}}{{slot:headline}}{{slot:subject}}{{slot:button_url}}';
    expect(slotNames(mjml)).toEqual(['headline', 'body', 'button_url']);
    expect(slotField('body')).toMatchObject({ multiline: true, type: 'text', label: 'Body' });
    expect(slotField('button_url')).toMatchObject({ multiline: false, type: 'url', label: 'Button url' });
  });
  it('sends every slot, empty ones too, and uses saved slot names when no layout is open', () => {
    expect(contentBody({ subject: 'S', preheader: 'P', slots: { a: 'x' }, names: ['a', 'b'] })).toEqual({ subject: 'S', preheader: 'P', slots: { a: 'x', b: '' } });
    const saved = { body: { slots: { headline: 'h', body: 'b' } } } as unknown as ContentVersion;
    expect(namesFor(null, saved)).toEqual(['headline', 'body']);
    expect(namesFor('{{slot:one}}', saved)).toEqual(['one']);
  });
  it('says a service layout waits for an admin until it is approved', () => {
    expect(needsApproval(tpl)).toBe(true);
    expect(needsApproval({ ...tpl, approved_by: 'x' })).toBe(false);
    expect(needsApproval({ ...tpl, kind: 'marketing' })).toBe(false);
    const out = html(createElement(LayoutRows, { rows: [tpl] }));
    expect(out).toContain('Waiting for an admin');
    expect(out).toContain('Copy Layout ID');
    expect(out).toContain('/mail/templates/layout/?id=');
  });
  it('shows lint problems as "Fix" and tips as "Tip", and says a message with problems cannot be sent', () => {
    expect(lintSummary(lint)).toBe('1 problem to fix');
    expect(lintSummary({ ...lint, ok: true, errors: [] })).toBe('Ready, with 1 tip');
    const out = html(createElement(LintPanel, { lint }));
    expect(out).toContain('Fix: </span>Add a subject.');
    expect(out).toContain('Tip: </span>The subject is long.');
    expect(out).toContain('cannot be sent');
  });
  it('draws the preview in a frame that runs no scripts', () => {
    const out = html(createElement(PreviewFrame, { html: '<p>Hi</p>', size: 'phone' }));
    expect(out).toContain('sandbox=""');
    expect(out).toContain('max-width:390px');
  });
});

describe('owner rules, checked in the source', () => {
  const read = (f: string) => readFileSync(join(root, f), 'utf8');
  const mine = ['components/mail/TemplatesPage.tsx', 'components/mail/MessageEdit.tsx', 'components/mail/TemplateEdit.tsx', 'lib/mail-api-templates.ts'];
  it('uses the mail BusyButton, not the old one, and never calls a send', () => {
    for (const f of mine) {
      const t = read(f);
      expect(t).not.toMatch(/BusyButton[^;]*from '\.\.\/ui'/);
      expect(t).not.toMatch(/startSend|scheduleSend|sendTest|\/test-send|mailto:/);
    }
  });
  it('puts every slow click behind a busy button: save, duplicate, archive, make', () => {
    expect(read('components/mail/MessageEdit.tsx')).toMatch(/<BusyButton[^>]*form="message-form"[^>]*busy=\{busy\}/);
    const lib = read('components/mail/TemplatesPage.tsx');
    for (const label of ['Duplicate', 'Make template', 'Add layout']) expect(lib).toMatch(new RegExp(`<BusyButton[^>]*>${label}|${label === 'Duplicate' ? 'Duplicate' : label}</BusyButton>`));
  });
  it('keeps the editor Save in the footer, on the right', () => {
    const t = read('components/mail/MessageEdit.tsx');
    expect(t.indexOf('Use in a new email')).toBeLessThan(t.indexOf('form="message-form"'));
  });
});

describe('noLayoutHelp', () => {
  const { noLayoutHelp } = require('../lib/mail-api-templates');
  it('says where to add a Service layout when none exists', () => {
    const h = noLayoutHelp('guaranteed', []);
    expect(h.text).toContain('no Service layout yet');
    expect(h.href).toBe(routes.TEMPLATE_LAYOUTS);
  });
  it('points at the layout waiting for approval', () => {
    const h = noLayoutHelp('guaranteed', [{ id: 'abc', name: 'Office', kind: 'guaranteed', archived: false, approved_by: null }]);
    expect(h.text).toContain('waiting for an admin');
    expect(h.href).toBe(routes.layoutHref('abc'));
  });
});
