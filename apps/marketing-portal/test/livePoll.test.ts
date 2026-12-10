import { BACKOFF_MS, FAST_MS, NORMAL_MS, SETTLE_MS, connectionLost, jitter, keepIfSame, pollDelay, settleAt, wantsFast } from '../lib/livePoll';

const NOW = Date.parse('2027-03-10T18:00:00Z');
const row = (state: string, minutesAhead: number) => ({ state, scheduled_at: new Date(NOW + minutesAhead * 60_000).toISOString() });

describe('pollDelay', () => {
  it('is 10 s fast, 30 s normal, and null when the tab is hidden', () => {
    expect(pollDelay({ visible: true, errors: 0, fast: true })).toBe(FAST_MS);
    expect(pollDelay({ visible: true, errors: 0, fast: false })).toBe(NORMAL_MS);
    expect(pollDelay({ visible: false, errors: 0, fast: true })).toBeNull();
  });
  it('backs off to 60 s after 3 errors, fast or not, and recovers on success', () => {
    expect(pollDelay({ visible: true, errors: 2, fast: true })).toBe(FAST_MS);
    expect(pollDelay({ visible: true, errors: 3, fast: true })).toBe(BACKOFF_MS);
    expect(pollDelay({ visible: true, errors: 9, fast: false })).toBe(BACKOFF_MS);
    expect(pollDelay({ visible: true, errors: 0, fast: true })).toBe(FAST_MS);
  });
  it('never backs off to less than the normal pace', () => {
    expect(pollDelay({ visible: true, errors: 3, fast: false, slowMs: 90_000 })).toBe(90_000);
  });
});

describe('jitter', () => {
  it('stays within 20% either way', () => {
    expect(jitter(10_000, 0)).toBe(8_000);
    expect(jitter(10_000, 0.5)).toBe(10_000);
    expect(jitter(10_000, 0.999)).toBeLessThanOrEqual(12_000);
  });
});

describe('connectionLost', () => {
  it('is true after two failures in a row or when offline', () => {
    expect(connectionLost(0, true)).toBe(false);
    expect(connectionLost(1, true)).toBe(false);
    expect(connectionLost(2, true)).toBe(true);
    expect(connectionLost(0, false)).toBe(true);
  });
});

describe('wantsFast', () => {
  it('is true for a post due within 30 minutes, a late one, or one that is firing', () => {
    expect(wantsFast([row('scheduled', 29)], NOW)).toBe(true);
    expect(wantsFast([row('scheduled', -5)], NOW)).toBe(true);
    expect(wantsFast([row('firing', 300)], NOW)).toBe(true);
  });
  it('is false for a later post, and for rows that are not waiting', () => {
    expect(wantsFast([row('scheduled', 31)], NOW)).toBe(false);
    expect(wantsFast([row('done', -1), row('failed', 1)], NOW)).toBe(false);
    expect(wantsFast([], NOW)).toBe(false);
  });
});

describe('settleAt', () => {
  it('is 10 s after the soonest waiting post that is still ahead', () => {
    expect(settleAt([row('scheduled', 90), row('scheduled', 20), row('done', 5)], NOW)).toBe(NOW + 20 * 60_000 + SETTLE_MS);
  });
  it('skips a post whose settle time has passed, and gives null when nothing is left', () => {
    expect(settleAt([row('scheduled', -5)], NOW)).toBeNull();
    expect(settleAt([], NOW)).toBeNull();
  });
});

describe('keepIfSame (the 304 case)', () => {
  it('keeps the old object when the version did not change', () => {
    const a = { version: 'x', n: 1 };
    expect(keepIfSame(a, { version: 'x', n: 1 })).toBe(a);
  });
  it('takes the new object when the version changed, or there is none yet', () => {
    const b = { version: 'y', n: 2 };
    expect(keepIfSame({ version: 'x', n: 1 }, b)).toBe(b);
    expect(keepIfSame(null, b)).toBe(b);
    const noVersion = { n: 3 };
    expect(keepIfSame({ n: 3 }, noVersion)).toBe(noVersion);
  });
});
