import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { columnsOf, nextGridIndex, tabStop } from '../lib/photoGrid';

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('photo grid keys', () => {
  it('moves by one, by row, and to the ends', () => {
    expect(nextGridIndex('ArrowRight', 0, 10, 3)).toBe(1);
    expect(nextGridIndex('ArrowLeft', 0, 10, 3)).toBe(0);
    expect(nextGridIndex('ArrowDown', 1, 10, 3)).toBe(4);
    expect(nextGridIndex('ArrowUp', 4, 10, 3)).toBe(1);
    expect(nextGridIndex('ArrowUp', 1, 10, 3)).toBe(0);
    expect(nextGridIndex('Home', 7, 10, 3)).toBe(0);
    expect(nextGridIndex('End', 2, 10, 3)).toBe(9);
    expect(nextGridIndex('ArrowRight', 9, 10, 3)).toBe(9);
  });
  it('Down from a row above a short last row lands on the last tile; from the last row it stays', () => {
    expect(nextGridIndex('ArrowDown', 7, 9, 3)).toBe(8);
    expect(nextGridIndex('ArrowDown', 8, 9, 3)).toBe(8);
    expect(nextGridIndex('ArrowDown', 7, 8, 3)).toBe(7);
  });
  it('ignores other keys and an empty grid', () => {
    expect(nextGridIndex('a', 0, 10, 3)).toBeNull();
    expect(nextGridIndex('Tab', 0, 10, 3)).toBeNull();
    expect(nextGridIndex('ArrowRight', 0, 0, 3)).toBeNull();
  });
  it('counts columns from tile tops and keeps one Tab stop', () => {
    expect(columnsOf([0, 0, 0, 120, 120])).toBe(3);
    expect(columnsOf([0, 0])).toBe(2);
    expect(columnsOf([])).toBe(1);
    expect([0, 1, 2].map((i) => tabStop(i, 1))).toEqual([-1, 0, -1]);
  });
});

describe('PhotoPicker and AddItem source rules', () => {
  const p = src('components/objective/PhotoPicker.tsx');
  it('has one Tab stop per tile, no ID box per tile, and an ID chip for the chosen photo', () => {
    expect(p).toContain('tabIndex={tabStop(');
    expect(p).toContain('onKeyDown={(e) => onGridKey(e, i)}');
    expect(p.match(/<IdChip/g)?.length).toBe(1);
    expect(p).toContain('shortId(a.id)');
  });
  it('keeps Escape, focus return and a Tab trap', () => {
    const sheet = src('components/PickerSheet.tsx');
    expect(p).toContain('<PickerSheet title="Choose a photo" onClose={onCancel}');
    expect(sheet).toContain("e.key === 'Escape'");
    expect(sheet).toContain('opener?.focus?.()');
    expect(sheet).toContain("e.key !== 'Tab'");
    expect(sheet).toContain('n.tabIndex >= 0');
  });
  it('spinners respect reduced motion; no bare animate-spin', () => {
    expect(p).toContain('motion-safe:animate-spin');
    expect(p.replace(/motion-safe:animate-spin/g, '')).not.toContain('animate-spin');
  });
  it('shows no consent text', () => {
    expect(p.toLowerCase()).not.toContain('consent');
    expect(src('components/objective/AddItem.tsx').toLowerCase()).not.toContain('consent is not');
  });
  it('checkboxes in the add form are at least 24 px', () => {
    const a = src('components/objective/AddItem.tsx');
    expect(a).toContain('className="size-6"');
    expect(a).not.toContain('className="size-5"');
  });
});
