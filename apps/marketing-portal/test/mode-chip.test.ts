import { MODE_LABEL, modeOf } from '../lib/campaigns';

describe('modeOf', () => {
  it('defaults to practice', () => {
    expect(modeOf([])).toBe('practice');
    expect(modeOf([true, true])).toBe('practice');
  });
  it('is live only when every row is live', () => {
    expect(modeOf([false, false])).toBe('live');
  });
  it('is mixed when rows differ', () => {
    expect(modeOf([true, false])).toBe('mixed');
  });
  it('paused wins', () => {
    expect(modeOf([false], true)).toBe('paused');
  });
});

describe('MODE_LABEL', () => {
  it('only the live label says it posts publicly, and practice never does', () => {
    expect(MODE_LABEL.practice).toMatch(/nothing is posted/);
    expect(MODE_LABEL.practice).not.toMatch(/publicly/);
    expect(MODE_LABEL.live).toMatch(/publicly/);
    expect(MODE_LABEL.live).not.toMatch(/practice/i);
  });
});
