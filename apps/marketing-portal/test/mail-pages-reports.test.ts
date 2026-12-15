import { createElement } from 'react';
import { LinksTab, Numbers, RecipientCards, SummaryTab } from '../components/mail/ReportView';
import { SentRows, TotalsStrip } from '../components/mail/ReportsList';
import { BlockedRows, ReturnedRows } from '../components/mail/ProblemsList';
import { pct, type ReportRow } from '../lib/mail-api';
import * as rep from '../lib/mail-api-reports';
import { reportHref, reportsHref } from '../lib/mail-routes';
import { html, ID, REPORT, SEND, sup } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

const ROW: ReportRow = { id: ID, name: 'Spring camp', type: 'marketing', status: 'sent', pause_reason: null, scheduled_at: null, started_at: '2026-12-10T16:00:00Z', finished_at: null, recipient_count: 5, mailed: 400, delivered: 396, bounced: 2, complained: 1, delivered_rate: 0.99, bounce_rate: 0.005, complaint_rate: 0.0025 };
const TOTALS = { from: '2026-11-16', to: '2026-12-15', sends: 4, mailed: 1215, delivered: 1204, bounced: 11, complained: 0, clicked: 142, opened: 610, opted_out: 3, rates: { delivered: 0.991, bounced: 0.009, complained: 0 }, tracking_on: true };

describe('route files', () => {
  const pages: [string, string, string][] = [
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

describe('address builders', () => {
  it('leave out defaults, so today\'s addresses keep working', () => {
    expect(reportsHref()).toBe('/mail/reports/');
    expect(reportsHref({ tab: 'sent', range: '30d' })).toBe('/mail/reports/');
    expect(reportsHref({ tab: 'problems', range: '90d', kind: 'marketing', q: 'camp', page: 2 })).toBe('/mail/reports/?tab=problems&range=90d&kind=marketing&q=camp&page=2');
    expect(reportHref('x')).toBe('/mail/reports/view/?id=x');
    expect(reportHref('x', { tab: 'people', status: 'bounced' })).toBe('/mail/reports/view/?id=x&tab=people&status=bounced');
  });
  it('read a wrong value as the default', () => {
    expect(rep.parseReportTab('nope')).toBe('sent');
    expect(rep.parseViewTab('links')).toBe('links');
    expect(rep.parseViewTab('x')).toBe('summary');
    expect(rep.parseRange('2y')).toBe('30d');
    expect(rep.parseRange('1y')).toBe('1y');
    expect(rep.parsePeopleStatus('bounced')).toBe('bounced');
    expect(rep.parsePeopleStatus('x')).toBeNull();
    expect(rep.parseKindParam('guaranteed')).toBe('guaranteed');
    expect(rep.parseKindParam('x')).toBeNull();
  });
});

describe('helpers', () => {
  it('calls a send young for one hour after it started, and while it has not started', () => {
    const now = Date.parse('2026-12-10T16:59:00Z');
    expect(rep.isYoung('2026-12-10T16:00:00Z', now)).toBe(true);
    expect(rep.isYoung('2026-12-10T16:00:00Z', now + 2 * 60 * 1000)).toBe(false);
    expect(rep.isYoung(null, now)).toBe(true);
  });
  it('filters the loaded page by kind and name, and pages until a short page', () => {
    const other = { ...ROW, id: 'b', name: 'Rules note', type: 'guaranteed' as const };
    expect(rep.filterSent([ROW, other], { kind: 'guaranteed', q: null }).map((r) => r.id)).toEqual(['b']);
    expect(rep.filterSent([ROW, other], { kind: null, q: ' CAMP ' }).map((r) => r.id)).toEqual([ID]);
    expect(rep.hasMore(50)).toBe(true);
    expect(rep.hasMore(49)).toBe(false);
  });
  it('keeps blocked addresses from the first day of the range, and drafts that have an error', () => {
    const old = { ...sup, id: 'old', created_at: '2026-10-01T00:00:00Z' };
    expect(rep.problemSuppressions([{ ...sup, created_at: '2026-12-01T10:00:00Z' }, old], '2026-11-16').map((s) => s.id)).toEqual([ID]);
    expect(rep.returnedDrafts([SEND, { ...SEND, id: 'e', error: 'The audience grew.' }, { ...SEND, id: 'f', status: 'scheduled', error: 'x' }]).map((s) => s.id)).toEqual(['e']);
  });
  it('reads the problems pages until the first one that has older rows', async () => {
    const page = (n: number, day: string) => Array.from({ length: n }, (_, i) => ({ ...sup, id: `${day}-${i}`, created_at: `${day}T00:00:00Z` }));
    const calls: string[] = [];
    const request = async (_m: string, url: string) => {
      calls.push(url);
      const offset = Number(/offset=(\d+)/.exec(url)?.[1] ?? 0);
      return { data: offset === 0 ? page(50, '2026-12-10') : [...page(10, '2026-12-05'), ...page(40, '2026-09-01')] };
    };
    const out = await rep.reportsApi({ request } as never).problems('2026-11-16');
    expect(calls).toHaveLength(2);
    expect(out.rows).toHaveLength(60);
    expect(out.capped).toBe(false);
  });
});

describe('report numbers', () => {
  it('puts delivered, bounced and complaints first, with the hard and soft split', () => {
    const out = html(createElement(Numbers, { r: REPORT, young: false }));
    const at = (t: string) => out.indexOf(t);
    expect(at('Delivered')).toBeGreaterThan(-1);
    expect(at('Delivered')).toBeLessThan(at('Bounced'));
    expect(at('Bounced')).toBeLessThan(at('Complaints'));
    expect(out).toContain('hard 7, soft 0');
    expect(out).toContain('97.8%');
    expect(out).not.toContain('Opened');
  });
  it('shows clicks and opens out of addresses mailed, and opens as an estimate, once tracking is on', () => {
    const on = { ...REPORT, engagement: { ...REPORT.engagement, tracking_on: true, clicked_rate: 0.25, clicks_estimated: { recipients: 2, events: 3, top_links: [] } } };
    const out = html(createElement(Numbers, { r: on, young: false }));
    expect(out).toContain('Clicked');
    expect(out).toContain('Opened (estimate)');
    expect(out).toContain('addresses mailed');
    expect(out).toContain('25.0%');
  });
  it('paints nothing red and says results are arriving while the send is under an hour old', () => {
    expect(html(createElement(Numbers, { r: REPORT, young: false }))).toContain('border-red-700');
    const out = html(createElement(Numbers, { r: REPORT, young: true }));
    expect(out).not.toContain('border-red-700');
    expect(out).toContain('still arriving');
  });
  it('lists skipped addresses by reason and everything else', () => {
    const out = html(createElement(SummaryTab, { r: REPORT }));
    expect(out).toContain('Skipped 7');
    expect(out).toContain('5 unsubscribed');
    expect(out).toContain('1 × Failed');
  });
  it('lists the top links and says so when tracking is off', () => {
    expect(html(createElement(LinksTab, { r: REPORT }))).toContain('Not tracked');
    const on = { ...REPORT, engagement: { ...REPORT.engagement, tracking_on: true, clicks_estimated: { recipients: 1, events: 2, top_links: [{ link: 'https://example.org/schedule', clicks: 2, recipients: 1 }] } } };
    const out = html(createElement(LinksTab, { r: on }));
    expect(out).toContain('https://example.org/schedule');
    expect(out).toContain('2 clicks, 1 address');
    expect(out).toContain('Opens are not reliable');
    expect(out).toContain('a mail security scanner can click a link before the person does');
    expect(out).not.toContain('that is rare');
  });
  it('shows rates as a dash (the same as the Overview) when nothing was mailed', () => {
    expect(pct(null)).toBe('–');
  });
});

describe('recipients', () => {
  it('shows each address with a status, a reason and an ID chip, or says nobody matches', () => {
    const out = html(createElement(RecipientCards, { zone: 'America/Denver', rows: [{ id: ID, address: 'a@b.org', status: 'skipped', skip_reason: 'unsubscribed', first_name: null, sent_at: null, error: null }] }));
    expect(out).toContain('a@b.org');
    expect(out).toContain('Skipped: Unsubscribed');
    expect(out).toContain('Copy Recipient ID');
    expect(html(createElement(RecipientCards, { zone: 'America/Denver', rows: [] }))).toContain('Nobody matches');
  });
});

describe('the Sent list', () => {
  it('shows an ID chip and links each row to its report', () => {
    const out = html(createElement(SentRows, { rows: [ROW], zone: 'America/Denver', now: Date.parse('2026-12-11T00:00:00Z') }));
    expect(out).toContain(`href="${reportHref(ID)}"`);
    expect(out).toContain('Copy Email ID');
    expect(out).toContain('1 complaint</span>');
    expect(out).not.toContain('still arriving');
  });
  it('gives a send under an hour old no complaint flag', () => {
    const out = html(createElement(SentRows, { rows: [ROW], zone: 'America/Denver', now: Date.parse('2026-12-10T16:20:00Z') }));
    expect(out).toContain('still arriving');
    expect(out).not.toContain('bg-red-100');
  });
  it('words the period numbers as the review asked', () => {
    const out = html(createElement(TotalsStrip, { t: TOTALS }));
    expect(out).toContain('Opted out in this period');
    expect(out).toContain('addresses mailed');
    expect(out).toContain('from 2026-11-16 to 2026-12-15');
    expect(out).toContain('4 sends started');
    expect(out).not.toMatch(/emails sent/i);
    const off = html(createElement(TotalsStrip, { t: { ...TOTALS, tracking_on: false } }));
    expect(off).not.toContain('Clicked');
    expect(off).toContain('not tracked');
  });
});

describe('Problems', () => {
  it('shows a blocked address with its reason, a person link and an ID chip', () => {
    const out = html(createElement(BlockedRows, { zone: 'America/Denver', rows: [{ ...sup, source: 'bounce', send_id: ID }] }));
    expect(out).toContain('a@b.org');
    expect(out).toContain('Bounced');
    expect(out).toContain('/people/view/?id=p1');
    expect(out).toContain(reportHref(ID));
    expect(out).toContain('Copy Opted-out ID');
  });
  it('shows a returned draft with the service text, and says when none came back', () => {
    const out = html(createElement(ReturnedRows, { zone: 'America/Denver', rows: [{ ...SEND, error: 'The audience grew.' }] }));
    expect(out).toContain('Returned to draft');
    expect(out).toContain('The audience grew.');
    expect(html(createElement(ReturnedRows, { zone: 'America/Denver', rows: [] }))).toContain('No email was returned');
  });
});
