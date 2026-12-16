import { isInteractionError, renewToken } from '../src/renew';

const noSleep = async () => {};
const interaction = Object.assign(new Error('x'), { name: 'InteractionRequiredAuthError', errorCode: 'invalid_grant' });

describe('renewToken', () => {
  it('returns the token when the first try works', async () => {
    expect(await renewToken(async () => 'T', noSleep)).toEqual({ ok: true, token: 'T' });
  });
  it('says "interaction" at once when the refresh token has ended (24 h for SPAs), with no retry', async () => {
    const acquire = jest.fn().mockRejectedValue(interaction);
    expect(await renewToken(acquire, noSleep)).toEqual({ ok: false, reason: 'interaction' });
    expect(acquire).toHaveBeenCalledTimes(1);
  });
  it('retries a network glitch and then succeeds (laptop just woke up)', async () => {
    const acquire = jest.fn().mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new Error('timeout')).mockResolvedValue('T');
    const sleeps: number[] = [];
    expect(await renewToken(acquire, async (ms) => void sleeps.push(ms))).toEqual({ ok: true, token: 'T' });
    expect(sleeps).toEqual([1000, 3000]);
  });
  it('reports "transient", not "sign in again", when the glitch lasts', async () => {
    const acquire = jest.fn().mockRejectedValue(new Error('network'));
    expect(await renewToken(acquire, noSleep)).toEqual({ ok: false, reason: 'transient' });
    expect(acquire).toHaveBeenCalledTimes(3);
  });
});

describe('isInteractionError', () => {
  it('knows MSAL codes', () => {
    expect(isInteractionError({ errorCode: 'login_required' })).toBe(true);
    expect(isInteractionError({ errorCode: 'monitor_window_timeout' })).toBe(false);
    expect(isInteractionError(null)).toBe(false);
  });
});
