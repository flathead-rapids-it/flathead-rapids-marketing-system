import { INTERACTION_COOLDOWN_MS, MAX_FAILS, clampDelay, createRenewer, renewToken, withTimeout, type RenewResult } from '../src/renew';

const interaction: RenewResult = { ok: false, reason: 'interaction' };
const network: RenewResult = { ok: false, reason: 'network' };
const ok: RenewResult = { ok: true, token: 'T' };
const deferred = () => {
  let resolve!: (r: RenewResult) => void;
  const promise = new Promise<RenewResult>((r) => (resolve = r));
  return { promise, resolve };
};

describe('createRenewer: one request at a time', () => {
  it('many page calls at once make one request to Microsoft', async () => {
    const d = deferred();
    const run = jest.fn(() => d.promise);
    const r = createRenewer(run);
    const all = Promise.all(Array.from({ length: 50 }, () => r.renew()));
    d.resolve(ok);
    expect((await all).every((x) => x.ok)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a forced renew waits for the running one, and many forced calls make one', async () => {
    const d = deferred();
    const order: string[] = [];
    const run = jest.fn((force: boolean) => {
      order.push(force ? 'force' : 'normal');
      return force ? Promise.resolve(ok) : d.promise;
    });
    const r = createRenewer(run);
    const a = r.renew();
    const b = Promise.all([r.renew(true), r.renew(true), r.renew(true)]);
    await Promise.resolve();
    expect(order).toEqual(['normal']); // the forced one has not started
    d.resolve(ok);
    await Promise.all([a, b]);
    expect(order).toEqual(['normal', 'force']);
  });

  it('after a failure the next call starts a new request (nothing stays stuck)', async () => {
    const run = jest.fn().mockResolvedValueOnce(network).mockResolvedValueOnce(ok);
    const r = createRenewer(run);
    expect(await r.renew()).toEqual(network);
    expect(await r.renew()).toEqual(ok);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('createRenewer: quiet minute and kill switch', () => {
  it('after "sign in again" no request goes to Microsoft for a minute, however many calls come', async () => {
    let t = 1_000_000;
    const run = jest.fn().mockResolvedValue(interaction);
    const r = createRenewer(run, () => t);
    await r.renew();
    for (let i = 0; i < 200; i++) expect(await r.renew(i % 2 === 0)).toEqual(interaction);
    expect(run).toHaveBeenCalledTimes(1);
    t += INTERACTION_COOLDOWN_MS + 1;
    await r.renew();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a long clock jump (25 h) ends the quiet minute, and one renewal runs, not a catch-up of many', async () => {
    let t = 0;
    const run = jest.fn().mockResolvedValue(ok);
    const r = createRenewer(run, () => t);
    t += 25 * 3600 * 1000;
    await Promise.all([r.renew(), r.renew(), r.renew(true)]);
    expect(run.mock.calls.length).toBeLessThanOrEqual(2); // one normal + at most one forced
  });

  it(`stops after ${MAX_FAILS} failures in a row and says halted, with no request`, async () => {
    let t = 0;
    const run = jest.fn().mockResolvedValue(network);
    const r = createRenewer(run, () => t);
    for (let i = 0; i < MAX_FAILS; i++) await r.renew();
    expect(run).toHaveBeenCalledTimes(MAX_FAILS);
    for (let i = 0; i < 50; i++) {
      t += 10 * 60 * 1000;
      expect(await r.renew(true)).toEqual({ ok: false, reason: 'halted' });
    }
    expect(run).toHaveBeenCalledTimes(MAX_FAILS);
  });

  it('a success resets the failure count; the person pressing Try again clears the kill switch', async () => {
    const run = jest.fn().mockResolvedValue(network);
    const r = createRenewer(run);
    for (let i = 0; i < MAX_FAILS - 1; i++) await r.renew();
    run.mockResolvedValueOnce(ok);
    await r.renew();
    expect(r.state().fails).toBe(0);
    for (let i = 0; i < MAX_FAILS; i++) await r.renew();
    expect(r.state().halted).toBe(true);
    run.mockResolvedValueOnce(ok);
    expect(await r.renew(true, true)).toEqual(ok);
    expect(r.state().halted).toBe(false);
  });
});

describe('timeouts and clamped delays', () => {
  it('a request to Microsoft that never answers is cut off and counts as a network problem', async () => {
    const never = () => new Promise<string>(() => {});
    const res = await renewToken(never, async () => {}, [], () => false, 20);
    expect(res).toEqual({ ok: false, reason: 'network' });
  });

  it('withTimeout passes a fast answer through and clears its timer', async () => {
    jest.useFakeTimers();
    await expect(withTimeout(Promise.resolve(5), 1000)).resolves.toBe(5);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it('clampDelay: negative, zero, NaN, Infinity and huge values become safe', () => {
    expect(clampDelay(-5)).toBe(250);
    expect(clampDelay(0)).toBe(250);
    expect(clampDelay(NaN)).toBe(250);
    expect(clampDelay(Infinity)).toBe(250);
    expect(clampDelay(2 ** 40)).toBe(10 * 60 * 1000);
    expect(clampDelay(4000)).toBe(4000);
  });
});
