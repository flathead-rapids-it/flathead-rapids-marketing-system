// Reel builder rules as plain data: lengths, limits, the render request, the plan request. No React.

import type { AudioTrack, BeatGridData, BeatsAnswer, ReelPlan, ReelRender, ReelSpec } from './api';
import { clipTimes, type BeatClip, type Snap } from './beat-grid';

// Limits of the render API (services/06-asset-studio openapi, ReelRequest).
export const MIN_REEL_MS = 3000;
export const MAX_REEL_MS = 90_000;
export const MIN_PHOTOS = 3;
export const MAX_PHOTOS = 12;
export const MIN_PHOTO_MS = 2000;
export const MAX_PHOTO_MS = 8000;
export const MAX_FADE_MS = 1000;
export const DEFAULT_PHOTO_MS = 3000;
export const DEFAULT_FADE_MS = 500;
export const MIN_CROP_W = 360;

export type Motion = 'still' | 'zoom_in' | 'zoom_out' | 'pan';
export const MOTION_LABEL: Record<Motion, string> = { still: 'Still', zoom_in: 'Slow zoom in', zoom_out: 'Slow zoom out', pan: 'Pan' };
export type Style = 'calm' | 'punchy' | 'hype';
export const STYLE_LABEL: Record<Style, string> = { calm: 'Calm', punchy: 'Punchy', hype: 'Hype' };

/** Meta clamps both volumes to 1-100 (Publisher openapi). */
export const clampVolume = (n: number) => Math.min(100, Math.max(1, Math.round(Number.isFinite(n) ? n : 50)));

/** 185000 -> "3:05". */
export const trackLength = (ms: number | null | undefined) => (ms == null ? '' : `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`);

export const trackLabel = (t: Pick<AudioTrack, 'title' | 'artist'>) => [t.title ?? 'Untitled', t.artist].filter(Boolean).join(' · ');

// ---- lengths ----
/** Length of a slideshow: every photo's time, minus one fade overlap per cut. */
export function slideshowTotalMs(photoMs: number[], fadeMs: number): number {
  if (!photoMs.length) return 0;
  return photoMs.reduce((a, b) => a + b, 0) - (photoMs.length - 1) * fadeMs;
}

/** Plain sentences for everything the render API would refuse. Empty when the slideshow may be rendered. */
export function slideshowProblems(photoMs: number[], fadeMs: number): string[] {
  const out: string[] = [];
  if (photoMs.length < MIN_PHOTOS) out.push(`Pick at least ${MIN_PHOTOS} photos.`);
  if (photoMs.length > MAX_PHOTOS) out.push(`Use at most ${MAX_PHOTOS} photos.`);
  photoMs.forEach((ms, i) => {
    if (ms < MIN_PHOTO_MS) out.push(`Photo ${i + 1} is ${(ms / 1000).toFixed(1)} s. Rendering needs at least ${MIN_PHOTO_MS / 1000} s per photo.`);
    else if (ms > MAX_PHOTO_MS) out.push(`Photo ${i + 1} is ${(ms / 1000).toFixed(1)} s. Rendering allows at most ${MAX_PHOTO_MS / 1000} s per photo.`);
  });
  const total = slideshowTotalMs(photoMs, fadeMs);
  if (photoMs.length && total < MIN_REEL_MS) out.push(`The Reel is ${(total / 1000).toFixed(1)} s. It must be at least ${MIN_REEL_MS / 1000} s.`);
  if (total > MAX_REEL_MS) out.push(`The Reel is ${(total / 1000).toFixed(1)} s. It must be at most ${MAX_REEL_MS / 1000} s.`);
  return out;
}

/** True when the total is outside 3 to 90 s (shown in red). */
export const totalOutOfRange = (ms: number) => ms < MIN_REEL_MS || ms > MAX_REEL_MS;

/**
 * Photo times for the render API from clips on the beat grid. Clip i must start where the plan says,
 * and a fade overlaps the next clip, so every photo but the last gets one fade extra.
 */
export function beatClipsToPhotoMs(clips: BeatClip[], beatsMs: number[], offsetMs: number, fadeMs: number): number[] {
  const t = clipTimes(clips, beatsMs, offsetMs);
  return t.map((x, i) => x.endMs - x.startMs + (i < t.length - 1 ? fadeMs : 0));
}

export type Photo = { assetId: string; variantId: string; name: string; thumbUrl: string | null };

export function slideshowSpec(photos: Photo[], photoMs: number[], motion: Motion, fadeMs: number): ReelSpec {
  return { kind: 'slideshow', spec: { photos: photos.map((p, i) => ({ variant_id: p.variantId, ms: Math.round(photoMs[i]) })), motion, fade_ms: fadeMs } };
}

// ---- video ----
/** A 9:16 box centred on the upright picture, whole pixels, even width. Null when it would be under 360 wide. */
export function centeredCrop(w: number, h: number): { x: number; y: number; w: number; h: number } | null {
  if (!(w > 0) || !(h > 0)) return null;
  let cw: number;
  let ch: number;
  if (w * 16 > h * 9) {
    ch = Math.floor(h);
    cw = Math.floor((ch * 9) / 16);
  } else {
    cw = Math.floor(w);
    ch = Math.floor((cw * 16) / 9);
  }
  cw -= cw % 2;
  ch = Math.min(Math.floor(h), Math.round((cw * 16) / 9));
  if (cw < MIN_CROP_W) return null;
  return { x: Math.floor((w - cw) / 2), y: Math.floor((h - ch) / 2), w: cw, h: ch };
}

export function videoProblems(startMs: number, endMs: number, durationMs: number | null): string[] {
  const out: string[] = [];
  const len = endMs - startMs;
  if (startMs < 0 || endMs <= startMs) out.push('The end must be after the start.');
  else if (len < MIN_REEL_MS) out.push(`The clip is ${(len / 1000).toFixed(1)} s. It must be at least ${MIN_REEL_MS / 1000} s.`);
  else if (len > MAX_REEL_MS) out.push(`The clip is ${(len / 1000).toFixed(1)} s. It must be at most ${MAX_REEL_MS / 1000} s.`);
  if (durationMs != null && endMs > durationMs + 50) out.push('The end is after the video ends.');
  return out;
}

export function videoSpec(assetId: string, startMs: number, endMs: number, crop: { x: number; y: number; w: number; h: number }): ReelSpec {
  return { kind: 'video', spec: { asset_id: assetId, start_ms: Math.round(startMs), end_ms: Math.round(endMs), crop } };
}

// ---- beat plan ----
const PLAN_SNAP = { '1': '1_beat', '2': '2_beats', '4': '4_beats', bar: 'bar', custom: 'auto' } as const;

/** reel-plan-request/1 for photos. The wave data is left out; the planner does not read it. */
export function planRequest(grid: BeatGridData, variantIds: string[], style: Style, snap: Snap, offsetMs: number, targetMs?: number) {
  const { wave: _wave, ...slim } = grid;
  void _wave;
  return {
    schema: 'reel-plan-request/1' as const,
    kind: 'slideshow' as const,
    grid: slim,
    audio_offset_ms: offsetMs,
    style,
    snap: { unit: PLAN_SNAP[snap.unit] },
    ...(targetMs ? { length: { target_ms: targetMs } } : {}),
    photos: variantIds.map((id) => ({ id })),
    allow_reuse: false,
    emphasize_drops: true,
  };
}

/** Plan clips as editable beat clips. Photo ids that are not in `ids` are dropped. */
export function planToClips(plan: Pick<ReelPlan, 'clips'>, ids: string[]): BeatClip[] {
  return plan.clips.filter((c) => c.photo_id && ids.includes(c.photo_id)).map((c) => ({ photoId: c.photo_id as string, startBeat: c.start_beat_idx, lenBeats: c.length_beats }));
}

/** Even clips of `beats` beats each, from the first stable beat. Used when the planner is not reachable. */
export function evenClips(ids: string[], beats: number, firstBeat: number): BeatClip[] {
  return ids.map((photoId, i) => ({ photoId, startBeat: firstBeat + i * beats, lenBeats: beats }));
}

// ---- polling ----
export const BEATS_POLL_MS = 2000;
export const BEATS_GIVE_UP_MS = 90_000;
export const RENDER_POLL_MS = 2000;
export const RENDER_GIVE_UP_MS = 15 * 60_000;

/** What to do after an answer from GET /audio/:id/beats. */
export function beatsStep(a: BeatsAnswer, elapsedMs: number): 'ready' | 'failed' | 'wait' | 'timeout' {
  if (a.status === 'ready') return 'ready';
  if (a.status === 'failed') return 'failed';
  return elapsedMs >= BEATS_GIVE_UP_MS ? 'timeout' : 'wait';
}

export function renderText(r: Pick<ReelRender, 'status' | 'error'> | null): string {
  if (!r) return '';
  switch (r.status) {
    case 'pending':
      return 'Waiting to start…';
    case 'processing':
      return 'Making your Reel…';
    case 'complete':
      return 'Your Reel is ready.';
    default:
      return r.error ?? 'The Reel could not be made.';
  }
}

/** Short form of a render id for display. */
export const shortId = (id: string) => id.slice(0, 8);

/** One line to paste into a message. Only ids, status, time and our own error text: no token, no link. */
export function copyErrorText(r: Pick<ReelRender, 'id' | 'status' | 'created_at' | 'error'>): string {
  const when = new Date(r.created_at);
  const utc = Number.isNaN(when.getTime()) ? r.created_at : when.toISOString().slice(0, 19).replace('T', ' ');
  return `render ${r.id} | ${r.status} | ${utc} UTC | ${(r.error ?? 'no error text').replace(/\s+/g, ' ').trim()}`;
}

export const renderDone = (r: Pick<ReelRender, 'status'>) => r.status === 'complete' || r.status === 'failed';

/** Where the music should be when the video is at `videoSec`. Offset is how far into the preview file Reel time 0 sits. */
export const audioTimeFor = (videoSec: number, offsetMs: number) => Math.max(0, videoSec + offsetMs / 1000);

/** The song may be this far from the video before it is moved (seconds). Smaller moves are not audible, and each move is a seek. */
export const RESYNC_LIMIT_SEC = 0.12;
/** After a move the song is left alone for this long (ms), so a slow seek is not answered by another seek. */
export const RESYNC_COOLDOWN_MS = 500;

/** True when the audio has drifted more than 120 ms from the video. */
export const needsResync = (audioSec: number, videoSec: number, offsetMs: number) => Math.abs(audioSec - audioTimeFor(videoSec, offsetMs)) > RESYNC_LIMIT_SEC;

/** How far the song is ahead (+) or behind (-) the video, in whole ms. */
export const driftMs = (audioSec: number, videoSec: number, offsetMs: number) => Math.round((audioSec - audioTimeFor(videoSec, offsetMs)) * 1000);

/** Within 40 ms nobody hears it; up to 120 ms the player leaves it alone; past that it moves the song. */
export const driftLevel = (ms: number): 'good' | 'ok' | 'off' => (Math.abs(ms) <= 40 ? 'good' : Math.abs(ms) <= RESYNC_LIMIT_SEC * 1000 ? 'ok' : 'off');
export const driftText = (ms: number) => `${ms > 0 ? '+' : ''}${ms} ms`;

/**
 * Where to move the song to, or null to leave it. Never while it is seeking or has no data yet,
 * never within the cool-down after the last move, and only past the drift limit.
 */
export function resyncTarget(s: { audioSec: number; videoSec: number; offsetMs: number; busy: boolean; lastSeekAt: number; now: number }): number | null {
  if (s.busy || s.now - s.lastSeekAt < RESYNC_COOLDOWN_MS) return null;
  return needsResync(s.audioSec, s.videoSec, s.offsetMs) ? audioTimeFor(s.videoSec, s.offsetMs) : null;
}

/** Fade between photos: 500 ms, but never more than half a beat (the plan engine's own rule). Without a beat length, 500. */
export const defaultFadeMs = (beatMs: number | null | undefined) => (beatMs && beatMs > 0 ? Math.round(Math.min(DEFAULT_FADE_MS, beatMs * 0.5)) : DEFAULT_FADE_MS);

/** Median gap between beats in ms, or null with fewer than 2 beats. */
export function medianBeatMs(beatsMs: number[]): number | null {
  if (beatsMs.length < 2) return null;
  const gaps = beatsMs.slice(1).map((b, i) => b - beatsMs[i]).sort((x, y) => x - y);
  return gaps[Math.floor(gaps.length / 2)];
}

/** The music-search error in plain words. */
export function audioErrorText(status: number | undefined, fallback: string): string {
  if (status === 502) return 'Instagram did not answer the music search. You can go on without music.';
  if (status === 503) return 'Music search is not turned on yet. You can go on without music.';
  return fallback;
}

/** "0:09" for a Reel length in ms, or "" while unknown. */
export const reelLength = (ms: number | null | undefined) => trackLength(ms);

export const reelDeleteConfirmText = (id: string) =>
  `Delete Reel ${shortId(id)}? Its video and picture are removed for good. A Reel already posted on Facebook or Instagram stays there.`;
