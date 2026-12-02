// Reel input checks: the request shape and a cheap look at the MP4 (never a full download).
import { imageUrlProblem } from './image.js';
import type { FetchFn, ReelAudio } from './graph.js';

export class ReelError extends Error {}

export interface ReelInput {
  renderId: string;
  videoUrl: string;
  storageKey: string;
  audio?: ReelAudio & { offsetMs: number };
  shareToFeed: boolean;
  coverMs?: number;
  isAiGenerated: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Studio layout: reels/<render_id>.mp4
export const REEL_KEY = /^reels\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/i;
// Same shape the beat analyzer accepts. shortcut: the real Meta audio id format was only seen as numeric strings.
export const AUDIO_ID = /^[0-9]{1,32}$/;
const MAX_REEL_BYTES = 250 * 1024 * 1024;

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(Math.round(n), lo), hi);

/** Checks body.reel. `bad` throws the caller's validation error. */
export function parseReel(r: any, bad: (m: string) => never): ReelInput {
  if (!r || typeof r !== 'object') bad('reel is required when kind is reel');
  if (typeof r.render_id !== 'string' || !UUID.test(r.render_id)) bad('reel.render_id must be a UUID');
  if (typeof r.video_url !== 'string') bad('reel.video_url is required');
  if (typeof r.storage_key !== 'string' || !REEL_KEY.test(r.storage_key)) bad('reel.storage_key must look like reels/<render_id>.mp4');
  if (r.storage_key.toLowerCase() !== `reels/${r.render_id.toLowerCase()}.mp4`) bad('reel.storage_key must belong to reel.render_id');
  let audio: ReelInput['audio'];
  if (r.audio !== undefined && r.audio !== null) {
    const a = r.audio;
    if (typeof a !== 'object') bad('reel.audio must be an object');
    if (typeof a.audio_id !== 'string' || !AUDIO_ID.test(a.audio_id)) bad('reel.audio.audio_id must be a numeric Meta audio id');
    const vol = (v: unknown, name: string, dflt: number) => {
      if (v === undefined) return dflt;
      if (typeof v !== 'number' || !Number.isFinite(v)) bad(`reel.audio.${name} must be a number`);
      return clamp(v as number, 1, 100); // Meta takes 1 to 100
    };
    const off = a.offset_ms === undefined ? 0 : a.offset_ms;
    if (typeof off !== 'number' || !Number.isInteger(off) || off < -2000 || off > 30000) bad('reel.audio.offset_ms must be an integer from -2000 to 30000');
    audio = { audioId: a.audio_id, audioVolume: vol(a.audio_volume, 'audio_volume', 50), videoVolume: vol(a.video_volume, 'video_volume', 50), offsetMs: off };
  }
  if (r.share_to_feed !== undefined && typeof r.share_to_feed !== 'boolean') bad('reel.share_to_feed must be true or false');
  if (r.is_ai_generated !== undefined && typeof r.is_ai_generated !== 'boolean') bad('reel.is_ai_generated must be true or false');
  if (r.cover_ms !== undefined && (typeof r.cover_ms !== 'number' || !Number.isInteger(r.cover_ms) || r.cover_ms < 0 || r.cover_ms > 90_000)) {
    bad('reel.cover_ms must be an integer from 0 to 90000');
  }
  return {
    renderId: r.render_id,
    videoUrl: r.video_url,
    storageKey: r.storage_key,
    audio,
    shareToFeed: r.share_to_feed ?? true,
    coverMs: r.cover_ms,
    isAiGenerated: r.is_ai_generated ?? false,
  };
}

/**
 * Looks at the first 1 KB of the MP4 with a Range request (a presigned GET link does not work for HEAD).
 * Needs HTTP 206, video/mp4, an ftyp box and a total size under 250 MB. Never follows a redirect.
 * The video must come from our own bucket at exactly reels/<render_id>.mp4 (same rules as library images).
 */
export async function inspectReel(
  fetchFn: FetchFn,
  url: string,
  opts: { bucket: string | undefined; storageKey: string }
): Promise<{ totalBytes: number }> {
  const problem = imageUrlProblem(url, opts.bucket, opts.storageKey);
  if (problem) throw new ReelError(problem.replace(/^Image URL is not the library image for this variant$/, 'Video URL is not the Reel file for this render').replace(/^Image/, 'Video'));
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { Range: 'bytes=0-1023' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new ReelError('Video URL could not be fetched');
  }
  if (res.status >= 300 && res.status < 400) throw new ReelError('Video URL redirects. Redirects are not followed.');
  if (res.status !== 206) {
    await res.body?.cancel().catch(() => {});
    throw new ReelError(`Video URL answered HTTP ${res.status}. It must open without login and accept a Range request (206).`);
  }
  if (!/^video\/mp4\b/i.test(res.headers.get('content-type') ?? '')) {
    await res.body?.cancel().catch(() => {});
    throw new ReelError(`Video must be video/mp4, got ${res.headers.get('content-type') ?? 'nothing'}`);
  }
  const m = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '');
  const total = m ? Number(m[1]) : NaN;
  if (!Number.isFinite(total) || total <= 0) {
    await res.body?.cancel().catch(() => {});
    throw new ReelError('Video URL did not say how big the file is');
  }
  if (total > MAX_REEL_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new ReelError('Video is larger than 250 MB');
  }
  // Read only what is needed: the first chunk. Cancel the rest.
  const reader = res.body?.getReader();
  if (!reader) throw new ReelError('Video URL sent no data');
  const first = await reader.read();
  await reader.cancel().catch(() => {});
  const head = first.value ?? new Uint8Array();
  if (head.length < 12 || String.fromCharCode(head[4], head[5], head[6], head[7]) !== 'ftyp') {
    throw new ReelError('Video is not an MP4 file (no ftyp box)');
  }
  return { totalBytes: total };
}
