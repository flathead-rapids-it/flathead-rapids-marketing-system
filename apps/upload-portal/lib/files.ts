// Client-side checks so people get instant feedback. The server enforces the
// same limits (services/02-media-ingest/src/validation.ts); keep them in sync.

const MB = 1024 * 1024;
const GB = 1024 * MB;

const LIMITS: Record<string, { kind: 'image' | 'video'; maxBytes: number }> = {
  'image/jpeg': { kind: 'image', maxBytes: 50 * MB },
  'image/png': { kind: 'image', maxBytes: 50 * MB },
  'image/webp': { kind: 'image', maxBytes: 50 * MB },
  'image/heic': { kind: 'image', maxBytes: 50 * MB },
  'image/heif': { kind: 'image', maxBytes: 50 * MB },
  'video/mp4': { kind: 'video', maxBytes: 2 * GB },
  'video/quicktime': { kind: 'video', maxBytes: 2 * GB },
  'video/x-msvideo': { kind: 'video', maxBytes: 2 * GB },
};

// Some phones and browsers hand over HEIC and MOV files with an empty type.
const EXTENSION_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
};

export const MAX_FILES_PER_SESSION = 20;

/** The file's media type, falling back to its extension when the browser gives none. */
export function resolveMimeType(name: string, reportedType: string): string {
  const type = reportedType.toLowerCase();
  if (type in LIMITS) return type;
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return EXTENSION_TYPES[ext] ?? type;
}

export type FileCheck = { ok: true; mimeType: string } | { ok: false; message: string };

export function checkFile(name: string, reportedType: string, sizeBytes: number): FileCheck {
  const mimeType = resolveMimeType(name, reportedType);
  const limit = LIMITS[mimeType];
  if (!limit) return { ok: false, message: 'Only photos and videos can be sent.' };
  if (sizeBytes <= 0) return { ok: false, message: 'This file is empty.' };
  if (sizeBytes > limit.maxBytes) {
    return { ok: false, message: `${limit.kind === 'image' ? 'Photos' : 'Videos'} can be up to ${limit.kind === 'image' ? '50 MB' : '2 GB'}.` };
  }
  return { ok: true, mimeType };
}

/** True for iPhone, iPad and Android browsers (used only to open the tips card). */
export function isPhoneUserAgent(ua: string): boolean {
  return /iPhone|iPad|iPod|Android/i.test(ua);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < GB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / GB).toFixed(1)} GB`;
}
