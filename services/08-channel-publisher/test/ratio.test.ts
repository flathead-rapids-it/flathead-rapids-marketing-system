import { checkInstagramRatio } from '../src/image';

const check = (width: number, height: number) => () => checkInstagramRatio({ width, height });

describe('checkInstagramRatio (feed photos)', () => {
  it('refuses 1080x1920 and names feed photos', () => {
    expect(check(1080, 1920)).toThrow(/feed photos/);
  });
  it('accepts the edges and refuses just outside', () => {
    expect(check(1080, 1350)).not.toThrow();
    expect(check(1910, 1000)).not.toThrow();
    expect(check(1079, 1350)).toThrow();
    expect(check(1911, 1000)).toThrow();
  });
});
