import { moodFor, styleForMood, snapForMood, workingBpm, MOOD_RULE_CHECKED, type MoodInput } from '../src/mood';

const base: MoodInput = { bpm: 128, energy_mean: 70, energy_p90: 85, onset_density: 4.2, confidence_label: 'good', half_double_risk: false };

describe('moodFor', () => {
  it.each([
    ['hype: fast, busy, loud', base, 'hype'],
    ['upbeat: mid tempo, loud enough, not busy', { ...base, bpm: 118, onset_density: 2.5 }, 'upbeat'],
    ['upbeat: fast but not busy', { ...base, onset_density: 2 }, 'upbeat'],
    ['steady: 90 BPM, mid loudness', { ...base, bpm: 90, energy_mean: 50, energy_p90: 60, onset_density: 2 }, 'steady'],
    ['calm: slow', { ...base, bpm: 70, energy_mean: 50, onset_density: 1.2 }, 'calm'],
    ['calm: quiet', { ...base, bpm: 110, energy_mean: 30, energy_p90: 40, onset_density: 1.5 }, 'calm'],
    ['calm: very fast and quiet', { ...base, bpm: 170, energy_mean: 40, energy_p90: 55, onset_density: 2 }, 'calm'],
  ] as [string, MoodInput, string][])('%s', (_n, f, want) => expect(moodFor(f)).toBe(want));

  it('is unsure when the analysis is weak or numbers are missing', () => {
    expect(moodFor({ ...base, confidence_label: 'low' })).toBe('unsure');
    expect(moodFor({ ...base, half_double_risk: true })).toBe('unsure');
    expect(moodFor({ ...base, energy_mean: null })).toBe('unsure'); // analyzer version 1 row
    expect(moodFor({ ...base, bpm: 0 })).toBe('unsure');
  });

  it('a person BPM replaces the analyzer BPM and clears the half/double doubt', () => {
    expect(moodFor({ ...base, bpm: 140, bpm_person: 70, onset_density: 1.2, energy_mean: 50, half_double_risk: true })).toBe('calm');
    expect(moodFor({ ...base, bpm_person: 0 })).toBe('hype'); // 0 is not a value
  });

  it('stays unchecked until the 10-track check passes', () => {
    expect(MOOD_RULE_CHECKED).toBe(false);
  });
});

describe('mapping to the planner', () => {
  it('uses the existing styles and cut rates', () => {
    expect(['calm', 'steady', 'upbeat', 'hype'].map((m) => styleForMood(m as any))).toEqual(['calm', 'calm', 'punchy', 'hype']);
    expect(['calm', 'steady', 'upbeat', 'hype'].map((m) => snapForMood(m as any))).toEqual(['4_beats', '4_beats', '2_beats', '1_beat']);
  });

  it('workingBpm folds into 80 to 160', () => {
    expect(workingBpm(64)).toBe(128);
    expect(workingBpm(200)).toBe(100);
    expect(workingBpm(128.4)).toBe(128.4);
    expect(workingBpm(0)).toBe(0);
  });
});
