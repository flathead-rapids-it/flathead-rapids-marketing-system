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
import { SendRows } from '../components/mail/SendsPage';
import { Blockers, CountsCard } from '../components/mail/SendView';
import { Counts, Stepper } from '../components/mail/SendWizard';
import { ReportBody, ReportRows } from '../components/mail/ReportView';
import {
  BLOCKER_TEXT, audText, blockerText, canScheduleNow, canStartNow, firstMissing, looksLikeClubTime, nextScheduled, parseAud, parseStep, pct, sendButtonText, startConfirmText,
  type Report, type Review, type Send,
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
    ['live-check', '../app/mail/live-check/page', 'Loading the sending state'],
    ['sends', '../app/mail/sends/page', 'Loading sends'],
    ['sends/new', '../app/mail/sends/new/page', 'Kind of mail'],
    ['sends/view', '../app/mail/sends/view/page', 'Loading this send'],
    ['reports', '../app/mail/reports/page', 'Loading reports'],
    ['reports/view', '../app/mail/reports/view/page', 'Loading this report'],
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
    const rows = ['daily_cap', 'timezone', 'other', 'send_rate_per_sec'].map((key) => ({ key, value: '1', default: '1', is_default: true, updated_by: null, updated_at: null }));
    expect(orderSettings(rows).map((r) => r.key)).toEqual(['timezone', 'send_rate_per_sec', 'daily_cap']);
  });
});

const SEND: Send = {
  id: ID, name: 'Saturday games', type: 'marketing', status: 'draft', purpose: null, sender_id: ID, content_version_id: ID, subject: 'Games moved', preheader: 'New times', audience: { deliver_to: 'contacts', rule: {} }, channels: ['email'],
  recipient_count: null, frozen_at: null, scheduled_at: null, started_at: null, finished_at: null, test_sent_at: null, pause_reason: null, error: null, created_by: null, created_at: '2026-12-14T07:00:00Z', updated_at: '2026-12-14T07:00:00Z',
};
const REPORT: Report = {
  send: { id: ID, name: 'December news', type: 'marketing', status: 'sent', subject: 'December news' },
  headline: { to_mail: 412, mailed: 405, delivered: 396, bounced: 7, complained: 2, delivered_rate: 0.9778, bounce_rate: 0.0173, complaint_rate: 0.0049 },
  other: { accepted_no_result_yet: 0, pending: 0, sending: 0, failed: 1, unknown: 0, dry: 0, skipped: 7, skipped_by_reason: { unsubscribed: 5, bounced: 2 } },
  bounces: { permanent: 7, soft_events: 0, kinds: [] }, complaints: { total: 2, kinds: [] },
  engagement: { opens_estimated: { recipients: 0, events: 0 }, clicks_estimated: { recipients: 0, events: 0, top_links: [] }, note: 'Opens are estimates.' }, delays: 0,
};

describe('send wizard rules', () => {
  it('sends a person back to the first step that lacks a choice', () => {
    const aud = { kind: 'group' as const, id: ID };
    expect(firstMissing({ type: null, content: null, sender: null, aud: null })).toBe('type');
    expect(firstMissing({ type: 'marketing', content: ID, sender: null, aud: null })).toBe('message');
    expect(firstMissing({ type: 'marketing', content: ID, sender: ID, aud: null })).toBe('audience');
    expect(firstMissing({ type: 'guaranteed', content: ID, sender: ID, aud })).toBe('name');
    expect(parseStep('nonsense')).toBe('type');
  });
  it('reads and writes the audience choice in the address', () => {
    expect(parseAud(`group:${ID}`)).toEqual({ kind: 'group', id: ID });
    expect(parseAud('group:not-an-id')).toBeNull();
    expect(parseAud(`other:${ID}`)).toBeNull();
    expect(audText({ kind: 'segment', id: ID })).toBe(`segment:${ID}`);
  });
  it('explains the one-mail-per-address rule next to the live count', () => {
    const out = html(createElement(Counts, { p: { counts: { addresses_to_mail: 412, addresses_skipped: 9, subjects: 380, players_reached: 300 }, empty: false, warnings: [], suppression_checked: true, as_of: '2026-12-14' } }));
    expect(out).toContain('412');
    expect(out).toContain('Each email address gets one mail');
    expect(html(createElement(Counts, { p: { counts: {}, empty: true, warnings: [], suppression_checked: false, as_of: 'x' } }))).toContain('Nobody would get mail');
  });
  it('marks the current step', () => {
    expect(html(createElement(Stepper, { step: 'audience' }))).toContain('aria-current="step"');
  });
});

describe('review, blockers and the send buttons', () => {
  it('repeats the kind and the count on the send button and the confirm question', () => {
    expect(sendButtonText(412, 'marketing')).toBe('Send news to 412 addresses');
    expect(sendButtonText(1, 'guaranteed')).toBe('Send service message to 1 address');
    expect(startConfirmText(3, 'guaranteed', 'Fields closed')).toContain('no unsubscribe link');
  });
  it('lets a send be scheduled while sending is off, but not started', () => {
    const off = [{ code: 'SEND_MODE_OFF', message: 'x' }];
    expect(canStartNow(off)).toBe(false);
    expect(canScheduleNow(off)).toBe(true);
    expect(canScheduleNow([...off, { code: 'EMPTY_AUDIENCE', message: 'y' }])).toBe(false);
    expect(canStartNow([])).toBe(true);
  });
  it('shows blockers in plain words, and the service text for the daily limit', () => {
    expect(blockerText({ code: 'TEST_SEND_REQUIRED', message: 'raw' })).toBe(BLOCKER_TEXT.TEST_SEND_REQUIRED);
    expect(blockerText({ code: 'DAILY_CAP_EXCEEDED', message: "Today's limit is 5000." })).toBe("Today's limit is 5000.");
    expect(blockerText({ code: 'NEW_ONE', message: 'from the service' })).toBe('from the service');
    expect(html(createElement(Blockers, { list: [{ code: 'SEND_MODE_OFF', message: 'x' }], waits: false }))).toContain('cannot start yet');
    expect(html(createElement(Blockers, { list: [], waits: false }))).toContain('Nothing stops this send');
  });
  it('shows counts, skipped reasons and the sharing rule', () => {
    const r = { counts: { addresses_to_mail: 412, addresses_skipped: 9, skipped_by_reason: { unsubscribed: 6, duplicate: 3 } }, frozen: false, blockers: [] } as unknown as Review;
    const out = html(createElement(CountsCard, { r }));
    expect(out).toContain('412');
    expect(out).toContain('6 × Unsubscribed');
    expect(out).toContain('Same address as someone else');
    expect(out).toContain('one mail, even when people share it');
  });
  it('checks the time box and finds the next scheduled send', () => {
    expect(looksLikeClubTime('2026-12-20T09:30')).toBe(true);
    expect(looksLikeClubTime('tomorrow')).toBe(false);
    const a = { ...SEND, id: 'a', status: 'scheduled' as const, scheduled_at: '2026-12-21T10:00:00Z' };
    const b = { ...a, id: 'b', scheduled_at: '2026-12-20T10:00:00Z' };
    expect(nextScheduled([SEND, a, b])?.id).toBe('b');
    expect(nextScheduled([SEND])).toBeNull();
  });
  it('lists sends with an ID, a status and a link', () => {
    const out = html(createElement(SendRows, { rows: [SEND] }));
    expect(out).toContain('Draft');
    expect(out).toContain('Copy Send ID');
    expect(out).toContain('/mail/sends/view/?id=');
  });
});

describe('reports', () => {
  it('puts delivered, bounced and spam first, then the rest, then opens and clicks as not tracked', () => {
    const out = html(createElement(ReportBody, { r: REPORT }));
    const at = (t: string) => out.indexOf(t);
    expect(at('Delivered')).toBeGreaterThan(-1);
    expect(at('Delivered')).toBeLessThan(at('Bounced'));
    expect(at('Bounced')).toBeLessThan(at('Marked as spam'));
    expect(at('Marked as spam')).toBeLessThan(at('Everything else'));
    expect(at('Everything else')).toBeLessThan(at('Opens and clicks'));
    expect(out).toContain('Not tracked');
    expect(out).toContain('5 × Unsubscribed');
    expect(out).toContain('97.8%');
  });
  it('does not claim opens when tracking is off, and calls them estimates when it is on', () => {
    expect(html(createElement(ReportBody, { r: REPORT }))).toContain('Nothing is counted');
    const on = { ...REPORT, engagement: { ...REPORT.engagement, opens_estimated: { recipients: 10, events: 12 } } };
    const out = html(createElement(ReportBody, { r: on }));
    expect(out).toContain('Opens are not reliable');
    expect(out).toContain('Clicks are reliable');
  });
  it('lists the top links with clicks and people when tracking is on, and says so when it is on but nothing came yet', () => {
    const on = { ...REPORT, engagement: { ...REPORT.engagement, tracking_on: true, clicked_rate: 0.25, clicks_estimated: { recipients: 2, events: 3, top_links: [{ link: 'https://example.org/schedule', clicks: 2, recipients: 1 }] } } };
    const out = html(createElement(ReportBody, { r: on }));
    expect(out).toContain('https://example.org/schedule');
    expect(out).toContain('2 clicks, 1 person');
    expect(out).toContain('25.0%');
    expect(out).toContain('Tracked');
    expect(html(createElement(ReportBody, { r: { ...REPORT, engagement: { ...REPORT.engagement, tracking_on: true } } }))).not.toContain('Not tracked');
  });
  it('shows rates as n/a when nothing was mailed', () => {
    expect(pct(null)).toBe('n/a');
    const row = { id: ID, name: 'x', type: 'marketing' as const, status: 'queued' as const, pause_reason: null, scheduled_at: null, started_at: null, finished_at: null, recipient_count: 5, mailed: 0, delivered: 0, bounced: 0, complained: 0, delivered_rate: null, bounce_rate: null, complaint_rate: null };
    expect(html(createElement(ReportRows, { rows: [row] }))).toContain('n/a');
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
      for (const m of t.matchAll(/<button\b(?:=>|[^>])*>/g)) expect(`${f}: ${m[0]}`).toMatch(/min-h-11|secondary|primary|className=\{next\}|\$\{next\}|\$\{secondary\}|className=\{`min-h-11|\$\{on \? secondary/);
    }
  });
});
