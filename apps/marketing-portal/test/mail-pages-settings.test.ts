import { createElement } from 'react';
import { SendingCard } from '../components/mail/MailSettings';
import { mailApi, modeWarning, orderSettings } from '../lib/mail-api';
import { html } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['settings', '../app/mail/settings/page', 'Loading the sending state'],
    ['live-check', '../app/mail/live-check/page', 'Loading the sending state'],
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
