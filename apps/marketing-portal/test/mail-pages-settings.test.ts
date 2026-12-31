import { createElement } from 'react';
import { SendingCard } from '../components/mail/StatusBar';
import { AdminTools, LAYOUTS_HREF, ROLES_LINE, SENDING_KEYS, Senders, parseSettingsTab, replyToError } from '../components/mail/MailSettings';
import { LIVE_CHECK, SETTINGS } from '../lib/mail-routes';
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
    ['settings', '../app/mail/settings/page', 'Loading the senders'],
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

describe('settings tabs, roles and links', () => {
  it('reads the tab from the address, defaults to Senders, flags an unknown one', () => {
    expect(parseSettingsTab(null)).toBe('senders');
    expect(parseSettingsTab('club')).toBe('club');
    expect(parseSettingsTab('nope')).toBe('bad');
  });
  it('puts rate and daily limit on Sending and the time zone on Club', () => {
    expect(SENDING_KEYS).toEqual(['send_rate_per_sec', 'daily_cap']);
    expect(SENDING_KEYS).not.toContain('timezone');
  });
  it('shows the roles line to everyone and the admin links only to an admin', () => {
    const user = html(createElement(AdminTools, { admin: false }));
    expect(user).toContain(ROLES_LINE);
    expect(user).not.toContain(LIVE_CHECK);
    const admin = html(createElement(AdminTools, { admin: true }));
    expect(admin).toContain(`href="${LIVE_CHECK}"`);
    expect(admin).toContain(`href="${LAYOUTS_HREF}"`);
  });
  it('shows each sender with a copyable ID and no mailbox link', () => {
    const out = html(createElement(Senders, { rows: [{ id: 'sender-1', kind: 'marketing', active: true, display_name: 'News', from_address: 'news@x.org', reply_to: 'reply@x.org' } as never] }));
    expect(out).toContain('sender-1');
    expect(out).toContain('Replies go to reply@x.org');
    expect(out).not.toContain('mailto:');
    expect(out).not.toContain('<a ');
  });
  it('shows the reply-to field only to an admin, with Save and Clear', () => {
    const row = { id: 'sender-1', kind: 'marketing', active: true, display_name: 'News', from_address: 'news@x.org', reply_to: 'reply@x.org' } as never;
    const api = mailApi({ request: (async () => ({})) as never });
    const user = html(createElement(Senders, { rows: [row], admin: false, api }));
    expect(user).not.toContain('Reply-to address');
    const admin = html(createElement(Senders, { rows: [row], admin: true, api }));
    expect(admin).toContain('Reply-to address');
    expect(admin).toContain('value="reply@x.org"');
    expect(admin).toContain('Save');
    expect(admin).toContain('Clear');
  });
  it('checks the reply-to address like the mail service', () => {
    expect(replyToError('')).toBeNull();
    expect(replyToError(' reply@flatheadrapids.com ')).toBeNull();
    for (const bad of ['nope', 'a@b', 'a@b.org, c@d.org', 'Name <a@b.org>', 'a b@c.org']) expect(replyToError(bad)).not.toBeNull();
  });
  it('sends the reply-to as a PATCH, null to clear', async () => {
    const calls: unknown[][] = [];
    const api = mailApi({ request: (async (...a: unknown[]) => { calls.push(a); return {}; }) as never });
    await api.saveSenderReplyTo('s 1', null);
    expect(JSON.stringify(calls[0])).toContain('PATCH');
    expect(JSON.stringify(calls[0])).toContain('/senders/s%201');
    expect(JSON.stringify(calls[0])).toContain('"reply_to":null');
  });
  it('keeps the settings and live check routes as constants', () => {
    expect(SETTINGS).toBe('/mail/settings/');
    expect(LIVE_CHECK).toBe('/mail/live-check/');
  });
});
