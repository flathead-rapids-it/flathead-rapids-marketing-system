import { instagramRatioProblem } from '../src/objectives/common';

describe('instagramRatioProblem (Instagram feed photos)', () => {
  it('refuses a 1080x1920 Story-shaped image and says it is for feed photos', () => {
    const m = instagramRatioProblem(1080, 1920);
    expect(m).toMatch(/feed photos/);
    expect(m).toMatch(/Reels and Stories/);
    expect(m).toMatch(/1080x1920 \(0\.56\)/);
  });
  it('accepts the edges 4:5 and 1.91:1', () => {
    expect(instagramRatioProblem(1080, 1350)).toBeUndefined();
    expect(instagramRatioProblem(1910, 1000)).toBeUndefined();
  });
  it('refuses just outside the edges', () => {
    expect(instagramRatioProblem(1079, 1350)).toBeDefined();
    expect(instagramRatioProblem(1911, 1000)).toBeDefined();
  });
  it('accepts a square and passes an unknown size', () => {
    expect(instagramRatioProblem(1080, 1080)).toBeUndefined();
    expect(instagramRatioProblem(undefined, undefined)).toBeUndefined();
  });
});
