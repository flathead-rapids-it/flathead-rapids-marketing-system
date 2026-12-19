/** @jest-environment node */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

// Guard: long text (a URL, a row of hashtags, one very long word) must wrap, so no page scrolls sideways on a phone.
// Tailwind's break-words is overflow-wrap:break-word. That keeps the min-content width at the longest word, so a grid or
// flex parent grows to fit it. globals.css must override it with overflow-wrap:anywhere.
const root = join(__dirname, '..');
const css = readFileSync(join(root, 'app', 'globals.css'), 'utf8');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx$/.test(f) ? [p] : [];
  });
}

describe('Today results', () => {
  // A grid with no explicit column is as wide as its widest nowrap child (a truncate caption), so Today grew to 1400 px.
  it('every grid in Results.tsx has a minmax(0,1fr) column and the caption can shrink', () => {
    const src = readFileSync(join(root, 'components', 'today', 'Results.tsx'), 'utf8');
    const grids = src.match(/className="[^"]*\bgrid\b[^"]*"/g) ?? [];
    for (const g of grids) {
      if (/\bgrid-cols-2\b/.test(g)) continue; // the number list: two equal columns
      expect(g).toContain('grid-cols-[minmax(0,1fr)]');
    }
    expect(src).toMatch(/min-w-0 max-w-full truncate/);
  });
});

describe('long text wraps', () => {
  it('globals.css makes .break-words overflow-wrap:anywhere, outside any @layer', () => {
    const m = css.match(/(^|\n)\.break-words\s*\{([^}]*)\}/);
    expect(m).not.toBeNull();
    expect(m![2]).toMatch(/overflow-wrap:\s*anywhere/);
    const before = css.slice(0, m!.index);
    // The rule must sit at top level: braces opened before it are all closed.
    expect((before.match(/\{/g) ?? []).length).toBe((before.match(/\}/g) ?? []).length);
  });

  it('globals.css lets a select shrink to its box', () => {
    const m = css.match(/\nselect,\s*label:has\(> select\)\s*\{([^}]*)\}/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/min-width:\s*0/);
    expect(m![1]).toMatch(/max-width:\s*100%/);
  });

  it('no component sets overflow-wrap:break-word by hand (it would undo the rule above)', () => {
    const bad = [...sources(join(root, 'app')), ...sources(join(root, 'components'))].filter((f) => /overflow-wrap:break-word/.test(readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });

  it('the Today post caption keeps its wrapping class', () => {
    const row = readFileSync(join(root, 'components', 'today', 'PostRow.tsx'), 'utf8');
    expect(row).toMatch(/className="break-words text-sm">\{post\.caption_start/);
  });
});
