import { UNIVERSAL_SAFE_BOX, boxInside, countText, fits, overBy, pickLongestFit, suggestShorter } from '../src/index';

describe('countText', () => {
  test('plain ASCII', () => expect(countText('Join the Flathead Rapids')).toBe(24));
  test('composed accent counts once; decomposed counts by code points (the larger count wins)', () => {
    expect(countText('caf\u00e9')).toBe(4);
    expect(countText('cafe\u0301')).toBe(5);
  });
  test('an emoji with a skin tone is one grapheme but two code points: the larger wins', () => {
    expect(countText('\ud83d\udc4d\ud83c\udffd')).toBe(2);
  });
  test('a family emoji counts by code points (conservative)', () => {
    expect(countText('\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67')).toBe(5);
  });
  test('CJK counts one per character', () => expect(countText('\u8db3\u7403\u6559\u5ba4')).toBe(4));
  test('X counts a link as 23', () => {
    expect(countText('Sign up https://flatheadrapids.com/sign-up-now-please', { linkWeight: 23 })).toBe(8 + 23);
  });
});

describe('fits and pick', () => {
  test('fits at the edge, not one over', () => {
    expect(fits('a'.repeat(30), 30)).toBe(true);
    expect(fits('a'.repeat(31), 30)).toBe(false);
    expect(overBy('a'.repeat(34), 30)).toBe(4);
  });
  test('picks the longest candidate that fits', () => {
    expect(pickLongestFit(['Short', 'A bit longer one', 'This one is far too long to fit'], 20)).toBe('A bit longer one');
  });
  test('null when nothing fits', () => expect(pickLongestFit(['x'.repeat(50)], 10)).toBeNull());
});

describe('suggestShorter (deterministic)', () => {
  const text = 'Free soccer clinic this Saturday, ages 8 to 12 - bring water and shin guards!';
  test('only whole leading clauses, longest first, never mid-word, no ellipsis', () => {
    const s = suggestShorter(text, 50);
    expect(s.map((x) => x.text)).toEqual(['Free soccer clinic this Saturday, ages 8 to 12', 'Free soccer clinic this Saturday']);
    for (const x of s) expect(x.text).not.toMatch(/\u2026|\.\.\./);
  });
  test('same input, same output', () => expect(suggestShorter(text, 40)).toEqual(suggestShorter(text, 40)));
  test('empty when no clause fits', () => expect(suggestShorter('Unbroken' + 'x'.repeat(60), 20)).toEqual([]));
  test('drops trailing punctuation first', () => {
    expect(suggestShorter('Join us today!!!', 14).map((x) => x.text)).toEqual(['Join us today']);
  });
});

describe('safe box', () => {
  const b = UNIVERSAL_SAFE_BOX;
  test('the universal box is x 6-82%, y 15-65%', () => {
    expect([b.x, b.y, b.x + b.w, b.y + b.h].map((n) => Math.round(n * 100))).toEqual([6, 15, 82, 65]);
  });
  test('an overlay on the box edge passes', () => expect(boxInside({ x: 0.06, y: 0.15, w: 0.76, h: 0.5 }, b)).toBe(true));
  test('one pixel (1/1080 wide) outside fails', () => expect(boxInside({ x: 0.06, y: 0.15, w: 0.76 + 1 / 1080, h: 0.5 }, b)).toBe(false));
  test('one pixel (1/1920 high) above fails', () => expect(boxInside({ x: 0.2, y: 0.15 - 1 / 1920, w: 0.1, h: 0.1 }, b)).toBe(false));
});
