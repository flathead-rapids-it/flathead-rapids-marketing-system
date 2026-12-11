// Mood of a track from numbers we computed ourselves (beat analyzer mood_features). Pure, no I/O.
// Meta gives no mood, genre or tempo. This is a rule, not a model: no licence question, and a person can overwrite it.
// Every threshold is a PROPOSAL. They have not been checked against real tracks yet: MOOD_RULE_CHECKED stays false
// (the UI shows the mood as "unchecked") until the 10-track check passes (.review/plan-beat-finder.md section 6).
import type { SnapUnit, Style } from './types.js';

export const MOOD_RULE = 'rule/1';
/** Flip to true only after the 10-track mood check passed. Until then the UI labels every rule mood "unchecked" and style defaults stay off. */
export const MOOD_RULE_CHECKED = false;

export type Mood = 'calm' | 'steady' | 'upbeat' | 'hype';
export type MoodOrUnsure = Mood | 'unsure';
export const MOODS: readonly Mood[] = ['calm', 'steady', 'upbeat', 'hype'];

export interface MoodInput {
  /** BPM as found by the analyzer. */
  bpm: number;
  /** A person's tap-tempo BPM. When set it replaces bpm and clears the half/double doubt. */
  bpm_person?: number | null;
  energy_mean: number | null;
  energy_p90: number | null;
  onset_density: number | null;
  confidence_label?: string | null;
  half_double_risk?: boolean | null;
}

/** Thresholds, in one place so the 10-track test can tune them. */
export const MOOD_LIMITS = {
  hype: { bpmMin: 120, onsetMin: 3.5, p90Min: 75 },
  upbeat: { bpmMin: 100, bpmMax: 140, meanMin: 60 },
  steady: { bpmMin: 85, meanMin: 45 },
} as const;

/** Tempo for the number shown and the BPM filter: one octave, 80 to 160. Not used for mood (a slow song folded to 140 would feel fast). */
export function workingBpm(bpm: number): number {
  if (!(bpm > 0)) return bpm;
  let b = bpm;
  while (b > 160) b /= 2;
  while (b < 80) b *= 2;
  return Math.round(b * 100) / 100;
}

/** First match wins. 'unsure' when the numbers are missing or cannot be trusted. */
export function moodFor(f: MoodInput): MoodOrUnsure {
  const person = typeof f.bpm_person === 'number' && f.bpm_person > 0;
  const bpm = person ? (f.bpm_person as number) : f.bpm;
  if (!(bpm > 0) || f.energy_mean == null || f.energy_p90 == null || f.onset_density == null) return 'unsure';
  if (!person && (f.confidence_label === 'low' || f.half_double_risk === true)) return 'unsure';
  const { hype, upbeat, steady } = MOOD_LIMITS;
  if (bpm >= hype.bpmMin && f.onset_density >= hype.onsetMin && f.energy_p90 >= hype.p90Min) return 'hype';
  if (bpm >= upbeat.bpmMin && bpm <= upbeat.bpmMax && f.energy_mean >= upbeat.meanMin) return 'upbeat';
  if (bpm >= steady.bpmMin && f.energy_mean >= steady.meanMin) return 'steady';
  return 'calm';
}

/** Mood to the planner's existing styles. No new engine. */
export function styleForMood(m: Mood): Style {
  return m === 'hype' ? 'hype' : m === 'upbeat' ? 'punchy' : 'calm';
}

/**
 * Default cut rate for a mood. shortcut: SnapUnit has no 8-beat unit, so a calm cut above 120 BPM is 4 beats and the
 * planner's own min hold (2 s for calm) rounds it up; add an 8-beat unit if that proves too busy.
 */
export function snapForMood(m: Mood): SnapUnit {
  return m === 'hype' ? '1_beat' : m === 'upbeat' ? '2_beats' : '4_beats';
}
