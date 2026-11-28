const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Accepted media types and the largest file allowed for each (see SPEC.md). */
export const ALLOWED_TYPES: Record<string, { kind: 'image' | 'video'; maxBytes: number }> = {
  'image/jpeg': { kind: 'image', maxBytes: 50 * MB },
  'image/png': { kind: 'image', maxBytes: 50 * MB },
  'image/webp': { kind: 'image', maxBytes: 50 * MB },
  'image/heic': { kind: 'image', maxBytes: 50 * MB },
  'image/heif': { kind: 'image', maxBytes: 50 * MB },
  'video/mp4': { kind: 'video', maxBytes: 2 * GB },
  'video/quicktime': { kind: 'video', maxBytes: 2 * GB },
  'video/x-msvideo': { kind: 'video', maxBytes: 2 * GB },
};

export const MAX_FILES_PER_SESSION = 20;

export type ValidationResult =
  | { ok: true }
  | { ok: false; status: 400 | 413 | 415; code: string; message: string };

export function validateFile(mimeType: unknown, sizeBytes: unknown): ValidationResult {
  if (typeof mimeType !== 'string' || !(mimeType.toLowerCase() in ALLOWED_TYPES)) {
    return { ok: false, status: 415, code: 'UNSUPPORTED_TYPE', message: 'Only photos (JPEG, PNG, HEIC, WebP) and videos (MP4, MOV, AVI) are accepted' };
  }
  if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'size_bytes must be a positive integer' };
  }
  const { kind, maxBytes } = ALLOWED_TYPES[mimeType.toLowerCase()];
  if (sizeBytes > maxBytes) {
    const limit = kind === 'image' ? '50 MB' : '2 GB';
    return { ok: false, status: 413, code: 'FILE_TOO_LARGE', message: `${kind === 'image' ? 'Photos' : 'Videos'} can be up to ${limit}` };
  }
  return { ok: true };
}

/** Make a user-supplied filename safe to put in an S3 key. */
export function safeFileName(name: unknown): string {
  const raw = typeof name === 'string' ? name : '';
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(-100);
  return cleaned || 'upload';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}
