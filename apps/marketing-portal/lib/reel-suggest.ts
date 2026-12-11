// Pure helpers for the "Suggest photos" box in the Reel maker. No React, so they test in node.
import { MAX_PHOTOS, MIN_PHOTOS } from './reels';
import { holdMsFor, photoCountFor, type PhotoCount } from '@frys/reel-plan';
import type { PickMoodName } from './api';
import type { Style } from './reels';

export const SUGGEST_MOODS: { id: PickMoodName; label: string; hint: string }[] = [
  { id: 'hype', label: 'Hype', hint: 'Action, bright, fast' },
  { id: 'joyful', label: 'Joyful', hint: 'Smiles and close-ups' },
  { id: 'calm', label: 'Calm', hint: 'Wide shots, soft light, story order' },
];
export const DEFAULT_SUGGEST = 10;

export function parseMood(v: string | null): PickMoodName | null {
  return SUGGEST_MOODS.some((m) => m.id === v) ? (v as PickMoodName) : null;
}

/** How many photos to ask for: a whole number from MIN_PHOTOS to MAX_PHOTOS, else the default. */
export function parseSuggestCount(v: string | null): number {
  const n = Number(v);
  return v && Number.isInteger(n) && n >= MIN_PHOTOS && n <= MAX_PHOTOS ? n : DEFAULT_SUGGEST;
}

/** A count the person typed in the address, or null when there is none (then the pace sets it). */
export function parseManualCount(v: string | null): number | null {
  const n = Number(v);
  return v && Number.isInteger(n) && n >= MIN_PHOTOS && n <= MAX_PHOTOS ? n : null;
}

const WHY: Record<string, string> = {
  not_scanned: 'not scanned for faces yet',
  too_small: 'too small for a Reel',
  blurry: 'too blurry',
  no_features: 'not measured yet',
};

/** One plain line about the photos the picker left out, or null when none. */
export function droppedNote(dropped: Record<string, number>): string | null {
  const parts = Object.entries(dropped).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${WHY[k] ?? k}`);
  return parts.length ? `Left out: ${parts.join(', ')}.` : null;
}

export const SHOT_LABEL: Record<string, string> = { action: 'Action', group: 'Group', smile: 'Smile', close: 'Close-up', other: 'Photo' };

/** Photo mood to the planner's style (and so to the pacing table). */
export const STYLE_FOR_PICK: Record<PickMoodName, Style> = { hype: 'hype', joyful: 'punchy', calm: 'calm' };

/** Tempo used to size a Reel when no song has been read yet. */
export const NO_SONG_BPM = 120;

export interface SuggestPace { style: Style; bpm: number; lengthMs: number }

/** "a new photo about every 0.9 s, on the beat". */
export function paceText(style: Style, bpm: number): string {
  return `a new photo about every ${(holdMsFor(style, bpm) / 1000).toFixed(1)} s, on the beat`;
}

/**
 * How many photos to ask for. The song's pace when there is one, else the chosen photo mood at 120 BPM.
 * `available` (good photos in the Library, known after a suggestion) caps it. Null until there is a pace or a mood.
 */
export function derivedCount(pace: SuggestPace | null, mood: PickMoodName | null, lengthMs: number, available?: number | null): (PhotoCount & { style: Style; bpm: number }) | null {
  const style = pace?.style ?? (mood ? STYLE_FOR_PICK[mood] : null);
  if (!style) return null;
  const bpm = pace?.bpm ?? NO_SONG_BPM;
  return { ...photoCountFor(style, bpm, pace?.lengthMs ?? lengthMs, available), style, bpm };
}

/** One plain line when the Library gave fewer photos than the pace wants, or null. Photos are never repeated back to back. */
export function fewPhotosNote(have: number, want: number, style: Style): string | null {
  if (have >= want) return null;
  return style === 'calm'
    ? `The Library has ${have} good photos for the ${want} this pace wants. The Reel will be shorter.`
    : `The Library has ${have} good photos for the ${want} this pace wants. The Reel shows some photos again to fill the length, never twice in a row.`;
}
