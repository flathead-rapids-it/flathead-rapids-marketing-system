// Music catalog rows for the picker: numbers, the mood label, and the filters. No React, no clock.
import { MOOD_RULE_CHECKED, TRACK_MOODS, moodFor, workingBpm, type MoodOrUnsure, type TrackMood } from '@frys/reel-plan';
import type { CatalogRow } from './api';

export type BpmBand = 'slow' | 'mid' | 'fast';
export const BPM_BANDS: Record<BpmBand, { label: string; min: number; max: number }> = {
  slow: { label: 'Slow, under 100', min: 0, max: 100 },
  mid: { label: 'Medium, 100 to 125', min: 100, max: 125 },
  fast: { label: 'Fast, 125 and up', min: 125, max: 1000 },
};
export const MOOD_LABEL: Record<TrackMood | 'unsure', string> = { calm: 'Calm', steady: 'Steady', upbeat: 'Upbeat', hype: 'Hype', unsure: 'Not sure' };
export { TRACK_MOODS };

export interface TrackInfo {
  audio_id: string;
  /** The BPM to show and filter on: the person's value when set, else the analyzer's (folded to 80-160). */
  bpm: number | null;
  /** True when a person set the BPM. */
  bpmChecked: boolean;
  /** The analyzer saw a half/double-tempo doubt and nobody checked it. */
  bpmUnsure: boolean;
  mood: MoodOrUnsure;
  /** The mood came from our rule and the rule is not checked yet (a person-set mood is always checked). */
  moodUnchecked: boolean;
}

const n = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

export function trackInfo(r: CatalogRow): TrackInfo {
  const person = n(r.bpm_person);
  const auto = n(r.bpm);
  const personMood = (TRACK_MOODS as readonly string[]).includes(r.mood_tag ?? '') ? (r.mood_tag as TrackMood) : null;
  const rule: MoodOrUnsure = personMood ?? (auto === null ? 'unsure' : moodFor({
    bpm: auto, bpm_person: person, energy_mean: r.energy_mean, energy_p90: r.energy_p90, onset_density: n(r.onset_density),
    confidence_label: r.confidence_label, half_double_risk: r.half_double_risk,
  }));
  return {
    audio_id: r.audio_id,
    // A person's number is shown as given; only the analyzer's number is folded into one octave.
    bpm: person !== null ? person : auto === null ? null : workingBpm(auto),
    bpmChecked: person !== null,
    bpmUnsure: person === null && r.half_double_risk === true,
    mood: rule,
    moodUnchecked: personMood === null && rule !== 'unsure' && !MOOD_RULE_CHECKED,
  };
}

/** "BPM 128 (auto)", "BPM 128 (checked)", "BPM 128 (unsure)". Empty when there is no number. */
export function bpmLabel(i: TrackInfo): string {
  if (i.bpm === null) return '';
  return `BPM ${Math.round(i.bpm)} (${i.bpmChecked ? 'checked' : i.bpmUnsure ? 'unsure' : 'auto'})`;
}

export function moodLabel(i: TrackInfo): string {
  return `${MOOD_LABEL[i.mood]}${i.moodUnchecked ? ' (unchecked)' : ''}`;
}

export interface Filter { mood: TrackMood | null; band: BpmBand | null }
export const filterActive = (f: Filter) => f.mood !== null || f.band !== null;

export function matches(i: TrackInfo, f: Filter): boolean {
  if (f.mood && i.mood !== f.mood) return false;
  if (f.band) {
    const b = BPM_BANDS[f.band];
    if (i.bpm === null || i.bpm < b.min || i.bpm >= b.max) return false;
  }
  return true;
}

/** Catalog rows that pass the filter and the search text, best analysis first (the server already sorts by confidence). */
export function filterCatalog(rows: CatalogRow[], f: Filter, q: string): CatalogRow[] {
  const text = q.trim().toLowerCase();
  return rows.filter((r) => matches(trackInfo(r), f) && (!text || `${r.title ?? ''} ${r.artist ?? ''}`.toLowerCase().includes(text)));
}
