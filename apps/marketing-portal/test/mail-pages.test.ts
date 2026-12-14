import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

import { LayoutRows, MessageRows } from '../components/mail/TemplatesPage';
import { SuppressionRows } from '../components/mail/SuppressionsPage';
import { SendingCard } from '../components/mail/MailSettings';
import { LintPanel, PreviewFrame } from '../components/mail/parts';
import {
  canLift, contentBody, lintSummary, mailApi, modeWarning, namesFor, needsApproval, orderSettings, reasonText, slotField, slotNames,
  type ContentVersion, type Suppression, type Template,
} from '../lib/mail-api';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const ID = '11111111-2222-3333-4444-555555555555';
const lint = { ok: false, errors: [{ code: 'SUBJECT_MISSING', message: 'Add a subject.' }], warnings: [{ code: 'SUBJECT_LONG', message: 'The subject is long.' }], html_bytes: 100 };
const tpl: Template = { id: ID, name: 'Service note', kind: 'guaranteed', starter_key: null, archived: false, current_version: 2, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', approved_by: null, approved_at: null, lint: null };
const sup: Suppression = { id: ID, channel: 'email', address_norm: 'a@b.org', address: 'a@b.org', contact_point_id: null, scope: 'marketing', source: 'link', reason_code: 'too_many', reason_text: null, send_id: null, set_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', people: [{ id: 'p1', first_name: 'Jane', last_name: 'Roe' }] };

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['templates', '../app/mail/templates/page', 'Loading layouts'],
    ['templates/edit', '../app/mail/templates/edit/page', 'Loading this layout'],
    ['messages/edit', '../app/mail/messages/edit/page', 'Loading this message'],
    ['suppressions', '../app/mail/suppressions/page', 'Loading addresses'],
    ['suppressions/view', '../app/mail/suppressions/view/page', 'Loading this address'],
    ['settings', '../app/mail/settings/page', 'Loading the sending state'],
  ];
  it.each(pages)('%s renders a heading, a Copy link button and a wait notice', (_n, path, text) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toMatch(/<h1[^>]*>/);
    expect(out).toContain('Copy link');
    expect(out).toContain(text);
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
    expect(out).toContain('/mail/templates/edit/?id=');
  });
  it('lists messages with an ID and a link', () => {
    const out = html(createElement(MessageRows, { rows: [{ id: ID, name: 'December news', archived: false, current_version: 0, created_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }] }));
    expect(out).toContain('December news');
    expect(out).toContain('Nothing saved yet');
    expect(out).toContain('Copy Message ID');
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

describe('suppressions', () => {
  it('shows the reason in plain words and who owns the address', () => {
    expect(reasonText('too_many', null)).toBe('Too many emails');
    expect(reasonText('other', 'moved away')).toBe('Other: moved away');
    expect(reasonText(null, null)).toBe('No reason given');
    const out = html(createElement(SuppressionRows, { rows: [sup] }));
    expect(out).toContain('a@b.org');
    expect(out).toContain('Unsubscribe page');
    expect(out).toContain('Jane Roe');
    expect(out).toContain('/mail/suppressions/view/?id=');
  });
  it('lets an admin lift only opt-outs, never a bounce or a spam report', () => {
    for (const source of ['link', 'one_click', 'staff'] as const) expect(canLift({ source })).toBe(true);
    for (const source of ['bounce', 'complaint'] as const) expect(canLift({ source })).toBe(false);
  });
  it('asks the API with the filters and the page', async () => {
    const calls: string[] = [];
    const api = mailApi({ request: (async (m: string, p: string) => { calls.push(`${m} ${p}`); return { data: [] }; }) as never });
    await api.suppressions({ q: ' a@b ', scope: 'all', source: null, page: 2 });
    expect(calls[0]).toBe('GET /mail/v1/suppressions?q=a%40b&scope=all&limit=50&offset=100');
  });
});

describe('settings and sending', () => {
  const control = (mode: string, paused = false) => ({ mode, mode_note: null, kill_switch: { paused, reason: paused ? 'checking' : null, set_by: null, updated_at: null } });
  const card = (c: ReturnType<typeof control>, admin = false) => html(createElement(SendingCard, { c, admin, api: mailApi({ request: (async () => ({})) as never }), onChanged: () => {} }));
  it('says plainly that sending is off, with no warning', () => {
    expect(modeWarning('off')).toBeNull();
    const out = card(control('off'));
    expect(out).toContain('Sending is off');
    expect(out).not.toContain('role="alert"');
  });
  it('warns when the mode is anything but off', () => {
    expect(modeWarning('live')).toContain('LIVE');
    expect(card(control('allowlist'))).toContain('role="alert"');
    expect(card(control('live'))).toContain('mails real people');
  });
  it('has no control that changes the mode', () => {
    const out = card(control('off'));
    expect(out).not.toMatch(/<select|<input|type="radio"/);
    expect(out).toContain('not in this portal');
  });
  it('lets anyone stop sending but only an admin allow it again', () => {
    expect(card(control('off'))).toContain('Stop all sending');
    const on = card(control('off', true), false);
    expect(on).toContain('Only an admin can switch it off');
    expect(on).not.toContain('Allow sending again');
    expect(card(control('off', true), true)).toContain('Allow sending again');
  });
  it('shows the four settings in a fixed order and read only except postal address and time zone', () => {
    const rows = ['daily_cap', 'timezone', 'other', 'postal_address', 'send_rate_per_sec'].map((key) => ({ key, value: '1', default: '1', is_default: true, updated_by: null, updated_at: null }));
    expect(orderSettings(rows).map((r) => r.key)).toEqual(['postal_address', 'timezone', 'send_rate_per_sec', 'daily_cap']);
  });
});

describe('owner rules, checked in the source', () => {
  const root = join(__dirname, '..');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []; });
  const src = [...files(join(root, 'components/mail')), join(root, 'lib/mail-api.ts')];
  it('has no max width and no consent or age wording', () => {
    for (const f of src) {
      const t = readFileSync(f, 'utf8');
      expect(t).not.toMatch(/\bmax-w-/);
      expect(t).not.toMatch(/\bmx-auto\b/);
      expect(t).not.toMatch(/consent|under 1[38]\b|age restriction|COPPA|minors?\b/i);
    }
  });
  it('never touches the send mode: no write call and no MAIL_SEND_MODE', () => {
    for (const f of src) {
      const t = readFileSync(f, 'utf8');
      expect(t).not.toMatch(/MAIL_SEND_MODE|MAIL_LIVE_OK/);
      expect(t).not.toMatch(/send-mode|set-mode|\/mode\b/i);
    }
  });
  it('gives every raw button a 44 px height', () => {
    for (const f of src.filter((x) => x.endsWith('.tsx'))) {
      const t = readFileSync(f, 'utf8');
      for (const m of t.matchAll(/<button\b(?:=>|[^>])*>/g)) expect(`${f}: ${m[0]}`).toMatch(/min-h-11|secondary|primary|\$\{secondary\}|className=\{`min-h-11|\$\{on \? secondary/);
    }
  });
});
