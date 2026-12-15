import { createElement } from 'react';
import { Blockers, CountsCard } from '../components/mail/SendView';
import { BLOCKER_TEXT, blockerText, canScheduleNow, canStartNow, looksLikeClubTime, nextScheduled, sendButtonText, startConfirmText, type Review } from '../lib/mail-api';
import { html, SEND } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['sends/view', '../app/mail/sends/view/page', 'Loading this send'],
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
});
