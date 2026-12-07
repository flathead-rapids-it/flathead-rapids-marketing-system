import { absolute } from '../src/adapters/facebook.js';

const PAGE = '310298758991390';
describe('facebook absolute()', () => {
  it('puts the Page id in a relative video path', () => {
    expect(absolute('/1602183631906357/videos/2629868580785200', PAGE)).toBe(`https://www.facebook.com/${PAGE}/videos/2629868580785200`);
  });
  it('puts the Page id in a full post link and keeps the query', () => {
    expect(absolute('https://www.facebook.com/1602183631906357/posts/29?substory_index=29', PAGE)).toBe(`https://www.facebook.com/${PAGE}/posts/29?substory_index=29`);
  });
  it('leaves a vanity name, a Reel path and a missing Page id alone', () => {
    expect(absolute('https://www.facebook.com/flatheadrapids/posts/1', PAGE)).toBe('https://www.facebook.com/flatheadrapids/posts/1');
    expect(absolute('/reel/77/', PAGE)).toBe('https://www.facebook.com/reel/77/');
    expect(absolute('/12/videos/5')).toBe('https://www.facebook.com/12/videos/5');
  });
  it('returns undefined for empty input', () => { expect(absolute('', PAGE)).toBeUndefined(); expect(absolute(null, PAGE)).toBeUndefined(); });
});
