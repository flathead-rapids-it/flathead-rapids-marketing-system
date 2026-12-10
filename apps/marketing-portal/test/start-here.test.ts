import { NO_FILTERS } from '../lib/library';
import { dismissTips, emptyKind, resetTips, showTips, tipKey, type TipStore } from '../lib/startHere';

const memory = (): TipStore => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
const blocked: TipStore = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};

describe('Library empty state choice', () => {
  it('no filters means no photos yet', () => expect(emptyKind(NO_FILTERS)).toBe('none'));
  it('the Hidden view alone means nothing is hidden', () => expect(emptyKind({ ...NO_FILTERS, hidden: true })).toBe('nothing-hidden'));
  it.each([{ q: 'goal' }, { collection: 'c1' }, { tags: 'Goal' }, { hidden: true, q: 'x' }])('filters %o mean filters hide everything', (p) =>
    expect(emptyKind({ ...NO_FILTERS, ...p })).toBe('filtered')
  );
  it('sort alone is not a filter', () => expect(emptyKind({ ...NO_FILTERS, dateBy: 'added' })).toBe('none'));
});

describe('First-run card flag', () => {
  const key = tipKey('library', 'acc1');
  it('shows once, hides after dismiss, returns after reset', () => {
    const s = memory();
    expect(showTips(s, key)).toBe(true);
    dismissTips(s, key);
    expect(showTips(s, key)).toBe(false);
    resetTips(s, key);
    expect(showTips(s, key)).toBe(true);
  });
  it('keeps one flag per person', () => {
    const s = memory();
    dismissTips(s, key);
    expect(showTips(s, tipKey('library', 'acc2'))).toBe(true);
  });
  it('shows the card and does not crash when storage is blocked or missing', () => {
    expect(showTips(blocked, key)).toBe(true);
    expect(() => dismissTips(blocked, key)).not.toThrow();
    expect(() => resetTips(blocked, key)).not.toThrow();
    expect(showTips(null, key)).toBe(true);
  });
});
