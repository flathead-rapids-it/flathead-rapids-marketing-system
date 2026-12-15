import { createElement } from 'react';
import { ReportBody, ReportRows } from '../components/mail/ReportView';
import { pct } from '../lib/mail-api';
import { html, ID, REPORT } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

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
