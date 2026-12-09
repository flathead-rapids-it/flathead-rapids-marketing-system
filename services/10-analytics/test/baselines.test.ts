import { kindOf, quantile, spread, summarize, weekOf, type PostNumbers } from '../src/routes/baselines';

const post = (platform: string, kind: 'photo' | 'reel', publishedAt: string, views?: number, reach?: number): PostNumbers => ({
  platform, kind, publishedAt, values: { ...(views === undefined ? {} : { views }), ...(reach === undefined ? {} : { reach }) },
});

describe('quantile and spread', () => {
  it('interpolates between values', () => {
    expect(quantile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(quantile([10, 20, 30, 40, 50], 0.75)).toBe(40);
    expect(quantile([7], 0.75)).toBe(7);
  });
  it('is null for no values and sorts its input', () => {
    expect(spread([])).toBeNull();
    expect(spread([30, 10, 20])).toEqual({ p25: 15, median: 20, p75: 25 });
  });
});

describe('kinds and weeks', () => {
  it('maps object types to photo or reel, and ignores the rest', () => {
    expect(kindOf('image')).toBe('photo');
    expect(kindOf('carousel')).toBe('photo');
    expect(kindOf('short_video')).toBe('reel');
    expect(kindOf('account')).toBeNull();
  });
  it('a week starts on Monday', () => {
    expect(weekOf('2026-12-06T10:00:00Z')).toBe('2026-11-30');
    expect(weekOf('2026-12-07T00:00:00Z')).toBe('2026-12-07');
  });
});

describe('summarize', () => {
  const posts = [
    post('facebook', 'photo', '2026-10-05T12:00:00Z', 100, 50),
    post('facebook', 'photo', '2026-10-06T12:00:00Z', 300, 70), // same week as the first
    post('facebook', 'photo', '2026-10-13T12:00:00Z', 200),
    post('instagram', 'reel', '2026-10-14T12:00:00Z', 900, 400),
  ];
  const out = summarize(posts);
  it('groups per post by platform and kind, with the sample size and dates', () => {
    expect(out.per_post.map((g) => `${g.platform}/${g.kind}/${g.n_posts}`)).toEqual(['facebook/photo/3', 'instagram/reel/1']);
    expect(out.per_post[0]).toMatchObject({ first: '2026-10-05', last: '2026-10-13' });
    expect(out.per_post[0].metrics.views).toEqual({ p25: 150, median: 200, p75: 250, n: 3 });
    expect(out.per_post[0].metrics.reach).toMatchObject({ n: 2 });
  });
  it('a metric nobody reports is null, never 0', () => {
    expect(out.per_post[0].metrics.comments).toBeNull();
  });
  it('per week adds the posts of one week and skips weeks with no post', () => {
    const fb = out.per_week.find((w) => w.platform === 'facebook')!;
    expect(fb.n_weeks).toBe(2);
    expect(fb.metrics.views).toEqual({ p25: 250, median: 300, p75: 350, n: 2 });
  });
});
