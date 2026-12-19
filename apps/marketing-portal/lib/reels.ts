// Reel builder rules as plain data: lengths, limits, the render request, the plan request. No React.

import type { AudioTrack, BeatBody, BeatGridData, BeatsAnswer, ReelCreate, ReelPlan, ReelRender, ReelSpec } from './api';
import { clipTimes, type BeatClip, type Snap } from './beat-grid';
import { framesToSend, planFrames, type FramesMove } from './reel-frames';
export type { TrimMode } from './timeline-edit';
import type { TrimMode } from './timeline-edit';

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

export type Crop = { x: number; y: number; w: number; h: number };
/** `originalUrl` is the full photo (for the crop and the stage); `storyCrop` is the Story variant's crop in its pixels. */
export type Photo = { assetId: string; variantId: string; name: string; thumbUrl: string | null; originalUrl?: string | null; storyCrop?: Crop | null };

/** Custom crops to send: only photos in the Reel, and only those that differ from the Story crop. Empty means send none. */
export function cropsToSend(photos: Pick<Photo, 'variantId' | 'storyCrop'>[], crops: Record<string, Crop>): Record<string, Crop> {
  const out: Record<string, Crop> = {};
  for (const p of photos) {
    const c = crops[p.variantId];
    const s = p.storyCrop;
    if (c && !(s && c.x === s.x && c.y === s.y && c.w === s.w && c.h === s.h)) out[p.variantId] = { x: Math.round(c.x), y: Math.round(c.y), w: Math.round(c.w), h: Math.round(c.h) };
  }
  return out;
}

export function slideshowSpec(photos: Photo[], photoMs: number[], motion: Motion, fadeMs: number, crops: Record<string, Crop> = {}, frames: Record<string, FramesMove> = {}): ReelSpec {
  const send = cropsToSend(photos, crops);
  const own = framesToSend(photos.map((p) => p.variantId), frames);
  return { kind: 'slideshow', spec: { photos: photos.map((p, i) => ({ variant_id: p.variantId, ms: Math.round(photoMs[i]) })), motion, fade_ms: fadeMs, ...(Object.keys(send).length ? { crops: send } : {}), ...(Object.keys(own).length ? { frames: own } : {}) } };
}

/** The library fields of a new Reel: a title, and the song when there is one. Empty title is left out. */
export function reelMeta(title: string, track: Pick<AudioTrack, 'audio_id' | 'title' | 'artist'> | null): NonNullable<ReelCreate['meta']> {
  const t = title.trim().slice(0, 80);
  return { ...(t ? { title: t } : {}), ...(track ? { audio: { id: track.audio_id, title: track.title, artist: track.artist } } : {}) };
}

/**
 * A reel-plan/1 for the preview when there is no beat plan (plain seconds per photo). Cuts sit where the render puts them:
 * each photo starts one fade after the one before ends, with the fade centred as in the file. shortcut: no pulses; fine for a preview, the final file is the truth.
 */
export function fixedPlan(photos: Pick<Photo, 'variantId'>[], photoMs: number[], fadeMs: number, motion: Motion, frames: Record<string, FramesMove> = {}) {
  const fps = 30;
  const f = Math.round((fadeMs * fps) / 1000);
  let at = 0;
  const starts = photoMs.map((ms, k) => {
    // The render's fade k runs from `at` to `at + f` (xfade offset). The preview centres a fade on the next clip's start and opens it ceil(f/2) frames
    // earlier, so that start sits ceil(f/2) after `at`: every photo then spans the same frames as in the file (its motion ends when the file's does).
    const s = k === 0 ? 0 : at + Math.ceil(f / 2);
    at += Math.round((ms * fps) / 1000) - f;
    return s;
  });
  const total = Math.max(1, at + f);
  const m = motion === 'zoom_in' ? { type: 'zoom_in' as const, from: 1, to: 1.08, anchor: { x: 0.5, y: 0.5 } } : motion === 'zoom_out' ? { type: 'zoom_in' as const, from: 1.08, to: 1, anchor: { x: 0.5, y: 0.5 } } : motion === 'pan' ? { type: 'pan' as const, scale: 1.08, from: { x: 0.4, y: 0.5 }, to: { x: 0.6, y: 0.5 } } : { type: 'still' as const };
  return {
    schema: 'reel-plan/1' as const, engine_version: '1.0.0', plan_id: 'preview', kind: 'slideshow' as const, fps, total_ms: Math.round((total * 1000) / fps), total_frames: total,
    audio: { audio_id: null, offset_ms: 0 },
    clips: photos.map((p, i) => ({
      index: i, photo_id: p.variantId, start_frame: starts[i], end_frame: i + 1 < starts.length ? starts[i + 1] : total, start_ms: 0, end_ms: 0, start_beat_idx: 0, length_beats: 0, on_downbeat: false,
      transition_in: i > 0 && f > 0 ? { type: 'fade' as const, ms: fadeMs } : { type: 'cut' as const, ms: 0 }, motion: frames[p.variantId] ? planFrames(frames[p.variantId]) : m, reasons: [],
    })),
    speed_ramps: [], hits: [], source: null, stats: { cuts: 0, cuts_on_downbeat: 0, max_cut_to_beat_ms: 0, min_hold_ms: 0, max_hold_ms: 0 }, warnings: [], errors: [],
  };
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

/**
 * True when the person moved the trim after the video was read: both results come from a loaded video (duration known) and start or end differ.
 * A speed plan chooses its own part of the video and ignores the trim, so a moved trim must drop the plan (see ReelBuilder).
 */
export const trimEdited = (prev: { startMs: number; endMs: number; durationMs: number | null } | null, next: { startMs: number; endMs: number; durationMs: number | null }) =>
  !!prev && prev.durationMs != null && next.durationMs != null && (prev.startMs !== next.startMs || prev.endMs !== next.endMs);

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

/** The body of POST /reels for a video: with a speed plan the plan carries the start, the length and the speed changes; without one, the plain trim. */
export function videoReelBody(assetId: string, crop: { x: number; y: number; w: number; h: number }, trim: { startMs: number; endMs: number }, beat: BeatBody | null) {
  return beat ? { kind: 'video' as const, spec: { asset_id: assetId, crop }, beat } : videoSpec(assetId, trim.startMs, trim.endMs, crop);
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
    // Fast moods may show a photo again to fill the length (the planner never puts the same photo twice in a row). Calm shortens the Reel instead.
    allow_reuse: style !== 'calm',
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
/** After the first finder's grid is shown, the page keeps asking quietly so the second finder's number is saved to the catalog. */
export const SECOND_POLL_MS = 4000;
export const SECOND_GIVE_UP_MS = 180_000;
export const RENDER_POLL_MS = 2000;
export const RENDER_GIVE_UP_MS = 15 * 60_000;

/** What to do after an answer from GET /audio/:id/beats. */
export function beatsStep(a: BeatsAnswer, elapsedMs: number): 'ready' | 'failed' | 'wait' | 'timeout' {
  if (a.status === 'ready') return 'ready';
  if (a.status === 'failed') return 'failed';
  return elapsedMs >= BEATS_GIVE_UP_MS ? 'timeout' : 'wait';
}

/** The error text kept when the person chose to stop waiting for the beat. */
export const BEAT_SKIPPED = 'skipped';

/** What the Wait notice says when the beat failed or was skipped. Both still let the person go on with plain timing. */
export function beatFailText(error: string): string {
  return error === BEAT_SKIPPED ? 'Beat reading skipped. Timing will be plain: set seconds per photo. Try again to read the beat.' : `Could not read the beat: ${error} You can still go on and set seconds per photo.`;
}

/** True while the second finder (Beat This!) is still running and it is worth asking again. Never blocks the person. */
export function secondPending(a: BeatsAnswer, elapsedMs: number): boolean {
  const sf = (a as { second_finder?: { status?: string } }).second_finder;
  return a.status === 'ready' && sf?.status === 'pending' && elapsedMs < SECOND_GIVE_UP_MS;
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

/** The player moves the song this many times in a row without it holding, then tells the owner. */
export const MOVES_BEFORE_NOTICE = 3;
export const OFF_BEAT_NOTE = 'The music is not lining up with the video. Pause and press Play to try again.';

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

/** The three fade choices the timing panel offers. A value from an old draft that matches none is kept and shown as its own option. */
export const FADE_CHOICES: ReadonlyArray<{ ms: number; label: string }> = [
  { ms: 0, label: 'None (hard cut)' },
  { ms: 250, label: 'Quick (0.25 s)' },
  { ms: 500, label: 'Smooth (0.5 s)' },
];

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

// ---- plain timeline (photos, no song) ----
/** One step of an edge drag or an arrow key in the plain timeline. Alt (fine) uses one video frame at 30 fps. */
export const PLAIN_STEP_MS = 500;
/** A mouse or finger drag of an end bar snaps to this much (0.1 s, the same as the video clip). Alt = free (1 ms). Arrow keys use it too. */
export const PLAIN_DRAG_STEP_MS = 100;
/** The saved Roll or Ripple choice, shared with the beat timeline (localStorage key 'reel.trimMode'). Unknown or missing means Roll. */
export const parseTrimMode = (v: string | null | undefined): TrimMode => (v === 'ripple' ? 'ripple' : 'roll');
export const FRAME_MS = 1000 / 30;

/** Where each photo starts, in ms. A fade overlaps the next photo, so each one starts a fade before the one before ends. */
export function plainStarts(photoMs: number[], fadeMs: number): number[] {
  let at = 0;
  return photoMs.map((ms) => {
    const s = at;
    at += ms - fadeMs;
    return s;
  });
}

/**
 * Move the end edge of photo `i` to `wantMs` (its new time on screen). Steps of `stepMs` (0.5 s; pass PLAIN_DRAG_STEP_MS for a drag, FRAME_MS for one frame, 1 for exact).
 * Each photo stays 2 to 8 s. Ripple: later photos shift and the total changes (never past 90 s).
 * Roll: the next photo takes the difference, the total stays. The last photo has no next one, so it ripples.
 * `blocked` says why the edge stopped, in plain words.
 */
export function plainTrim(photoMs: number[], i: number, wantMs: number, mode: TrimMode, fadeMs: number, stepMs: number = PLAIN_STEP_MS): { ms: number[]; blocked?: string } {
  if (i < 0 || i >= photoMs.length) return { ms: photoMs };
  const step = stepMs;
  const want = Math.round(Math.round(wantMs / step) * step);
  const cur = photoMs[i];
  const out = [...photoMs];
  if (mode === 'roll' && i < photoMs.length - 1) {
    const sum = cur + photoMs[i + 1];
    const lo = Math.max(MIN_PHOTO_MS, sum - MAX_PHOTO_MS);
    const hi = Math.min(MAX_PHOTO_MS, sum - MIN_PHOTO_MS);
    const v = Math.min(hi, Math.max(lo, want));
    out[i] = v;
    out[i + 1] = sum - v;
    return v === want ? { ms: out } : { ms: out, blocked: `Photos stay between ${MIN_PHOTO_MS / 1000} and ${MAX_PHOTO_MS / 1000} s.` };
  }
  const room = MAX_REEL_MS - slideshowTotalMs(photoMs, fadeMs);
  const hi = Math.max(Math.min(cur, MAX_PHOTO_MS), Math.min(MAX_PHOTO_MS, cur + room));
  const v = Math.min(hi, Math.max(MIN_PHOTO_MS, want));
  out[i] = v;
  if (v === want) return { ms: out };
  return { ms: out, blocked: want > v && v < MAX_PHOTO_MS ? `The Reel is ${MAX_REEL_MS / 1000} s at most.` : `Photos stay between ${MIN_PHOTO_MS / 1000} and ${MAX_PHOTO_MS / 1000} s.` };
}

// ---- video trim (one video Reel) ----
export type VideoWindow = { startMs: number; endMs: number };
/** The two range sliders and the clip block move by this much (ms). Alt on the block uses one frame. */
export const VIDEO_STEP_MS = 100;
const VIDEO_MIN_GAP_MS = 100;

/** The start slider: start stays inside the video; an end that would be at or before it moves to start + 3 s. */
export function videoSetStart(w: VideoWindow, ms: number, durationMs: number | null): VideoWindow {
  const v = Math.max(0, Math.min(ms, (durationMs ?? ms) - VIDEO_MIN_GAP_MS));
  const endMs = w.endMs <= v ? Math.min(durationMs ?? v + MIN_REEL_MS, v + MIN_REEL_MS) : w.endMs;
  return { startMs: v, endMs };
}

/** The end slider: end stays after start and inside the video. */
export const videoSetEnd = (w: VideoWindow, ms: number, durationMs: number | null): VideoWindow => ({ startMs: w.startMs, endMs: Math.max(w.startMs + VIDEO_MIN_GAP_MS, Math.min(ms, durationMs ?? ms)) });

/**
 * Drag one edge of the clip block. Same rules as the sliders (videoSetStart and videoSetEnd), plus the 90 s cap and a step.
 * Ripple is the only mode: a single clip has nothing after it to roll against. `blocked` says why the edge stopped.
 * The end stops where the video ends (no loop, no freeze).
 */
export function videoTrimEdge(w: VideoWindow, edge: 'start' | 'end', wantMs: number, durationMs: number | null, stepMs: number = VIDEO_STEP_MS): { win: VideoWindow; blocked?: string } {
  const want = Math.round(Math.round(wantMs / stepMs) * stepMs);
  if (edge === 'start') {
    const r = videoSetStart(w, want, durationMs);
    if (r.endMs - r.startMs > MAX_REEL_MS) return { win: { startMs: r.endMs - MAX_REEL_MS, endMs: r.endMs }, blocked: `The clip is ${MAX_REEL_MS / 1000} s at most.` };
    return { win: r };
  }
  const r = videoSetEnd(w, want, durationMs);
  if (r.endMs - r.startMs > MAX_REEL_MS) return { win: { startMs: r.startMs, endMs: r.startMs + MAX_REEL_MS }, blocked: `The clip is ${MAX_REEL_MS / 1000} s at most.` };
  if (durationMs != null && want > durationMs) return { win: r, blocked: 'This video ends here.' };
  return { win: r };
}

/** Slip: move start and end together by `deltaMs`. The length stays; the window stops at the start and the end of the video. */
export function videoSlip(w: VideoWindow, deltaMs: number, durationMs: number | null, stepMs: number = VIDEO_STEP_MS): { win: VideoWindow; blocked?: string } {
  const len = w.endMs - w.startMs;
  const d = Math.round(Math.round(deltaMs / stepMs) * stepMs);
  const lo = -w.startMs;
  const hi = durationMs == null ? Infinity : Math.max(0, durationMs - w.endMs);
  const v = Math.min(hi, Math.max(lo, d));
  const win = { startMs: w.startMs + v, endMs: w.startMs + v + len };
  return v === d ? { win } : { win, blocked: d > v ? 'This video ends here.' : 'This is the start of the video.' };
}
