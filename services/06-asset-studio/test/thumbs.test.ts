import sharp from 'sharp';
import { renderThumb, thumbKey } from '../src/thumbs';

it('is 400 px wide, JPEG, and not enlarged when the photo is smaller', async () => {
  const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
  const m = await sharp(await renderThumb(big)).metadata();
  expect([m.format, m.width, m.height]).toEqual(['jpeg', 400, 200]);
  const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
  expect((await sharp(await renderThumb(small)).metadata()).width).toBe(300);
});

it('turns an EXIF-rotated photo upright', async () => {
  // Stored as 1000x500 with orientation 6 (rotate 90): people see 500x1000.
  const turned = await sharp({ create: { width: 1000, height: 500, channels: 3, background: '#2a7' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const m = await sharp(await renderThumb(turned)).metadata();
  expect([m.width, m.height]).toEqual([400, 800]);
});

it('uses a fixed key per photo', () => expect(thumbKey('abc')).toBe('thumbs/abc.jpg'));
