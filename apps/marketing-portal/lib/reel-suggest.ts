// Pure helpers for the "Suggest photos" box in the Reel maker. No React, so they test in node.
import { MAX_PHOTOS, MIN_PHOTOS } from './reels';
import type { PickMoodName } from './api';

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
