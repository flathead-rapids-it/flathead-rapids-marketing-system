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
  /** The analyzer's own half/double doubt. Only used when there is no second finder number (older rows). */
  half_double_risk?: boolean | null;
  /** The two independent finders match within 3 percent after octave folding. false = they disagree, null = no second number. */
  bpm_agree?: boolean | null;
}

/**
 * Thresholds, in one place. Loudness (0-100, absolute) and note density (onsets per second) only: the BPM is not an input,
 * because BPM is the number the two finders most often disagree on by an octave. All values are proposals, unchecked.
 */
export const MOOD_LIMITS = {
  hype: { onsetMin: 4.5, p90Min: 80 },
  upbeat: { meanMin: 60 },
  steady: { meanMin: 45 },
} as const;

/** Tempo for the number shown, the BPM filter and the cut rate: one octave, 80 to 160. The raw value is kept elsewhere. */
export function workingBpm(bpm: number): number {
  if (!(bpm > 0)) return bpm;
  let b = bpm;
  while (b > 160) b /= 2;
  while (b < 80) b *= 2;
  return Math.round(b * 100) / 100;
}

/** Power-of-two factor (raw / folded): 2 when the grid is double-time of the working tempo, 0.5 when it is half-time, 1 when in range. */
export function octaveFactor(bpm: number): number {
  const w = workingBpm(bpm);
  if (!(bpm > 0) || !(w > 0)) return 1;
  return Math.pow(2, Math.round(Math.log2(bpm / w)));
}

/** The tempo to show: one number when the finders agree or there is only one, a low-high range when they disagree. */
export interface TempoView { low: number; high: number; mid: number; disagree: boolean }

export function tempoView(bpm: number, bpmSecond?: number | null, agree?: boolean | null): TempoView {
  const a = workingBpm(bpm);
  if (agree === false && typeof bpmSecond === 'number' && bpmSecond > 0) {
    const b = workingBpm(bpmSecond);
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    return { low, high, mid: Math.round(((low + high) / 2) * 100) / 100, disagree: true };
  }
  return { low: a, high: a, mid: a, disagree: agree === false };
}

/** First match wins. 'unsure' when the numbers are missing or cannot be trusted (weak analysis, or the two finders disagree). */
export function moodFor(f: MoodInput): MoodOrUnsure {
  const person = typeof f.bpm_person === 'number' && f.bpm_person > 0;
  if (!person && !(f.bpm > 0)) return 'unsure';
  if (f.energy_mean == null || f.energy_p90 == null || f.onset_density == null) return 'unsure';
  if (!person) {
    if (f.confidence_label === 'low' || f.bpm_agree === false) return 'unsure';
    if (f.bpm_agree == null && f.half_double_risk === true) return 'unsure'; // old row: no second finder to settle it
  }
  const { hype, upbeat, steady } = MOOD_LIMITS;
  if (f.onset_density >= hype.onsetMin && f.energy_p90 >= hype.p90Min) return 'hype';
  if (f.energy_mean >= upbeat.meanMin) return 'upbeat';
  if (f.energy_mean >= steady.meanMin) return 'steady';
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
