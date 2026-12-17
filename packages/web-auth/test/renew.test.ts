import { isInteractionError, isNetworkError, renewToken } from '../src/renew';

const noSleep = async () => {};
const online = () => false; // "offline" = false
const offline = () => true;
const interaction = Object.assign(new Error('x'), { name: 'InteractionRequiredAuthError', errorCode: 'invalid_grant' });
// What msal-browser 5 throws when the hidden-iframe renew cannot finish after the refresh token ended.
const iframeTimeout = Object.assign(new Error('x'), { name: 'AuthError', errorCode: 'timed_out', subError: 'monitor_window_timeout' });
const netErr = Object.assign(new Error('x'), { name: 'ClientAuthError', errorCode: 'network_error' });
const fetchFail = new TypeError('Failed to fetch');

describe('renewToken', () => {
  it('returns the token when the first try works', async () => {
    expect(await renewToken(async () => 'T', noSleep, undefined, online)).toEqual({ ok: true, token: 'T' });
  });
  it('class 1, interaction needed: says "interaction" at once with no retry (24 h SPA limit)', async () => {
    const acquire = jest.fn().mockRejectedValue(interaction);
    expect(await renewToken(acquire, noSleep, undefined, online)).toEqual({ ok: false, reason: 'interaction' });
    expect(acquire).toHaveBeenCalledTimes(1);
  });
  it('class 2, timeout of the hidden iframe while online: is "interaction", not a network error, no retry', async () => {
    const acquire = jest.fn().mockRejectedValue(iframeTimeout);
    expect(await renewToken(acquire, noSleep, undefined, online)).toEqual({ ok: false, reason: 'interaction' });
    expect(acquire).toHaveBeenCalledTimes(1);
  });
  it('class 3, offline: retries with backoff, then says "network" (never a sign-in redirect)', async () => {
    const acquire = jest.fn().mockRejectedValue(iframeTimeout); // a timeout while offline is a network problem
    const sleeps: number[] = [];
    expect(await renewToken(acquire, async (ms) => void sleeps.push(ms), undefined, offline)).toEqual({ ok: false, reason: 'network' });
    expect(sleeps).toEqual([1000, 3000]);
    expect(acquire).toHaveBeenCalledTimes(3);
  });
  it('class 4, real network error: retries 1 s and 3 s and then succeeds', async () => {
    const acquire = jest.fn().mockRejectedValueOnce(netErr).mockRejectedValueOnce(fetchFail).mockResolvedValue('T');
    const sleeps: number[] = [];
    expect(await renewToken(acquire, async (ms) => void sleeps.push(ms), undefined, online)).toEqual({ ok: true, token: 'T' });
    expect(sleeps).toEqual([1000, 3000]);
  });
  it('class 4, real network error that lasts: says "network"', async () => {
    const acquire = jest.fn().mockRejectedValue(netErr);
    expect(await renewToken(acquire, noSleep, undefined, online)).toEqual({ ok: false, reason: 'network' });
    expect(acquire).toHaveBeenCalledTimes(3);
  });
  it('an unknown error is not shown as a network problem', async () => {
    expect(await renewToken(jest.fn().mockRejectedValue(new Error('weird')), noSleep, undefined, online)).toEqual({ ok: false, reason: 'interaction' });
  });
  it('does not put the error text into the result', async () => {
    const secret = Object.assign(new Error('eyJ-token-text'), { errorCode: 'network_error' });
    const r = await renewToken(jest.fn().mockRejectedValue(secret), noSleep, undefined, online);
    expect(JSON.stringify(r)).not.toContain('eyJ');
  });
});

describe('classifiers', () => {
  it('knows MSAL interaction codes and sub-errors', () => {
    expect(isInteractionError({ errorCode: 'login_required' })).toBe(true);
    expect(isInteractionError({ errorCode: 'refresh_token_expired' })).toBe(true);
    expect(isInteractionError(iframeTimeout)).toBe(true);
    expect(isInteractionError({ errorCode: 'network_error' })).toBe(false);
    expect(isInteractionError(null)).toBe(false);
  });
  it('knows network errors', () => {
    expect(isNetworkError(netErr, false)).toBe(true);
    expect(isNetworkError(fetchFail, false)).toBe(true);
    expect(isNetworkError(interaction, false)).toBe(false);
    expect(isNetworkError(interaction, true)).toBe(true);
  });
});
