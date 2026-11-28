import { validateFile, safeFileName, isUuid, MAX_FILES_PER_SESSION } from '../src/validation';

const MB = 1024 * 1024;
const GB = 1024 * MB;

describe('validateFile', () => {
  it.each(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'video/mp4', 'video/quicktime', 'video/x-msvideo'])(
    'accepts %s',
    (type) => expect(validateFile(type, 1000)).toEqual({ ok: true })
  );

  it('is case-insensitive on the type', () => {
    expect(validateFile('IMAGE/JPEG', 1000)).toEqual({ ok: true });
  });

  it.each(['application/pdf', 'text/html', 'image/svg+xml', 'application/x-msdownload', '', undefined, null, 42])(
    'rejects unsupported type %p with 415',
    (type) => expect(validateFile(type, 1000)).toMatchObject({ ok: false, status: 415, code: 'UNSUPPORTED_TYPE' })
  );

  it('accepts a photo at exactly 50 MB and rejects one byte over', () => {
    expect(validateFile('image/jpeg', 50 * MB)).toEqual({ ok: true });
    expect(validateFile('image/jpeg', 50 * MB + 1)).toMatchObject({ ok: false, status: 413, code: 'FILE_TOO_LARGE' });
  });

  it('accepts a video at exactly 2 GB and rejects one byte over', () => {
    expect(validateFile('video/mp4', 2 * GB)).toEqual({ ok: true });
    expect(validateFile('video/mp4', 2 * GB + 1)).toMatchObject({ ok: false, status: 413 });
  });

  it('allows a video size that would be too large for a photo', () => {
    expect(validateFile('video/mp4', 500 * MB)).toEqual({ ok: true });
    expect(validateFile('image/jpeg', 500 * MB)).toMatchObject({ ok: false, status: 413 });
  });

  it.each([0, -5, 1.5, NaN, Infinity, '1000', null, undefined])('rejects invalid size %p with 400', (size) => {
    expect(validateFile('image/jpeg', size)).toMatchObject({ ok: false, status: 400, code: 'BAD_REQUEST' });
  });
});

describe('safeFileName', () => {
  it('keeps ordinary names', () => expect(safeFileName('goal-2026_final.JPG')).toBe('goal-2026_final.JPG'));

  it('strips directory parts (path traversal)', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\Users\\me\\photo.png')).toBe('photo.png');
  });

  it('replaces spaces and unusual characters', () => {
    expect(safeFileName('Game Day (1)!.jpg')).toBe('Game_Day__1__.jpg');
  });

  it('removes leading dots so the key is not a hidden file', () => expect(safeFileName('...secret.jpg')).toBe('secret.jpg'));

  it('keeps the end of a very long name, so the extension survives', () => {
    const out = safeFileName('a'.repeat(300) + '.mp4');
    expect(out.length).toBe(100);
    expect(out.endsWith('.mp4')).toBe(true);
  });

  it.each([undefined, null, 42, '', '///', '...'])('falls back to "upload" for %p', (v) => expect(safeFileName(v)).toBe('upload'));
});

describe('isUuid', () => {
  it('accepts a UUID', () => expect(isUuid('3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f')).toBe(true));
  it.each(['', 'abc', '3f2b8c1e5d4a4e9b9c7a1a2b3c4d5e6f', "1' OR '1'='1", undefined, null, 5])('rejects %p', (v) => expect(isUuid(v)).toBe(false));
});

it('limits a session to 20 files', () => expect(MAX_FILES_PER_SESSION).toBe(20));
