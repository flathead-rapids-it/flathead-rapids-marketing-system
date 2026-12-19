// Beat plans for POST /studio/v1/reels: edited photo clips as reel-plan/1, the video plan request, the speed lane and the playhead maths.
// No React and no clock. The server re-checks every plan (POST /reels/plan/check and POST /reels), so this builds a body, it does not judge it.

import type { BeatGridData, FullPlan, BeatBody } from './api';
import { DEFAULT_REEL_MS, PACING, cutBeats, moodFor, octaveFactor, snapForMood, styleForMood, styleForTempo, tempoView, type TrackMood } from '@frys/reel-plan';
import { clipTimes, type BeatClip, type Snap, type SnapUnit } from './beat-grid';
import { MAX_PHOTOS, MAX_REEL_MS, MIN_PHOTOS, MIN_REEL_MS, medianBeatMs, type Motion, type Style } from './reels';

/** Most clips in one Reel (the render limit). */
const MAX_CLIPS = 48;

/**
 * The style and cut rate a track's mood suggests ("mood style"), or null when the grid has no mood numbers or the mood is unsure.
 * shortcut: uses the analyzer's BPM from the grid, not a person's tap-tempo value from the catalog; upgrade when the tap-tempo screen exists.
 */
export function moodStyleFor(grid: BeatGridData): { mood: TrackMood; style: Style; snap: SnapUnit } | null {
  const f = grid.mood_features;
  if (!f) return null;
  const mood = moodFor({
    bpm: grid.bpm, energy_mean: f.energy_mean, energy_p90: f.energy_p90, onset_density: f.onset_density,
    confidence_label: grid.confidence.label, half_double_risk: grid.confidence.half_double_risk,
    bpm_agree: grid.second_finder?.agree ?? null,
  });
  if (mood === 'unsure') return null;
  // The mood's cut rate is in beats of the working tempo (80 to 160). A grid at half or double time needs
  // more or fewer grid beats for the same seconds: nearest of 1, 2 or 4 grid beats.
  const want = { '1_beat': 1, '2_beats': 2, '4_beats': 4, bar: 4, auto: 1 }[snapForMood(mood)] * octaveFactor(grid.bpm);
  const beats = ([1, 2, 4] as const).reduce((best, c) => (Math.abs(Math.log2(c / want)) < Math.abs(Math.log2(best / want)) ? c : best), 1 as 1 | 2 | 4);
  return { mood, style: styleForMood(mood), snap: String(beats) as '1' | '2' | '4' };
}

/** What sets the pace: the song's mood, or (when the mood is not known) its tempo alone. */
export type Pacing = { style: Style; snap: SnapUnit; source: 'mood' | 'tempo'; mood: TrackMood | null; /** Working tempo (80 to 160) the pace was worked out for. */ bpm: number };

/**
 * Pacing for a song: the mood's style and cut rate, else the style from the working tempo alone (finders disagree, weak analysis,
 * or an older grid without loudness numbers). Never null for a real grid. The mood stays "unchecked"; only the cut rate and count use it.
 */
export function pacingFor(grid: BeatGridData): Pacing {
  const view = tempoView(grid.bpm, grid.second_finder?.bpm ?? null, grid.second_finder?.agree ?? null);
  const m = moodStyleFor(grid);
  if (m) return { style: m.style, snap: m.snap, source: 'mood', mood: m.mood, bpm: view.mid };
  const style = styleForTempo(view.mid);
  const want = cutBeats(style, view.mid) * octaveFactor(grid.bpm);
  const beats = ([1, 2, 4] as const).reduce((best, c) => (Math.abs(Math.log2(c / want)) < Math.abs(Math.log2(best / want)) ? c : best), 1 as 1 | 2 | 4);
  return { style, snap: String(beats) as '1' | '2' | '4', source: 'tempo', mood: null, bpm: view.mid };
}

/**
 * First clips on the beat grid for a style: one cut length (the style's, rounded up to its minimum hold), photos in order.
 * Fast styles fill the Reel length by showing the photos again, never the same photo twice in a row. Calm keeps one clip per photo.
 */
export function pacedClips(ids: string[], grid: BeatGridData, style: Style, lengthMs: number = DEFAULT_REEL_MS): BeatClip[] {
  const beats = grid.beats_ms;
  const first = Math.min(grid.first_stable_beat_idx, Math.max(0, beats.length - 2));
  const room = beats.length - 1 - first;
  const beatMs = medianBeatMs(beats) ?? 500;
  const want = Math.max(1, Math.round(cutBeats(style, grid.bpm) * octaveFactor(grid.bpm)));
  const per0 = Math.max(want, Math.ceil(PACING[style].minHoldMs / beatMs));
  const fill = style === 'calm' ? ids.length : Math.floor(Math.min(lengthMs, room * beatMs) / (per0 * beatMs));
  const n = Math.min(MAX_CLIPS, Math.max(ids.length, fill));
  const per = Math.max(1, Math.min(per0, Math.floor(room / Math.max(1, n))));
  return Array.from({ length: n }, (_, i) => ({ photoId: ids[i % ids.length], startBeat: first + i * per, lenBeats: per }));
}

export const FPS = 30;
export const msToFrame = (ms: number) => Math.round((ms * FPS) / 1000);
export const frameToMs = (frame: number) => Math.round((frame * 1000) / FPS);

const SNAP = { '1': '1_beat', '2': '2_beats', '4': '4_beats', bar: 'bar', custom: 'auto' } as const;
const slimGrid = (g: BeatGridData) => {
  const { wave: _wave, ...rest } = g;
  void _wave;
  return rest;
};

/** Photo motion as the plan engine writes it. No focus box is sent, so these stay inside the frame. */
export function planMotion(m: Motion) {
  if (m === 'zoom_in') return { type: 'zoom_in' as const, from: 1, to: 1.08, anchor: { x: 0.5, y: 0.5 } };
  if (m === 'zoom_out') return { type: 'zoom_in' as const, from: 1.08, to: 1, anchor: { x: 0.5, y: 0.5 } };
  if (m === 'pan') return { type: 'pan' as const, scale: 1.08, from: { x: 0.4, y: 0.5 }, to: { x: 0.6, y: 0.5 } };
  return { type: 'still' as const };
}

/**
 * The beat body for a photo Reel: the request (grid, photos) and a plan built from the edited clips.
 * Cuts sit on the clips' beats, fades are centred on the cut. Hits (pulses, flashes) are left out of a hand-edited plan.
 * shortcut: the server re-checks and fixes ms, stats and plan_id; upgrade when the portal needs to keep planner hits.
 */
export function slideshowBeatBody(grid: BeatGridData, clips: BeatClip[], style: Style, snap: Snap, offsetMs: number, fadeMs: number, motion: Motion): BeatBody {
  const t = clipTimes(clips, grid.beats_ms, offsetMs);
  const starts = t.map((x) => msToFrame(x.startMs));
  const ends = t.map((x, i) => (i + 1 < t.length ? starts[i + 1] : msToFrame(x.endMs)));
  const fadeFrames = Math.round((fadeMs * FPS) / 1000);
  const down = new Set(grid.downbeats);
  const request = {
    schema: 'reel-plan-request/1' as const,
    kind: 'slideshow' as const,
    grid: slimGrid(grid),
    audio_offset_ms: offsetMs,
    style,
    snap: { unit: SNAP[snap.unit] },
    photos: [...new Set(clips.map((c) => c.photoId))].map((id) => ({ id })),
    allow_reuse: false,
    emphasize_drops: true,
  };
  const plan = {
    schema: 'reel-plan/1' as const,
    engine_version: '1.0.0',
    plan_id: 'portal',
    kind: 'slideshow' as const,
    fps: FPS,
    total_ms: frameToMs(ends[ends.length - 1] ?? 0),
    total_frames: ends[ends.length - 1] ?? 0,
    audio: { audio_id: grid.audio_id ?? null, offset_ms: offsetMs },
    clips: clips.map((c, i) => ({
      index: i,
      photo_id: c.photoId,
      start_frame: starts[i],
      end_frame: ends[i],
      start_ms: frameToMs(starts[i]),
      end_ms: frameToMs(ends[i]),
      // The schema wants whole beats; a free cut keeps its exact time in start_frame and end_frame (reopening reads those).
      start_beat_idx: Math.round(c.startBeat),
      length_beats: Math.max(1, Math.round(c.lenBeats)),
      on_downbeat: down.has(Math.round(c.startBeat)),
      transition_in: i > 0 && fadeFrames > 0 ? { type: 'fade' as const, ms: frameToMs(fadeFrames) } : { type: 'cut' as const, ms: 0 },
      motion: planMotion(motion),
      reasons: ['edited'],
    })),
    speed_ramps: [],
    hits: [],
    source: null,
    stats: { cuts: 0, cuts_on_downbeat: 0, max_cut_to_beat_ms: 0, min_hold_ms: 0, max_hold_ms: 0 },
    warnings: [],
    errors: [],
  };
  return { request, plan };
}

/** reel-plan-request/1 for one video. fps is a guess (30) because the browser cannot read it. */
export function videoPlanRequest(grid: BeatGridData, durationMs: number, style: Style, snap: Snap, offsetMs: number, targetMs?: number, fps = 30) {
  return {
    schema: 'reel-plan-request/1' as const,
    kind: 'video' as const,
    grid: slimGrid(grid),
    audio_offset_ms: offsetMs,
    style,
    snap: { unit: SNAP[snap.unit] },
    ...(targetMs ? { length: { target_ms: targetMs } } : {}),
    video: { duration_ms: Math.round(durationMs), fps },
    emphasize_drops: true,
  };
}

/** The body of POST /reels for a video plan: the asset and crop from the trim step, the speed and start from the plan. */
export const videoBeatBody = (request: object, plan: FullPlan): BeatBody => ({ request, plan });

/** Plain sentences for the errors and warnings of a plan. */
export const planMessages = (p: Pick<FullPlan, 'errors' | 'warnings'>) => [...p.errors, ...p.warnings].map((m) => m.message);

// ---- speed lane ----
export type LaneRamp = { id: string; startMs: number; endMs: number; from: number; to: number; text: string; smooth?: boolean };

const x = (n: number) => `${Math.round(n * 100) / 100}x`;

/** Speed ramps of a video plan, in Reel time, with a plain label. */
export function laneRamps(plan: Pick<FullPlan, 'speed_ramps'>): LaneRamp[] {
  return (plan.speed_ramps ?? []).map((r) => ({
    id: r.id,
    startMs: r.start_ms,
    endMs: r.end_ms,
    from: r.speed_from,
    to: r.speed_to,
    smooth: r.easing === 'smooth',
    text: r.speed_from === r.speed_to ? `${x(r.speed_from)}${r.speed_from < 1 ? ' slow' : ''}` : `${x(r.speed_from)} to ${x(r.speed_to)}`,
  }));
}

/** Playback speed at a Reel time (1 outside any ramp; linear between the ends of a ramp). */
export function speedAt(ramps: LaneRamp[], ms: number): number {
  const r = ramps.find((k) => ms >= k.startMs && ms < k.endMs);
  if (!r) return 1;
  return r.from + ((r.to - r.from) * (ms - r.startMs)) / Math.max(1, r.endMs - r.startMs);
}

/** "Source 0:03 to 0:12" for the section of the video a plan uses. */
export function sourceText(plan: Pick<FullPlan, 'source'>): string {
  if (!plan.source) return '';
  const c = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;
  return `Uses ${c(plan.source.src_start_ms)} to ${c(plan.source.src_end_ms)} of the video.`;
}

// ---- playhead and click track ----
/** Beat times in Reel time (file time minus offset). */
export const beatTimesReel = (beatsMs: number[], offsetMs: number) => beatsMs.map((b) => b - offsetMs);

/** Beats passed when the playhead moves from `prevMs` (exclusive) to `nowMs` (inclusive). A backwards move or a jump of over 250 ms gives none: that is a seek, not play. */
export function beatsCrossed(prevMs: number, nowMs: number, times: number[]): number[] {
  if (nowMs <= prevMs || nowMs - prevMs > 250) return [];
  const out: number[] = [];
  for (let i = 0; i < times.length; i++) if (times[i] > prevMs && times[i] <= nowMs) out.push(i);
  return out;
}

/** Index of the last beat at or before a time; -1 before the first. */
export function beatIndexAt(times: number[], ms: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= ms) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Scroll position that keeps the playhead in view: unchanged while it is inside the middle 80%, else it moves to 20% from the left. */
export function followScroll(scrollLeft: number, viewWidth: number, headPx: number): number {
  if (headPx >= scrollLeft + viewWidth * 0.1 && headPx <= scrollLeft + viewWidth * 0.9) return scrollLeft;
  return Math.max(0, headPx - viewWidth * 0.2);
}

/** What a photo Reel with a beat plan must satisfy. Short photos are fine here: the plan check has its own rules. */
export function beatSlideshowProblems(photoCount: number, totalMs: number): string[] {
  const out: string[] = [];
  if (photoCount < MIN_PHOTOS) out.push(`Pick at least ${MIN_PHOTOS} photos.`);
  if (photoCount > MAX_PHOTOS) out.push(`Use at most ${MAX_PHOTOS} photos.`);
  if (photoCount && totalMs < MIN_REEL_MS) out.push(`The Reel is ${(totalMs / 1000).toFixed(1)} s. It must be at least ${MIN_REEL_MS / 1000} s.`);
  if (totalMs > MAX_REEL_MS) out.push(`The Reel is ${(totalMs / 1000).toFixed(1)} s. It must be at most ${MAX_REEL_MS / 1000} s.`);
  return out;
}
