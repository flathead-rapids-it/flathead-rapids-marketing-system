import { moodFor, styleForMood, snapForMood, workingBpm, octaveFactor, tempoView, MOOD_RULE_CHECKED, type MoodInput } from '../src/mood';

const base: MoodInput = { bpm: 128, energy_mean: 70, energy_p90: 85, onset_density: 5.2, confidence_label: 'good', half_double_risk: false };

describe('moodFor', () => {
  it.each([
    ['hype: busy and loud', base, 'hype'],
    ['upbeat: loud enough, not busy', { ...base, onset_density: 2.5 }, 'upbeat'],
    ['steady: mid loudness', { ...base, energy_mean: 50, energy_p90: 60, onset_density: 2 }, 'steady'],
    ['calm: quiet', { ...base, energy_mean: 30, energy_p90: 40, onset_density: 1.5 }, 'calm'],
  ] as [string, MoodInput, string][])('%s', (_n, f, want) => expect(moodFor(f)).toBe(want));

  it('does not use the BPM: half, normal and double time give the same mood', () => {
    for (const bpm of [64, 128, 256]) expect(moodFor({ ...base, bpm, bpm_agree: true })).toBe('hype');
  });

  it('is unsure when the analysis is weak, the finders disagree or numbers are missing', () => {
    expect(moodFor({ ...base, confidence_label: 'low' })).toBe('unsure');
    expect(moodFor({ ...base, bpm_agree: false })).toBe('unsure');
    expect(moodFor({ ...base, energy_mean: null })).toBe('unsure'); // analyzer version 1 row
    expect(moodFor({ ...base, bpm: 0 })).toBe('unsure');
  });

  it('the analyzer half/double doubt only counts when there is no second finder number', () => {
    expect(moodFor({ ...base, half_double_risk: true })).toBe('unsure'); // old row
    expect(moodFor({ ...base, half_double_risk: true, bpm_agree: true })).toBe('hype'); // two finders agree: doubt settled
  });

  it('a person BPM clears the doubt', () => {
    expect(moodFor({ ...base, bpm_person: 70, bpm_agree: false, half_double_risk: true })).toBe('hype');
  });

  it('stays unchecked until a person checks the mood', () => {
    expect(MOOD_RULE_CHECKED).toBe(false);
  });
});

describe('tempoView', () => {
  it('one folded number when the finders agree or there is one finder', () => {
    expect(tempoView(64, 128, true)).toEqual({ low: 128, high: 128, mid: 128, disagree: false });
    expect(tempoView(170, null, null)).toEqual({ low: 85, high: 85, mid: 85, disagree: false });
  });
  it('a range when they disagree', () => {
    expect(tempoView(93.67, 142.86, false)).toEqual({ low: 93.67, high: 142.86, mid: 118.27, disagree: true });
    expect(tempoView(100, null, false).disagree).toBe(true); // no second number to build a range from
  });
});

describe('octaveFactor', () => {
  it('is 1 inside 80-160 and a power of two outside', () => {
    expect([120, 80, 160, 170, 60, 40, 330].map(octaveFactor)).toEqual([1, 1, 1, 2, 0.5, 0.5, 4]);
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
