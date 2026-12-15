// Owner: PR 3 (Overview).
import { createElement } from 'react';
import { RecentRows, TileGrid, UpcomingList } from '../components/mail/MailHome';
import { RANGE_KEYS, comingUp, fallbackTotals, isFresh, parseRange, rate, returnedDrafts, tiles } from '../lib/mail-overview';
import { rangeDates } from '../lib/mail-api-totals';
import { html, SEND } from './helpers/mail';
import type { ReportRow } from '../lib/mail-api';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

const ROW: ReportRow = {
  id: 'r1', name: 'Spring camp', type: 'marketing', status: 'sent', pause_reason: null, scheduled_at: null, started_at: '2026-12-10T16:00:00Z', finished_at: null, recipient_count: 412,
  mailed: 400, delivered: 396, bounced: 4, complained: 0, delivered_rate: 0.99, bounce_rate: 0.01, complaint_rate: 0,
};
const T = { delivered: 1204, bounced: 11, complained: 0, clicked: 142, opened: 610, opted_out: 3, rates: { delivered: 0.991, bounced: 0.009, complained: 0 }, tracking_on: true };

describe('overview page', () => {
  it('renders with a heading, Copy link, New email and a wait message', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const out = html(createElement(require('../app/mail/page').default as () => React.ReactElement));
    expect(out).toMatch(/<h1[^>]*>Overview<\/h1>/);
    expect(out).toContain('Copy link');
    expect(out).toContain('New email');
    expect(out).toContain('Counting results');
    for (const k of RANGE_KEYS) expect(out).toContain(`>${k}</button>`);
  });
  it('has no link to a mailbox and no consent wording', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const out = html(createElement(require('../app/mail/page').default as () => React.ReactElement));
    expect(out).not.toMatch(/outlook|mailto:|inbox|replies/i);
    expect(out).not.toMatch(/consent/i);
  });
});

describe('overview numbers', () => {
  it('shows the six tiles in the design order with the period wording', () => {
    expect(tiles(T).map((t) => t.label)).toEqual(['Delivered', 'Bounced', 'Complaints', 'Clicked', 'Opened (estimate)', 'Opted out in this period']);
    expect(tiles(T)[0]).toMatchObject({ value: '1,204', note: '99.1%' });
  });
  it('hides Clicked and Opened when tracking is off, and shows three tiles in the fallback', () => {
    expect(tiles({ ...T, tracking_on: false }).map((t) => t.key)).toEqual(['delivered', 'bounced', 'complained', 'opted_out']);
    expect(tiles(T, true).map((t) => t.key)).toEqual(['delivered', 'bounced', 'complained']);
  });
  it('writes a dash, not 0%, when nothing was mailed', () => {
    expect(rate(null)).toBe('–');
    expect(tiles({ ...T, rates: { delivered: null, bounced: null, complained: null } })[0].note).toBe('–');
  });
  it('sums the report rows for the fallback, on people mailed', () => {
    const f = fallbackTotals([ROW, { ...ROW, id: 'r2', mailed: 100, delivered: 100, bounced: 0 }]);
    expect(f).toMatchObject({ mailed: 500, delivered: 496, bounced: 4, complained: 0 });
    expect(f.rates.delivered).toBeCloseTo(0.992);
    expect(fallbackTotals([]).rates.delivered).toBeNull();
  });
  it('reads ?range with a 30 day default and never a range the page does not offer', () => {
    expect(parseRange(null)).toBe('30d');
    expect(parseRange('7d')).toBe('7d');
    expect(parseRange('90d')).toBe('90d');
    expect(parseRange('1y')).toBe('30d');
    expect(parseRange('x')).toBe('30d');
    expect(rangeDates('7d', new Date('2026-12-15T10:00:00Z'))).toEqual({ from: '2026-12-09', to: '2026-12-15' });
  });
  it('tiles say people reached, never "emails sent"', () => {
    const grid = html(createElement(TileGrid, { items: tiles(T) }));
    expect(grid).toContain('Opted out in this period');
    expect(grid).not.toMatch(/emails sent/i);
  });
});

describe('overview lists', () => {
  it('picks the next 3 scheduled emails, soonest first', () => {
    const mk = (id: string, at: string, status = 'scheduled') => ({ ...SEND, id, name: id, status, scheduled_at: at }) as typeof SEND;
    const rows = [mk('c', '2026-12-23T16:00:00Z'), mk('a', '2026-12-20T16:00:00Z'), mk('x', '2026-12-19T16:00:00Z', 'draft'), mk('b', '2026-12-21T16:00:00Z'), mk('d', '2026-12-30T16:00:00Z')];
    expect(comingUp(rows).map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });
  it('shows an upcoming time in the club zone with the zone named', () => {
    const out = html(createElement(UpcomingList, { rows: [{ ...SEND, id: 'a', name: 'Spring camp', scheduled_at: '2026-12-20T16:00:00Z' }], zone: 'America/Denver' }));
    expect(out).toContain('9:00 AM MST');
    expect(out).toContain('Spring camp');
  });
  it('finds drafts that came back with an error', () => {
    expect(returnedDrafts([{ status: 'draft', error: 'audience grew' }, { status: 'draft', error: null }, { status: 'sent', error: 'x' }])).toHaveLength(1);
  });
  it('treats an email under an hour old as still arriving, and shows no delivered numbers for it', () => {
    const now = Date.parse('2026-12-10T16:30:00Z');
    expect(isFresh(ROW, now)).toBe(true);
    expect(isFresh(ROW, now + 31 * 60_000)).toBe(false);
    expect(html(createElement(RecentRows, { rows: [ROW], zone: 'America/Denver', now }))).toContain('still arriving');
    const old = html(createElement(RecentRows, { rows: [ROW], zone: 'America/Denver', now: now + 86_400_000 }));
    expect(old).toContain('Delivered 396');
    expect(old).toContain('Copy Email ID');
    expect(old).not.toMatch(/bg-red|text-red/);
  });
});
