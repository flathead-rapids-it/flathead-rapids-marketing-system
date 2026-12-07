// Small pictures so the uploader can see what went up. Made from the local file only: nothing is read back
// from storage, and no signed link reaches the page. Each picture is a ~112 px JPEG data URL (a few KB), so
// 500 files cost a couple of MB. Full-size decodes happen one or two at a time, never all at once.
const THUMB_PX = 112;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // bigger photos get a file-type tile instead of a risky decode
const VIDEO_WAIT_MS = 8000;

export type ThumbKind = 'image' | 'video' | 'none';

/** What we try to draw. Browsers that cannot decode a type (HEIC outside Safari) fall back to a tile at draw time. */
export function thumbKind(mimeType: string, size: number): ThumbKind {
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('image/') && size <= MAX_IMAGE_BYTES) return 'image';
  return 'none';
}

/** Short label for the tile shown when no picture can be made, e.g. "HEIC" or "MOV". */
export function tileLabel(name: string, mimeType: string): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : '';
  if (ext && ext.length <= 5) return ext;
  return mimeType.startsWith('video/') ? 'VIDEO' : 'PHOTO';
}

function toDataUrl(source: CanvasImageSource, w: number, h: number): string {
  const scale = Math.min(1, THUMB_PX / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.6);
}

/** A small JPEG data URL, or undefined when the browser cannot downscale. Never throws. */
export async function makeThumbnail(file: File): Promise<string | undefined> {
  try {
    const bitmap = await createImageBitmap(file, { resizeWidth: THUMB_PX, resizeQuality: 'low' });
    try {
      return toDataUrl(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  } catch {
    return undefined;
  }
}

const waitFor = (v: HTMLVideoElement, ok: string) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('timeout')), VIDEO_WAIT_MS);
    const done = (err?: Error) => {
      clearTimeout(timer);
      v.removeEventListener(ok, onOk);
      v.removeEventListener('error', onErr);
      err ? reject(err) : resolve();
    };
    const onOk = () => done();
    const onErr = () => done(new Error('decode'));
    v.addEventListener(ok, onOk);
    v.addEventListener('error', onErr);
  });

/** One frame from near the start of a video, or undefined when the browser cannot decode it. Never throws. */
export async function makePoster(file: File): Promise<string | undefined> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = url;
    await waitFor(video, 'loadeddata');
    if (!video.videoWidth) return undefined;
    const seek = waitFor(video, 'seeked');
    video.currentTime = Math.min(0.1, (video.duration || 0.2) / 2);
    await seek;
    return toDataUrl(video, video.videoWidth, video.videoHeight);
  } catch {
    return undefined;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url); // always released, success or not
  }
}

/** Draws one file's picture by kind. Never throws. */
export const makePreview = (file: File, mimeType: string): Promise<string | undefined> =>
  thumbKind(mimeType, file.size) === 'video' ? makePoster(file) : thumbKind(mimeType, file.size) === 'image' ? makeThumbnail(file) : Promise.resolve(undefined);

/** Runs jobs a few at a time, in order. A 500-file batch never decodes 500 photos at once. */
export function createThumbQueue(make: (file: File, mimeType: string) => Promise<string | undefined>, concurrency = 2) {
  const waiting: Array<() => Promise<void>> = [];
  let running = 0;
  const pump = () => {
    while (running < concurrency && waiting.length > 0) {
      running++;
      void waiting.shift()!().finally(() => {
        running--;
        pump();
      });
    }
  };
  return {
    add(file: File, mimeType: string, onDone: (url: string) => void) {
      if (thumbKind(mimeType, file.size) === 'none') return;
      waiting.push(async () => {
        const url = await make(file, mimeType).catch(() => undefined);
        if (url) onDone(url);
      });
      pump();
    },
  };
}
