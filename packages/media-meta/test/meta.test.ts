import { imageCaptureTime, parseExifDate, plausible, videoCreationTime } from '../src/index';

describe('parseExifDate', () => {
  it('uses the offset the phone wrote', () => {
    expect(parseExifDate('2026:11:29 10:15:03', '-07:00')?.toISOString()).toBe('2026-11-29T17:15:03.000Z');
    expect(parseExifDate('2026:06:01 09:00:00', '+02:00')?.toISOString()).toBe('2026-06-01T07:00:00.000Z');
  });

  it('assumes Montana time without an offset: winter is UTC-7', () => {
    expect(parseExifDate('2026:01:10 12:00:00')?.toISOString()).toBe('2026-01-10T19:00:00.000Z');
  });

  it('assumes Montana time without an offset: summer is UTC-6', () => {
    expect(parseExifDate('2026:07:04 12:00:00')?.toISOString()).toBe('2026-07-04T18:00:00.000Z');
  });

  it('handles the day summer time starts', () => {
    // 2026-03-08 03:30 MDT exists (clocks jump 2:00 -> 3:00 MST->MDT).
    expect(parseExifDate('2026:03:08 03:30:00')?.toISOString()).toBe('2026-03-08T09:30:00.000Z');
  });

  it.each(['0000:00:00 00:00:00', '', 'not a date', '2026:13:01 00:00:00', null, 42])('rejects %p', (raw) => {
    expect(parseExifDate(raw)).toBeNull();
  });
});

it('drops clock readings that cannot be right', () => {
  const now = Date.UTC(2026, 10, 29);
  expect(plausible(new Date(Date.UTC(1980, 0, 1)), now)).toBeNull();
  expect(plausible(new Date(Date.UTC(2030, 0, 1)), now)).toBeNull();
  expect(plausible(new Date(Date.UTC(2026, 10, 28)), now)?.toISOString()).toBe('2026-11-28T00:00:00.000Z');
});

// ---- a tiny JPEG with only an EXIF block, built by hand
function jpegWithExif(dateTimeOriginal: string, offset?: string): Uint8Array {
  const tags: { tag: number; value: string }[] = [{ tag: 0x9003, value: dateTimeOriginal }];
  if (offset) tags.push({ tag: 0x9011, value: offset });
  // TIFF header (big-endian) + IFD0 with one ExifIFD pointer + Exif IFD with the date tags
  const ifd0Offset = 8;
  const ifd0Size = 2 + 12 + 4;
  const exifOffset = ifd0Offset + ifd0Size;
  const exifSize = 2 + 12 * tags.length + 4;
  let dataOffset = exifOffset + exifSize;
  const strings: Uint8Array[] = [];
  const entries: number[][] = [];
  for (const t of tags) {
    const bytes = new TextEncoder().encode(t.value + '\0');
    entries.push([t.tag, 2, bytes.length, dataOffset]);
    strings.push(bytes);
    dataOffset += bytes.length;
  }
  const tiff = new Uint8Array(dataOffset);
  const v = new DataView(tiff.buffer);
  tiff.set([0x4d, 0x4d, 0x00, 0x2a]);
  v.setUint32(4, ifd0Offset);
  v.setUint16(ifd0Offset, 1);
  v.setUint16(ifd0Offset + 2, 0x8769); // ExifIFD pointer
  v.setUint16(ifd0Offset + 4, 4);
  v.setUint32(ifd0Offset + 6, 1);
  v.setUint32(ifd0Offset + 10, exifOffset);
  v.setUint32(ifd0Offset + 14, 0);
  v.setUint16(exifOffset, tags.length);
  entries.forEach(([tag, type, count, off], i) => {
    const at = exifOffset + 2 + i * 12;
    v.setUint16(at, tag);
    v.setUint16(at + 2, type);
    v.setUint32(at + 4, count);
    v.setUint32(at + 8, off);
  });
  v.setUint32(exifOffset + 2 + tags.length * 12, 0);
  let at = exifOffset + exifSize;
  for (const s of strings) {
    tiff.set(s, at);
    at += s.length;
  }
  const exifHeader = new TextEncoder().encode('Exif\0\0');
  const app1Len = 2 + exifHeader.length + tiff.length;
  const jpeg = new Uint8Array(2 + 4 + exifHeader.length + tiff.length + 2);
  jpeg.set([0xff, 0xd8, 0xff, 0xe1, app1Len >> 8, app1Len & 0xff]);
  jpeg.set(exifHeader, 6);
  jpeg.set(tiff, 6 + exifHeader.length);
  jpeg.set([0xff, 0xd9], jpeg.length - 2);
  return jpeg;
}

describe('imageCaptureTime', () => {
  it('reads DateTimeOriginal with its offset', async () => {
    expect((await imageCaptureTime(jpegWithExif('2026:09:12 14:30:00', '-06:00')))?.toISOString()).toBe('2026-09-12T20:30:00.000Z');
  });

  it('reads DateTimeOriginal without an offset as Montana time', async () => {
    expect((await imageCaptureTime(jpegWithExif('2026:09:12 14:30:00')))?.toISOString()).toBe('2026-09-12T20:30:00.000Z');
  });

  it('returns null for a file with no EXIF', async () => {
    expect(await imageCaptureTime(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  });

  it('returns null for something that is not an image', async () => {
    expect(await imageCaptureTime(new TextEncoder().encode('hello'))).toBeNull();
  });
});

// ---- tiny MP4 files built by hand
function box(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(body, 8);
  return out;
}
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
function mvhd(unixSeconds: number, version: 0 | 1 = 0): Uint8Array {
  const mac = unixSeconds + 2082844800;
  const body = new Uint8Array(version === 1 ? 32 : 20);
  const v = new DataView(body.buffer);
  body[0] = version;
  if (version === 1) v.setBigUint64(4, BigInt(mac));
  else v.setUint32(4, mac);
  return box('mvhd', body);
}
const reader = (file: Uint8Array) => {
  const calls: [number, number][] = [];
  const read = async (s: number, e: number) => {
    calls.push([s, e]);
    return file.slice(s, e);
  };
  return { read, calls };
};

describe('videoCreationTime', () => {
  const t = Date.UTC(2026, 8, 12, 20, 30, 0) / 1000;

  it('reads moov at the start (fast-start files)', async () => {
    const file = concat(box('ftyp', new Uint8Array(12)), box('moov', mvhd(t)), box('mdat', new Uint8Array(1000)));
    const { read } = reader(file);
    expect((await videoCreationTime(read, file.length))?.toISOString()).toBe('2026-09-12T20:30:00.000Z');
  });

  it('reads moov at the end without loading the video data', async () => {
    const mdat = box('mdat', new Uint8Array(50000));
    const file = concat(box('ftyp', new Uint8Array(12)), mdat, box('moov', concat(box('trak', new Uint8Array(4)), mvhd(t))));
    const { read, calls } = reader(file);
    expect((await videoCreationTime(read, file.length))?.toISOString()).toBe('2026-09-12T20:30:00.000Z');
    expect(calls.every(([s, e]) => e - s < 50000)).toBe(true);
  });

  it('reads version 1 (64-bit) headers', async () => {
    const file = concat(box('ftyp', new Uint8Array(12)), box('moov', mvhd(t, 1)));
    expect((await videoCreationTime(reader(file).read, file.length))?.toISOString()).toBe('2026-09-12T20:30:00.000Z');
  });

  it('returns null when creation_time is not set', async () => {
    const file = concat(box('ftyp', new Uint8Array(12)), box('moov', mvhd(-2082844800)));
    expect(await videoCreationTime(reader(file).read, file.length)).toBeNull();
  });

  it('returns null for a file with no moov', async () => {
    const file = concat(box('ftyp', new Uint8Array(12)), box('mdat', new Uint8Array(10)));
    expect(await videoCreationTime(reader(file).read, file.length)).toBeNull();
  });

  it('stops on a broken box size instead of looping', async () => {
    const file = new Uint8Array(32); // all zeros: size 0 means "to end", type is not moov
    new DataView(file.buffer).setUint32(0, 4); // size smaller than its own header
    expect(await videoCreationTime(reader(file).read, file.length)).toBeNull();
  });
});
