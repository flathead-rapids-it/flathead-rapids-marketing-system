import { ApiError, type Variant } from '../lib/api';
import { addPage, autoCropLine, cropBlockedReason, cropName, createErrorText, eachLimited, photoQuery, photosEmptyText, pickCrop, STORY_BLOCKED_TEXT, storyBlocked, usableVariants } from '../lib/postImages';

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

const all = () => (['facebook_feed', 'square', 'ig_portrait', 'story'] as const).map((p) => v(p));

describe('pickCrop (auto-crop per channel)', () => {
  it('Instagram gets the 4:5 portrait, alone or with Facebook', () => {
    expect(pickCrop(all(), ['instagram'])?.preset).toBe('ig_portrait');
    expect(pickCrop(all(), ['facebook', 'instagram'])?.preset).toBe('ig_portrait');
  });
  it('Facebook only gets the wide feed crop, and no channel does too', () => {
    expect(pickCrop(all(), ['facebook'])?.preset).toBe('facebook_feed');
    expect(pickCrop(all(), [])?.preset).toBe('facebook_feed');
  });
  it('never picks Story for Instagram, even when it is the only crop', () => {
    expect(pickCrop([v('story')], ['instagram'])).toBeNull();
    expect(pickCrop([v('story')], ['facebook'])?.preset).toBe('story');
  });
  it('falls back to Square, then the first allowed crop', () => {
    expect(pickCrop([v('square'), v('story')], ['instagram'])?.preset).toBe('square');
    expect(pickCrop([v('facebook_feed')], ['instagram'])?.preset).toBe('facebook_feed');
  });
  it('ignores crops that are not finished and handles none', () => {
    expect(pickCrop([v('ig_portrait', 'failed')], ['instagram'])).toBeNull();
    expect(pickCrop([], ['facebook'])).toBeNull();
  });
});

describe('crop text', () => {
  it('names the crop with its ratio', () => {
    expect(cropName('ig_portrait')).toBe('Instagram portrait (4:5)');
  });
  it('gives a reason only for Story on Instagram', () => {
    expect(cropBlockedReason('story', ['instagram'])).toBe(STORY_BLOCKED_TEXT);
    expect(cropBlockedReason('story', ['facebook'])).toBeNull();
    expect(cropBlockedReason('square', ['instagram'])).toBeNull();
  });
  it('says the crop before the click, per channel', () => {
    expect(autoCropLine(['instagram'])).toMatch(/4:5/);
    expect(autoCropLine(['facebook'])).toMatch(/Facebook only/);
    expect(autoCropLine([])).toMatch(/No channel/);
  });
});

describe('paging', () => {
  const photo = (n: number) => ({ id: `p${n}` });
  const many = (n: number) => Array.from({ length: n }, (_, i) => photo(i));
  it('asks for 20 a page, with search and cursor', () => {
    expect(photoQuery('  ', null)).toBe('media_type=photo&date_by=taken&limit=20');
    expect(photoQuery('team', 'abc')).toBe('q=team&media_type=photo&date_by=taken&limit=20&cursor=abc');
  });
  it('caps a page at 20 and skips repeats (300 photos in 15 pages)', () => {
    let shown: { id: string }[] = [];
    for (let i = 0; i < 15; i++) shown = addPage(shown, many(300).slice(i * 20, i * 20 + 25));
    expect(shown).toHaveLength(300);
    expect(addPage(many(3), many(3))).toHaveLength(3);
  });
  it('explains an empty list', () => {
    expect(photosEmptyText(0, false, false)).toMatch(/no photos yet/);
    expect(photosEmptyText(0, false, true)).toMatch(/match/);
    expect(photosEmptyText(3, false, true)).toBeNull();
    expect(photosEmptyText(0, true, false)).toBeNull();
  });
});
