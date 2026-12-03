// Reel preview with music: the finished Reel video plus our stored copy of the chosen track, as ONE MP4.
// The final Reel (reels/<id>.mp4, the file that is posted) is never touched. The preview is a separate file, reels/<id>-preview.mp4.
// The video stream is copied (no re-encode, cuts stay on the exact frames); only the sound is encoded.
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { Ffmpeg } from './playback.js';
import type { Deps } from './routes/variants.js';

export const reelPreviewKey = (id: string) => `reels/${id}-preview.mp4`;
/** Our copy of a Meta track preview. One per track id, written by the Publisher (same key there), deleted with the last Reel that uses it. */
export const audioCopyKey = (audioId: string) => `audio/${audioId}`;

/** A track preview is about 1 MB. Anything past this is not one. */
export const MAX_TRACK_BYTES = 25_000_000;
export const FADE_OUT_MS = 500;

export interface PreviewOptions {
  /** Reel length in ms: the sound is cut to it. */
  durationMs: number;
  /** Where the Reel starts inside the track (the plan's audio offset). 0 = the song starts with the Reel. Negative = the song starts later. */
  offsetMs?: number;
}

const sec = (ms: number) => (ms / 1000).toFixed(3);

/** ffmpeg arguments: video copied from `video`, sound from `audio`, cut to the Reel length with a short fade out. */
export function previewArgs(video: string, audio: string, out: string, o: PreviewOptions): string[] {
  const offset = Math.round(o.offsetMs ?? 0);
  const fade = Math.min(FADE_OUT_MS, Math.floor(o.durationMs / 2));
  const filters = [];
  if (offset < 0) filters.push(`adelay=${-offset}:all=1`);
  filters.push(`afade=t=out:st=${sec(o.durationMs - fade)}:d=${sec(fade)}`);
  const args = ['-hide_banner', '-nostdin', '-y', '-i', video];
  if (offset > 0) args.push('-ss', sec(offset));
  args.push('-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-af', filters.join(','));
  args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-t', sec(o.durationMs), '-movflags', '+faststart', '-map_metadata:g', '-1', out);
  return args;
}

type PreviewDeps = Pick<Deps, 's3' | 'bucket'> & { ffmpeg: Ffmpeg };

/** True for the answers S3 gives for a missing key. Without s3:ListBucket a missing key reads as 403 (shortcut shared with the Publisher). */
export const isMissing = (err: any) => ['NoSuchKey', 'NotFound', 'AccessDenied'].includes(err?.name) || [403, 404].includes(err?.$metadata?.httpStatusCode);

/**
 * Makes and stores the preview of one finished Reel. Returns 'no_audio' when the Reel has no track or we hold no copy of it
 * (nothing is stored then). Other failures throw: the caller decides whether that may lose the Reel (it must not).
 */
export async function makePreview(d: PreviewDeps, audioId: string | null, videoPath: string, dir: string, reelId: string, o: PreviewOptions): Promise<'made' | 'no_audio'> {
  if (!audioId) return 'no_audio';
  const audioPath = join(dir, 'track');
  try {
    const got = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: audioCopyKey(audioId) }));
    if ((got.ContentLength ?? 0) > MAX_TRACK_BYTES) throw new Error('The stored track is too large');
    await pipeline(got.Body as NodeJS.ReadableStream, createWriteStream(audioPath));
  } catch (err) {
    if (isMissing(err)) return 'no_audio';
    throw err;
  }
  const out = join(dir, 'preview.mp4');
  await d.ffmpeg(previewArgs(videoPath, audioPath, out, o));
  const report = await d.ffmpeg(['-hide_banner', '-nostdin', '-i', out], true);
  if (!/Video: h264/.test(report) || !/Audio: aac/.test(report)) throw new Error('The preview file has no video or no sound');
  const size = (await stat(out)).size;
  await d.s3.send(new PutObjectCommand({ Bucket: d.bucket, Key: reelPreviewKey(reelId), Body: createReadStream(out), ContentLength: size, ContentType: 'video/mp4' }));
  return 'made';
}
