import { InvalidListError, jsonList } from '../src/json';

const parse = (s: string) => JSON.parse(s) as string[];

describe('jsonList', () => {
  it('returns a JSON array string for a list of text', () => {
    expect(jsonList(['goal', 'team'])).toBe('["goal","team"]');
  });

  it('accepts an empty list', () => {
    expect(jsonList([])).toBe('[]');
  });

  it('trims items and drops duplicates, keeping the first position', () => {
    expect(parse(jsonList([' goal ', 'team', 'goal', 'team ']))).toEqual(['goal', 'team']);
  });

  it('keeps unicode text intact', () => {
    expect(parse(jsonList(['gardien de but', 'ゴール']))).toEqual(['gardien de but', 'ゴール']);
  });

  it.each([
    ['a string', 'goal'],
    ['an object', { 0: 'goal' }],
    ['null', null],
    ['undefined', undefined],
    ['a number', 7],
  ])('rejects %s (not a list)', (_label, value) => {
    expect(() => jsonList(value, { label: 'tags' })).toThrow(new InvalidListError('tags must be a list'));
  });

  it.each([[[1]], [[null]], [[['nested']]], [[{ a: 1 }]], [['ok', 2]]])('rejects non-text items in %p', (value) => {
    expect(() => jsonList(value)).toThrow(/only text/);
  });

  it.each([[['']], [['   ']]])('rejects empty items in %p', (value) => {
    expect(() => jsonList(value)).toThrow(/empty/);
  });

  it('limits the number of items (default 50)', () => {
    expect(() => jsonList(Array.from({ length: 50 }, (_, i) => `t${i}`))).not.toThrow();
    expect(() => jsonList(Array.from({ length: 51 }, (_, i) => `t${i}`))).toThrow(/at most 50/);
  });

  it('limits item length (default 100)', () => {
    expect(() => jsonList(['a'.repeat(100)])).not.toThrow();
    expect(() => jsonList(['a'.repeat(101)])).toThrow(/at most 100/);
  });

  it('applies custom limits', () => {
    expect(() => jsonList(['a', 'b', 'c'], { max: 2 })).toThrow(/at most 2/);
    expect(() => jsonList(['abcd'], { maxLength: 3 })).toThrow(/at most 3/);
  });

  it('only allows listed items when a list is given', () => {
    const allowed = ['admin', 'volunteer'] as const;
    expect(parse(jsonList(['admin'], { allowed }))).toEqual(['admin']);
    expect(() => jsonList(['admin', 'root'], { allowed })).toThrow(/not allowed: root/);
  });

  it('checks the allowed list after trimming', () => {
    expect(parse(jsonList([' admin '], { allowed: ['admin'] }))).toEqual(['admin']);
  });

  it('names the field in every error message', () => {
    expect(() => jsonList('x', { label: 'allowed_uses' })).toThrow(/^allowed_uses /);
    expect(() => jsonList([1], { label: 'allowed_uses' })).toThrow(/^allowed_uses /);
  });

  it('throws an InvalidListError so routes can tell it from a crash', () => {
    expect(() => jsonList('x')).toThrow(InvalidListError);
  });

  it('output is safe to pass as a parameter: it is data, never SQL', () => {
    const out = jsonList(["x'); DROP TABLE users;--"]);
    expect(parse(out)).toEqual(["x'); DROP TABLE users;--"]);
  });
});
