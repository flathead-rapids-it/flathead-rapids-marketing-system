import { ApiError, type Variant } from '../lib/api';
import { createErrorText, eachLimited, storyBlocked, usableVariants } from '../lib/postImages';

const v = (preset: Variant['preset'], status = 'complete') => ({ id: preset, preset, status }) as unknown as Variant;

describe('storyBlocked', () => {
  it('blocks the Story crop when Instagram is a target', () => {
    expect(storyBlocked('story', ['instagram'])).toBe(true);
    expect(storyBlocked('story', ['facebook', 'instagram'])).toBe(true);
  });
  it('allows the Story crop for Facebook only, and other crops for Instagram', () => {
    expect(storyBlocked('story', ['facebook'])).toBe(false);
    expect(storyBlocked('story', [])).toBe(false);
    expect(storyBlocked('ig_portrait', ['instagram'])).toBe(false);
    expect(storyBlocked('square', ['instagram'])).toBe(false);
  });
});

describe('usableVariants', () => {
  it('drops unfinished ones and sorts by size order', () => {
    expect(usableVariants([v('story'), v('square', 'failed'), v('facebook_feed')]).map((x) => x.preset)).toEqual(['facebook_feed', 'story']);
  });
  it('is empty when there are none', () => {
    expect(usableVariants([])).toEqual([]);
  });
});

describe('createErrorText', () => {
  it('explains moderation', () => {
    expect(createErrorText(new ApiError('x', 422))).toMatch(/moderation/);
  });
  it('explains timeouts', () => {
    expect(createErrorText(new ApiError('Gateway', 504))).toMatch(/try again/);
  });
  it('handles network errors', () => {
    expect(createErrorText(new TypeError('Failed to fetch'))).toMatch(/connection/);
  });
});

describe('eachLimited', () => {
  it('limits concurrency, visits all and survives failures', async () => {
    let running = 0;
    let peak = 0;
    const seen: number[] = [];
    await eachLimited([1, 2, 3, 4, 5], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      seen.push(n);
      if (n === 2) throw new Error('boom');
    });
    expect(peak).toBe(2);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5]);
  });
});
