// Music catalog rows for the picker: numbers, the mood label, and the filters. No React, no clock.
import { MOOD_RULE_CHECKED, TRACK_MOODS, moodFor, tempoView, type MoodOrUnsure, type TrackMood } from '@frys/reel-plan';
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
  /** The BPM to show and filter on: the person's value when set, else the middle of the finders' tempo (folded to 80-160). */
  bpm: number | null;
  /** Low and high end of the tempo. Equal unless the two finders disagree. */
  bpmLow: number | null;
  bpmHigh: number | null;
  /** The two finders disagree: BPM is shown as a range and no mood is offered. */
  bpmDisagree: boolean;
  /** Two independent finders agree (within 3 percent, octaves folded). */
  bpmAgree: boolean;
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
  const second = n(r.bpm_second);
  const agree = typeof r.bpm_agree === 'boolean' ? r.bpm_agree : null;
  const personMood = (TRACK_MOODS as readonly string[]).includes(r.mood_tag ?? '') ? (r.mood_tag as TrackMood) : null;
  const rule: MoodOrUnsure = personMood ?? (auto === null ? 'unsure' : moodFor({
    bpm: auto, bpm_person: person, energy_mean: r.energy_mean, energy_p90: r.energy_p90, onset_density: n(r.onset_density),
    confidence_label: r.confidence_label, half_double_risk: r.half_double_risk, bpm_agree: agree,
  }));
  const tv = auto === null ? null : tempoView(auto, second, agree);
  const checked = person !== null;
  return {
    audio_id: r.audio_id,
    // A person's number is shown as given; the finders' numbers are folded into one octave (80-160).
    bpm: checked ? person : tv ? tv.mid : null,
    bpmLow: checked ? person : tv ? tv.low : null,
    bpmHigh: checked ? person : tv ? tv.high : null,
    bpmDisagree: !checked && tv !== null && tv.disagree,
    bpmAgree: !checked && agree === true,
    bpmChecked: checked,
    // Older rows have no second finder: the analyzer's own half/double doubt stands in.
    bpmUnsure: !checked && agree === null && r.half_double_risk === true,
    mood: rule,
    moodUnchecked: personMood === null && rule !== 'unsure' && !MOOD_RULE_CHECKED,
  };
}

/** "BPM 128 (2 finders agree)", "BPM 93 to 143 (finders differ)", "BPM 128 (checked)", "BPM 128 (auto)", "BPM 128 (unsure)". Empty when there is no number. */
export function bpmLabel(i: TrackInfo): string {
  if (i.bpm === null) return '';
  if (i.bpmDisagree && i.bpmLow !== null && i.bpmHigh !== null && i.bpmLow !== i.bpmHigh) return `BPM ${Math.round(i.bpmLow)} to ${Math.round(i.bpmHigh)} (finders differ)`;
  if (i.bpmAgree) return `BPM ${Math.round(i.bpm)} (2 finders agree)`;
  return `BPM ${Math.round(i.bpm)} (${i.bpmChecked ? 'checked' : i.bpmUnsure ? 'unsure' : 'auto'})`;
}

export function moodLabel(i: TrackInfo): string {
  if (i.bpmDisagree && i.mood === 'unsure') return 'Not sure (unchecked)';
  return `${MOOD_LABEL[i.mood]}${i.moodUnchecked ? ' (unchecked)' : ''}`;
}

export interface Filter { mood: TrackMood | null; band: BpmBand | null }
export const filterActive = (f: Filter) => f.mood !== null || f.band !== null;

export function matches(i: TrackInfo, f: Filter): boolean {
  if (f.mood && i.mood !== f.mood) return false;
  if (f.band) {
    const b = BPM_BANDS[f.band];
    if (i.bpmLow === null || i.bpmHigh === null) return false;
    // A range matches a band when it touches it.
    if (i.bpmHigh < b.min || i.bpmLow >= b.max) return false;
  }
  return true;
}

/** Catalog rows that pass the filter and the search text, best analysis first (the server already sorts by confidence). */
export function filterCatalog(rows: CatalogRow[], f: Filter, q: string): CatalogRow[] {
  const text = q.trim().toLowerCase();
  return rows.filter((r) => matches(trackInfo(r), f) && (!text || `${r.title ?? ''} ${r.artist ?? ''}`.toLowerCase().includes(text)));
}

export type CatalogState = 'loading' | 'ready' | 'failed';

/**
 * What the list area shows while a mood or tempo chip is on. The "no match" text is only true once the catalog
 * has really loaded; before that (or after a failure) it must say so, not claim there is no match.
 */
export function filterView(state: CatalogState, matchCount: number): 'loading' | 'failed' | 'empty' | 'list' {
  if (state === 'loading') return 'loading';
  if (state === 'failed') return 'failed';
  return matchCount === 0 ? 'empty' : 'list';
}
