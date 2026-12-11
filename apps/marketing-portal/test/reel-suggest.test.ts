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
