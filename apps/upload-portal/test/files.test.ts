import { checkFile, formatBytes, isPhoneUserAgent, describeFile, mayBeReducedCopy, resolveMimeType, MAX_FILES_PER_SESSION } from '../lib/files';

const MB = 1024 * 1024;
const GB = 1024 * MB;

describe('resolveMimeType', () => {
  it('keeps a supported type the browser reports', () => {
    expect(resolveMimeType('a.jpg', 'image/jpeg')).toBe('image/jpeg');
  });

  it('lowercases the reported type', () => {
    expect(resolveMimeType('a.jpg', 'IMAGE/JPEG')).toBe('image/jpeg');
  });

  it.each([
    ['IMG_0001.HEIC', 'image/heic'],
    ['clip.mov', 'video/quicktime'],
    ['clip.MP4', 'video/mp4'],
    ['photo.jpeg', 'image/jpeg'],
    ['old.avi', 'video/x-msvideo'],
  ])('infers %s from its extension when the browser gives no type', (name, expected) => {
    expect(resolveMimeType(name, '')).toBe(expected);
  });

  it('returns the reported type when the extension is unknown', () => {
    expect(resolveMimeType('notes.pdf', 'application/pdf')).toBe('application/pdf');
  });

  it('handles names with no extension', () => {
    expect(resolveMimeType('README', '')).toBe('');
  });
});

describe('checkFile', () => {
  it('accepts a normal photo', () => {
    expect(checkFile('a.jpg', 'image/jpeg', 3 * MB)).toEqual({ ok: true, mimeType: 'image/jpeg' });
  });

  it('accepts a HEIC photo that arrives with no type', () => {
    expect(checkFile('IMG_1.heic', '', 4 * MB)).toEqual({ ok: true, mimeType: 'image/heic' });
  });

  it('rejects documents and other non-media', () => {
    expect(checkFile('doc.pdf', 'application/pdf', 1000)).toEqual({ ok: false, message: 'Only photos and videos can be sent.' });
    expect(checkFile('logo.svg', 'image/svg+xml', 1000)).toMatchObject({ ok: false });
  });

  it('rejects an empty file', () => {
    expect(checkFile('a.jpg', 'image/jpeg', 0)).toEqual({ ok: false, message: 'This file is empty.' });
  });

  it('enforces 50 MB for photos exactly at the boundary', () => {
    expect(checkFile('a.jpg', 'image/jpeg', 50 * MB).ok).toBe(true);
    expect(checkFile('a.jpg', 'image/jpeg', 50 * MB + 1)).toEqual({ ok: false, message: 'Photos can be up to 50 MB.' });
  });

  it('enforces 2 GB for videos exactly at the boundary', () => {
    expect(checkFile('a.mp4', 'video/mp4', 2 * GB).ok).toBe(true);
    expect(checkFile('a.mp4', 'video/mp4', 2 * GB + 1)).toEqual({ ok: false, message: 'Videos can be up to 2 GB.' });
  });

  it('lets a video be larger than a photo could be', () => {
    expect(checkFile('a.mov', '', 500 * MB).ok).toBe(true);
  });
});

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [2048, '2 KB'],
    [5.5 * MB, '5.5 MB'],
    [1.5 * GB, '1.5 GB'],
  ])('%p -> %s', (n, expected) => expect(formatBytes(n)).toBe(expected));
});

it('matches the server limit of 20 files per session', () => {
  expect(MAX_FILES_PER_SESSION).toBe(20);
});

describe('isPhoneUserAgent', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', true],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile', true],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', false],
    ['', false],
  ])('%s -> %s', (ua, expected) => {
    expect(isPhoneUserAgent(ua)).toBe(expected);
  });
});

describe('describeFile', () => {
  it('shows type and size', () => {
    expect(describeFile('image/jpeg', 3.2 * MB)).toBe('JPEG 3.2 MB');
    expect(describeFile('video/quicktime', 1.5 * GB)).toBe('MOV 1.5 GB');
  });
  it('shows only the size for an unknown type', () => {
    expect(describeFile('application/pdf', 2048)).toBe('2 KB');
  });
});

describe('mayBeReducedCopy', () => {
  it('flags a photo under 300 KB', () => {
    expect(mayBeReducedCopy('a.jpg', 'image/jpeg', 299 * 1024)).toBe(true);
  });
  it('does not flag a larger photo', () => {
    expect(mayBeReducedCopy('a.jpg', 'image/jpeg', 300 * 1024)).toBe(false);
  });
  it.each(['IMG-WA0012.jpg', 'WhatsApp Image 2026-12-01.jpeg', 'whatsapp image.jpg'])('flags the name %s', (name) => {
    expect(mayBeReducedCopy(name, 'image/jpeg', 5 * MB)).toBe(true);
  });
  it('never flags a small video', () => {
    expect(mayBeReducedCopy('IMG-WA1.mp4', 'video/mp4', 100 * 1024)).toBe(false);
  });
});
