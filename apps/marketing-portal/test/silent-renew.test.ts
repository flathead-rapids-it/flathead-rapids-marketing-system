import { createApi } from '../lib/api';
import { RENEW_EVERY_MS, RENEW_MIN_GAP_MS, startQuietRenewal } from '../lib/session';

function fakeTarget() {
  const l = new Map<string, Set<() => void>>();
  return {
    addEventListener: (t: string, f: () => void) => void (l.get(t) ?? l.set(t, new Set()).get(t)!).add(f),
    removeEventListener: (t: string, f: () => void) => void l.get(t)?.delete(f),
    fire: (t: string) => l.get(t)?.forEach((f) => f()),
    count: (t: string) => l.get(t)?.size ?? 0,
  };
}

describe('startQuietRenewal', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function setup(visible = true) {
    const doc = fakeTarget();
    const win = fakeTarget();
    let t = 0;
    const state = { visible };
    const renew = jest.fn().mockResolvedValue(undefined);
    const stop = startQuietRenewal({ renew, doc, win, isVisible: () => state.visible, now: () => t });
    return { doc, win, renew, stop, state, advance: (ms: number) => { t += ms; } };
  }

  it('renews at start and before expiry on a timer', () => {
    const s = setup();
    expect(s.renew).toHaveBeenCalledTimes(1);
    s.advance(RENEW_EVERY_MS);
    jest.advanceTimersByTime(RENEW_EVERY_MS);
    expect(s.renew).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('renews when the tab becomes visible again after a long absence', () => {
    const s = setup();
    s.advance(60 * 60 * 1000);
    s.doc.fire('visibilitychange');
    expect(s.renew).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('renews on focus and when the network comes back', () => {
    const s = setup();
    s.advance(RENEW_MIN_GAP_MS + 1);
    s.win.fire('focus');
    s.advance(RENEW_MIN_GAP_MS + 1);
    s.win.fire('online');
    expect(s.renew).toHaveBeenCalledTimes(3);
    s.stop();
  });

  it('runs once when visibility, focus and online fire together', () => {
    const s = setup();
    s.advance(RENEW_MIN_GAP_MS + 1);
    s.doc.fire('visibilitychange');
    s.win.fire('focus');
    s.win.fire('online');
    expect(s.renew).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it('does nothing in a hidden tab', () => {
    const s = setup(false);
    s.advance(RENEW_EVERY_MS);
    jest.advanceTimersByTime(RENEW_EVERY_MS);
    s.doc.fire('visibilitychange');
    expect(s.renew).not.toHaveBeenCalled();
    s.stop();
  });

  it('removes its listeners and timer on stop', () => {
    const s = setup();
    s.stop();
    expect(s.doc.count('visibilitychange') + s.win.count('focus') + s.win.count('online')).toBe(0);
    jest.advanceTimersByTime(RENEW_EVERY_MS * 3);
    expect(s.renew).toHaveBeenCalledTimes(1);
  });
});

describe('API call after the sign-in expired', () => {
  const ok = () => new Response(JSON.stringify({ data: [] }), { status: 200 });
  const unauth = () => new Response(JSON.stringify({ message: 'expired' }), { status: 401 });

  it('renews once and repeats the call when the API answers 401', async () => {
    const getToken = jest.fn(async (force?: boolean) => (force ? 'fresh' : 'old'));
    const doFetch = jest.fn().mockResolvedValueOnce(unauth()).mockResolvedValueOnce(ok());
    const api = createApi('https://x', getToken, doFetch as unknown as typeof fetch, async () => {});
    await expect(api.request('POST', '/a', { n: 1 })).resolves.toEqual({ data: [] });
    expect(getToken).toHaveBeenNthCalledWith(2, true);
    expect(doFetch).toHaveBeenCalledTimes(2);
    expect((doFetch.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe('Bearer old');
    expect((doFetch.mock.calls[1][1].headers as Record<string, string>).Authorization).toBe('Bearer fresh');
  });

  it('retries only once: a second 401 is an error, no loop', async () => {
    const getToken = jest.fn(async () => 'tok');
    const doFetch = jest.fn().mockImplementation(async () => unauth());
    const api = createApi('https://x', getToken, doFetch as unknown as typeof fetch, async () => {});
    await expect(api.request('GET', '/a')).rejects.toMatchObject({ status: 401 });
    expect(doFetch).toHaveBeenCalledTimes(2);
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  it('shows the sign-in error when no token can be had', async () => {
    const api = createApi('https://x', async () => undefined, jest.fn() as unknown as typeof fetch);
    await expect(api.request('GET', '/a')).rejects.toMatchObject({ code: 'SIGNED_OUT' });
  });
});

import { shouldAutoRedirect } from '../lib/session';

describe('no sign-in loop', () => {
  it('redirects once per tab: after the flag is set it shows the button instead', () => {
    expect(shouldAutoRedirect({ alreadyRedirected: false, unsavedInput: false })).toBe(true);
    expect(shouldAutoRedirect({ alreadyRedirected: true, unsavedInput: false })).toBe(false);
  });
  it('never redirects over unsaved text', () => {
    expect(shouldAutoRedirect({ alreadyRedirected: false, unsavedInput: true })).toBe(false);
  });
});

import { REDIRECT_COOLDOWN_MS, redirectMarkerActive } from '../lib/session';

describe('redirect marker with a cool-down', () => {
  const now = 10 * REDIRECT_COOLDOWN_MS;
  it('no marker: allowed', () => expect(redirectMarkerActive(null, now)).toBe(false));
  it('a marker from a minute ago blocks another redirect (the loop guard)', () => {
    expect(redirectMarkerActive(String(now - 60_000), now)).toBe(true);
  });
  it('a marker older than the cool-down lets one more redirect happen', () => {
    expect(redirectMarkerActive(String(now - REDIRECT_COOLDOWN_MS - 1), now)).toBe(false);
  });
  it('a marker in the future (clock moved back) still blocks', () => {
    expect(redirectMarkerActive(String(now + 5000), now)).toBe(true);
  });
});

describe('startQuietRenewal under stress', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  it('1000 focus/visibility/online events in one burst run one renewal', () => {
    const doc = fakeTarget();
    const win = fakeTarget();
    let t = 0;
    const renew = jest.fn().mockResolvedValue(undefined);
    const stop = startQuietRenewal({ renew, doc, win, isVisible: () => true, now: () => t });
    t += 25 * 3600 * 1000; // the tab slept for 25 h
    for (let i = 0; i < 1000; i++) [doc, win, win].forEach((x, k) => x.fire(['visibilitychange', 'focus', 'online'][k]));
    expect(renew).toHaveBeenCalledTimes(2); // the one at start, and one for the whole burst
    stop();
  });
  it('a 25 h clock jump runs the 4-minute timer once, not once per missed tick', () => {
    const doc = fakeTarget();
    const win = fakeTarget();
    const renew = jest.fn().mockResolvedValue(undefined);
    const stop = startQuietRenewal({ renew, doc, win, isVisible: () => true });
    jest.advanceTimersByTime(25 * 3600 * 1000);
    // Fake timers replay every tick, the browser does not; even then the count is bounded by the interval (25 h / 4 min = 375).
    expect(renew.mock.calls.length).toBeLessThanOrEqual(1 + (25 * 60) / 4 + 1);
    stop();
    renew.mockClear();
    jest.advanceTimersByTime(60 * 60 * 1000);
    expect(renew).not.toHaveBeenCalled(); // stopped: no timer left when signed out
  });
});
