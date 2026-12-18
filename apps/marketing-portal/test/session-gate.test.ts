import { gateView } from '../lib/sessionGate';

const base = { enabled: true, ready: true, hasAccount: true, checked: null, redirectBlocked: false } as const;

describe('gateView', () => {
  it('shows nothing while MSAL starts', () => {
    expect(gateView({ ...base, ready: false, hasAccount: false })).toBe('wait');
  });
  it('shows nothing while the cached session is checked', () => {
    expect(gateView({ ...base, checked: null })).toBe('wait');
  });
  it('lets the page in only after a good check', () => {
    expect(gateView({ ...base, checked: { ok: true, token: 't' } })).toBe('pass');
  });
  it('redirects once when there is no account', () => {
    expect(gateView({ ...base, hasAccount: false })).toBe('redirect');
  });
  it('redirects when Microsoft says sign in again', () => {
    expect(gateView({ ...base, checked: { ok: false, reason: 'interaction' } })).toBe('redirect');
  });
  it('shows the button instead of looping once a redirect was made', () => {
    expect(gateView({ ...base, hasAccount: false, redirectBlocked: true })).toBe('button');
    expect(gateView({ ...base, checked: { ok: false, reason: 'interaction' }, redirectBlocked: true })).toBe('button');
  });
  it('shows the button, not a redirect, on network trouble or the kill switch', () => {
    expect(gateView({ ...base, checked: { ok: false, reason: 'network' } })).toBe('button');
    expect(gateView({ ...base, checked: { ok: false, reason: 'halted' } })).toBe('button');
  });
  it('passes through when the build has no sign-in settings', () => {
    expect(gateView({ ...base, enabled: false, ready: true, hasAccount: false })).toBe('pass');
  });
});
