import { createElement } from 'react';
import { SuppressionRows } from '../components/people/OptedOutPage';
import { canLift, mailApi, reasonText } from '../lib/mail-api';
import { html, sup } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['opted-out', '../app/people/opted-out/page', 'Loading addresses'],
    ['opted-out/view', '../app/people/opted-out/view/page', 'Loading this address'],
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

describe('People tab', () => {
  it('is the tab marked on both Opted out pages, and the tab points at the new page', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PEOPLE_TABS, OPTED_OUT, activeTab } = require('../lib/mail-routes');
    expect(PEOPLE_TABS.find((t: { key: string }) => t.key === 'opted-out').href).toBe(OPTED_OUT);
    for (const p of ['/people/opted-out/', '/people/opted-out/view/']) expect(activeTab(PEOPLE_TABS, p)?.key).toBe('opted-out');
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
    expect(out).toContain('/people/opted-out/view/?id=');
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
