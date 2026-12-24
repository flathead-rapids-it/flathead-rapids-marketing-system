// M6: readObject reaches S3 only for a plain key under creatives/.
import { creativesOnly, isCreativeKey } from '../src/executor/deps';

describe('isCreativeKey', () => {
  it('accepts plain keys under creatives/', () => {
    for (const k of ['creatives/a.jpg', 'creatives/m1/v2/x.mp4', 'creatives/a..b.jpg']) expect(isCreativeKey(k)).toBe(true);
  });
  it('refuses everything else', () => {
    const bad = ['', 'creatives/', 'creatives', 'private/x.jpg', '/creatives/a.jpg', 'Creatives/a.jpg', 'creatives/../library/x.jpg', 'creatives/./a.jpg', 'creatives//a.jpg',
      'creatives/a/..', 'creatives\\..\\x', 'creatives/%2e%2e/x', 'creatives/a\u0000.jpg', 'x/creatives/a.jpg', 'creatives/' + 'a'.repeat(1100)];
    for (const k of bad) expect(isCreativeKey(k)).toBe(false);
    for (const k of [undefined, null, 5, {}]) expect(isCreativeKey(k)).toBe(false);
  });
  it('creativesOnly never calls the reader for a refused key', async () => {
    const seen: string[] = [];
    const read = creativesOnly(async (k) => { seen.push(k); return new Uint8Array(1); });
    await expect(read('creatives/../x')).rejects.toThrow(/refused/);
    await expect(read('library/x.jpg')).rejects.toThrow(/refused/);
    expect((await read('creatives/ok.jpg')).length).toBe(1);
    expect(seen).toEqual(['creatives/ok.jpg']);
  });
});
