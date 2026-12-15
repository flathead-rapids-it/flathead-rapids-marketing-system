import { createElement } from 'react';
import { SendRows } from '../components/mail/SendsPage';
import { EmailRow, parseTab, returnedText, rowTime, copyHref } from '../components/mail/EmailsList';
import { SENDS_STUB, stubTarget, emailsHref, EMAILS_LIST, EMAIL_VIEW } from '../lib/mail-routes';
import { html, ID, REPORT, SEND } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['emails', '../app/mail/emails/page', 'Loading emails'],
    ['sends (old address)', '../app/mail/sends/page', 'This page moved'],
  ];
  it.each(pages)('%s renders', (_n, path, text) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toContain(text);
  });
  it('the Emails page has a heading, Copy link, a New email button and the tabs', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const out = html(createElement(require('../app/mail/emails/page').default as () => React.ReactElement));
    expect(out).toMatch(/<h1[^>]*>Emails<\/h1>/);
    expect(out).toContain('Copy link');
    expect(out).toContain('New email');
    for (const t of ['All', 'Drafts', 'Scheduled', 'Sent', 'Calendar']) expect(out).toContain(`>${t}</button>`);
  });
});

describe('emails list', () => {
  const row = (over: object = {}, extra: object = {}) => html(createElement(EmailRow, { send: { ...SEND, ...over }, audience: 'U12 parents', zone: 'America/Denver', ...extra }));
  it('shows an ID with a copy button, a status, the audience and a link to the email', () => {
    const out = row();
    expect(out).toContain('Draft');
    expect(out).toContain('Copy Email ID');
    expect(out).toContain('To: U12 parents');
    expect(out).toContain(`${EMAIL_VIEW}?id=${ID}`);
    expect(out).toContain('>Resume<');
    expect(out).toContain('>Duplicate<');
  });
  it('keeps the three actions in the same order: open, Duplicate, More (Cancel)', () => {
    const out = row({}, { onCancel: () => {} });
    expect(out.indexOf('>Resume<')).toBeLessThan(out.indexOf('>Duplicate<'));
    expect(out.indexOf('>Duplicate<')).toBeLessThan(out.indexOf('>More<'));
    expect(row({ status: 'sent' }, { onCancel: () => {} })).not.toContain('>More<');
    expect(row({ status: 'sent' })).toContain('>View<');
  });
  it('shows why a scheduled email went back to draft', () => {
    expect(returnedText({ status: 'draft', error: 'The audience grew' })).toBe('Returned to draft: The audience grew');
    expect(returnedText({ status: 'draft', error: null })).toBeNull();
    expect(returnedText({ status: 'sent', error: 'x' })).toBeNull();
    expect(row({ error: 'The audience grew' })).toContain('Returned to draft: The audience grew');
  });
  it('shows delivered and bounced when the email has mailed', () => {
    const out = row({ status: 'sent' }, { stat: { id: ID, mailed: 405, delivered: 396, bounced: 7, delivered_rate: 0.9778, bounce_rate: 0.0173 } });
    expect(out).toContain('Delivered 396 (97.8%)');
    expect(out).toContain('Bounced 7 (1.7%)');
    expect(row()).not.toContain('Delivered');
    expect(REPORT.headline.mailed).toBe(405);
  });
  it('names the club zone on every time', () => {
    expect(rowTime({ ...SEND, status: 'scheduled', scheduled_at: '2026-12-20T16:00:00Z' }, 'America/Denver')).toBe('Starts Dec 20, 9:00 AM MST');
    expect(rowTime(SEND, 'America/Denver')).toMatch(/^Made Dec 14, 12:00 AM MST$/);
  });
  it('parses the tab and keeps the old shared rows', () => {
    expect(parseTab('drafts')).toBe('drafts');
    expect(parseTab('nope')).toBe('all');
    expect(html(createElement(SendRows, { rows: [SEND] }))).toContain('Saturday games');
  });
  it('opens a copy at the detail page until the checklist exists', () => {
    expect(copyHref('a b')).toBe(`${EMAIL_VIEW}?id=a%20b`);
  });
  it('builds the page address from the page state and leaves the defaults out', () => {
    expect(emailsHref()).toBe(EMAILS_LIST);
    expect(emailsHref({ tab: 'all', view: 'list' })).toBe(EMAILS_LIST);
    expect(emailsHref({ tab: 'drafts' })).toBe(`${EMAILS_LIST}?tab=drafts`);
    expect(emailsHref({ view: 'calendar', month: '2026-12', day: '2026-12-20' })).toBe(`${EMAILS_LIST}?view=calendar&month=2026-12&day=2026-12-20`);
  });
});

describe('old /mail/sends/ stub', () => {
  it('maps the known status values and the page', () => {
    expect(stubTarget('?status=draft', SENDS_STUB)).toEqual({ ok: true, href: '/mail/emails/?tab=drafts' });
    expect(stubTarget('?status=scheduled&page=2', SENDS_STUB)).toEqual({ ok: true, href: '/mail/emails/?page=2&tab=scheduled' });
    expect(stubTarget('?status=sent', SENDS_STUB)).toEqual({ ok: true, href: '/mail/emails/?tab=sent' });
    expect(stubTarget('', SENDS_STUB)).toEqual({ ok: true, href: '/mail/emails/' });
  });
  it('stays on an unknown status', () => {
    expect(stubTarget('?status=failed', SENDS_STUB)).toEqual({ ok: false });
  });
});
