// Pacing per mood, in ONE place: how fast photos change, how many photos a Reel needs. Pure, no I/O.
// Mood names are the planner's styles: hype = "hype", joyful = "punchy", calm/steady = "calm".
// Cuts always land on beats of the WORKING tempo (80 to 160, see workingBpm in mood.ts), so a grid found at half or
// double time cuts at the same seconds. Every number is a first guess from the owner's feedback, not measured on viewers.
import { workingBpm } from './mood.js';
import type { Style } from './types.js';

export interface Pace {
  /** Plain name shown to people. */
  label: string;
  /** Default cut length in beats of the working tempo. */
  beats: number;
  /** Calm only: above this working BPM the default cut length doubles (a fast song still gets long holds). */
  doubleAboveBpm?: number;
  /** Shortest hold. The planner rounds a cut up to whole beats until it is at least this long. Never below 4 frames. */
  minHoldMs: number;
  /** Longest hold the pacing aims for. Used to size the photo count. (The planner's own hard limit is 8 s, the render limit.) */
  maxHoldMs: number;
}

export const PACING: Record<Style, Pace> = {
  hype: { label: 'Hype', beats: 1, minHoldMs: 450, maxHoldMs: 1500 },
  punchy: { label: 'Joyful', beats: 2, minHoldMs: 800, maxHoldMs: 3000 },
  calm: { label: 'Calm', beats: 4, doubleAboveBpm: 120, minHoldMs: 2000, maxHoldMs: 6000 },
};

/** Cut length in beats of the working tempo, before the minimum hold rounds it up. */
export function cutBeats(style: Style, bpm: number): number {
  const p = PACING[style];
  return p.doubleAboveBpm !== undefined && workingBpm(bpm) > p.doubleAboveBpm ? p.beats * 2 : p.beats;
}

/** The hold one photo gets, in ms: the cut length, rounded up to whole beats to reach the minimum hold, and not above the maximum. */
export function holdMsFor(style: Style, bpm: number): number {
  const p = PACING[style];
  const beatMs = 60_000 / workingBpm(bpm);
  const beats = Math.max(cutBeats(style, bpm), Math.ceil(p.minHoldMs / beatMs));
  return Math.min(p.maxHoldMs, Math.max(p.minHoldMs, beats * beatMs));
}

/** Reel length used for sizing when the person has not set one. shortcut: a fixed 30 s; the Reel maker has no length box before the timing step. */
export const DEFAULT_REEL_MS = 30_000;
/** Most different photos one Reel may use (the render limit). Fast moods repeat photos to fill the length. */
export const MAX_REEL_PHOTOS = 12;
export const MIN_REEL_PHOTOS = 3;

/** Reel length to size for: the track (or clip) length, at most DEFAULT_REEL_MS. */
export function sizingLengthMs(trackMs?: number | null): number {
  return trackMs && trackMs > 0 ? Math.min(trackMs, DEFAULT_REEL_MS) : DEFAULT_REEL_MS;
}

export interface PhotoCount {
  /** Photos to ask for, from MIN_REEL_PHOTOS to MAX_REEL_PHOTOS (or `available`, when that is lower than the maximum but at least the minimum). */
  count: number;
  /** Photos the length would use at this pace, before the caps. */
  wanted: number;
  holdMs: number;
  /** True when the render limit cut `wanted` down: the Reel then shows some photos more than once. */
  repeats: boolean;
}

/** count = length / hold for the mood, capped by the render limit and by how many good photos exist. */
export function photoCountFor(style: Style, bpm: number, lengthMs: number, available?: number | null): PhotoCount {
  const holdMs = holdMsFor(style, bpm);
  const wanted = Math.max(1, Math.round(lengthMs / holdMs));
  let count = Math.min(MAX_REEL_PHOTOS, Math.max(MIN_REEL_PHOTOS, wanted));
  if (typeof available === 'number' && available >= MIN_REEL_PHOTOS) count = Math.min(count, available);
  return { count, wanted, holdMs, repeats: wanted > count };
}

/** Pacing from the working tempo alone, for a song whose mood is not known (the finders disagree, or no loudness numbers). */
export function styleForTempo(bpm: number): Style {
  const w = workingBpm(bpm);
  return w >= 140 ? 'hype' : w >= 100 ? 'punchy' : 'calm';
}
