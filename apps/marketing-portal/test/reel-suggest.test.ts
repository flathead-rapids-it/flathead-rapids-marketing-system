import { DEFAULT_SUGGEST, SUGGEST_MOODS, droppedNote, parseMood, parseSuggestCount } from '../lib/reel-suggest';

describe('suggest photos helpers', () => {
  it('reads only known moods from the address', () => {
    expect(SUGGEST_MOODS.map((m) => m.id)).toEqual(['hype', 'joyful', 'calm']);
    expect(parseMood('calm')).toBe('calm');
    expect(parseMood('CALM')).toBeNull();
    expect(parseMood(null)).toBeNull();
  });

  it('keeps the count between 3 and 12, else 10', () => {
    expect(parseSuggestCount('6')).toBe(6);
    expect(parseSuggestCount('3')).toBe(3);
    expect(parseSuggestCount('12')).toBe(12);
    for (const bad of ['2', '13', '4.5', 'x', '', null]) expect(parseSuggestCount(bad)).toBe(DEFAULT_SUGGEST);
  });

  it('says in plain words what was left out', () => {
    expect(droppedNote({})).toBeNull();
    expect(droppedNote({ not_scanned: 3, blurry: 1, no_features: 0 })).toBe('Left out: 3 not scanned for faces yet, 1 too blurry.');
  });
});

describe('photo count follows the pace', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { derivedCount, fewPhotosNote, parseManualCount } = require('../lib/reel-suggest');
  it('a calm song needs fewer photos than a joyful one for the same length', () => {
    const calm = derivedCount({ style: 'calm', bpm: 100, lengthMs: 20_000 }, null, 30_000);
    const joy = derivedCount({ style: 'punchy', bpm: 100, lengthMs: 20_000 }, null, 30_000);
    expect(calm.count).toBeLessThan(joy.count);
  });
  it('without a song pace it follows the chosen photo mood', () => {
    expect(derivedCount(null, 'hype', 30_000).style).toBe('hype');
    expect(derivedCount(null, null, 30_000)).toBeNull();
  });
  it('a typed count is kept only when valid', () => {
    expect(parseManualCount('7')).toBe(7);
    expect(parseManualCount('40')).toBeNull();
    expect(parseManualCount(null)).toBeNull();
  });
  it('says plainly when the Library has too few photos', () => {
    expect(fewPhotosNote(12, 12, 'hype')).toBeNull();
    expect(fewPhotosNote(5, 12, 'hype')).toMatch(/never twice in a row/);
    expect(fewPhotosNote(2, 6, 'calm')).toMatch(/shorter/);
  });
});
