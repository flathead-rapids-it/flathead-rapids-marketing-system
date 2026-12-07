import { createThumbQueue, thumbKind, tileLabel } from '../lib/preview';

const file = (size = 100) => ({ size }) as unknown as File;

describe('thumbKind', () => {
  it.each([
    ['image/jpeg', 100, 'image'],
    ['image/heic', 100, 'image'], // tried; falls back to a tile where the browser cannot decode
    ['video/quicktime', 2 * 1024 ** 3, 'video'],
    ['image/jpeg', 26 * 1024 * 1024, 'none'], // too big to decode safely on a phone
    ['application/pdf', 10, 'none'],
  ])('%s %i -> %s', (mime, size, kind) => {
    expect(thumbKind(mime, size)).toBe(kind);
  });
});

describe('tileLabel', () => {
  it('uses the extension, else the type', () => {
    expect(tileLabel('IMG_1.heic', 'image/heic')).toBe('HEIC');
    expect(tileLabel('clip', 'video/mp4')).toBe('VIDEO');
    expect(tileLabel('photo', 'image/png')).toBe('PHOTO');
  });
});

describe('createThumbQueue', () => {
  it('never runs more than 2 at once, runs all, and skips what cannot be drawn', async () => {
    let running = 0;
    let peak = 0;
    const make = jest.fn(async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return 'data:x';
    });
    const q = createThumbQueue(make, 2);
    const got: number[] = [];
    for (let i = 0; i < 10; i++) q.add(file(), 'image/jpeg', () => got.push(i));
    q.add(file(), 'application/pdf', () => got.push(-1));
    await new Promise((r) => setTimeout(r, 50));
    expect(peak).toBe(2);
    expect(got).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('keeps going when one picture fails', async () => {
    const make = jest.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue('data:y');
    const q = createThumbQueue(make, 1);
    const got: string[] = [];
    q.add(file(), 'image/jpeg', (u) => got.push(u));
    q.add(file(), 'image/jpeg', (u) => got.push(u));
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toEqual(['data:y']);
  });
});
