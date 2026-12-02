import { isUnscreened, actionFor, afterRemoval, levelOf, move, scoresOf, topScore } from '../lib/review';

describe('scores', () => {
  const item = { score_explicit: '12.50', score_violence: 61, score_hate: null };

  it('reads the database strings as numbers, and empty as 0', () => {
    expect(scoresOf(item).map((s) => s.value)).toEqual([12.5, 61, 0]);
  });

  it('finds the worst score', () => expect(topScore(item)).toEqual({ label: 'Violence', value: 61 }));

  it.each([
    [95, 'high'],
    [90, 'high'],
    [89.9, 'medium'],
    [50, 'medium'],
    [49, 'low'],
    [0, 'low'],
  ])('%s is %s, matching the guard service cut-offs', (score, level) => expect(levelOf(score)).toBe(level));
});

describe('keyboard', () => {
  it.each([
    ['ArrowDown', 'next'],
    ['j', 'next'],
    ['ArrowUp', 'prev'],
    ['k', 'prev'],
    ['a', 'approve'],
    ['r', 'reject'],
    ['x', 'toggle'],
    ['q', null],
  ])('%s -> %s', (key, action) => expect(actionFor({ key }, false)).toBe(action));

  it('does nothing while typing a note', () => expect(actionFor({ key: 'a' }, true)).toBeNull());
  it('leaves Ctrl+R and Cmd+A to the browser', () => {
    expect(actionFor({ key: 'r', ctrlKey: true }, false)).toBeNull();
    expect(actionFor({ key: 'a', metaKey: true }, false)).toBeNull();
  });
});

describe('cursor', () => {
  it('stays inside the list', () => {
    expect(move(0, 3, -1)).toBe(0);
    expect(move(2, 3, 1)).toBe(2);
    expect(move(1, 3, 1)).toBe(2);
    expect(move(0, 0, 1)).toBe(0);
  });

  const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));

  it('lands on the next remaining item after a decision', () => {
    expect(afterRemoval(items, new Set(['b']), 'b')).toEqual({ items: [{ id: 'a' }, { id: 'c' }, { id: 'd' }], index: 1 });
  });

  it('lands on the last item when the end was removed', () => {
    expect(afterRemoval(items, new Set(['d']), 'd').index).toBe(2);
  });

  it('keeps the cursor on the current item when others go', () => {
    expect(afterRemoval(items, new Set(['a', 'b']), 'c')).toEqual({ items: [{ id: 'c' }, { id: 'd' }], index: 0 });
  });

  it('handles an emptied queue', () => expect(afterRemoval(items, new Set(['a', 'b', 'c', 'd']), 'a')).toEqual({ items: [], index: 0 }));
});

describe('unscreened files', () => {
  it('has no scores at all', () => expect(isUnscreened({ score_explicit: null, score_violence: null, score_hate: null })).toBe(true));
  it('a real 0 score is screened', () => expect(isUnscreened({ score_explicit: 0, score_violence: '0.00', score_hate: null })).toBe(false));
});
