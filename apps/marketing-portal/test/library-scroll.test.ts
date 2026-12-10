import { readFileSync } from 'fs';
import { join } from 'path';
import { gridClass } from '../lib/density';

// The real check is test/e2e/library-scroll.mjs (headless Chrome). This guards the class structure.
// The page was split in U1: the page, the panel and the grid are three files.
const src = ['Library', 'LibraryDetail', 'LibraryGrid'].map((f) => readFileSync(join(__dirname, `../components/${f}.tsx`), 'utf8')).join('\n');

describe('Library detail panel scrolling', () => {
  it('locks the page while the panel is open', () => {
    expect(src).toContain('useScrollLock(!!open || sheet || help)');
  });
  it('the panel is the only scroller and does not chain scroll to the page', () => {
    const panel = src.split('\n').find((l) => l.includes('max-w-2xl') && l.includes('overflow-y-auto'));
    expect(panel).toContain('overscroll-contain');
  });
  it('gives focus back to the tile that opened it', () => {
    expect(src).toContain('opener.current');
  });
});

describe('Library deep link (I-1)', () => {
  it('keeps the scroll lock for the sheet too and opens by ?asset=', () => {
    expect(src).toContain("useQueryParam('asset')");
    expect(src).toContain('useScrollLock(!!open || sheet || help)');
    expect(src).toContain("setAssetId(a.id, 'push')");
  });
  it('shows the ID chip, copy link and Not found', () => {
    expect(src).toContain('<IdChip id={asset.id}');
    expect(src).toContain('<CopyLink');
    expect(src).toContain('<NotFound');
  });
  it('uses two columns on a phone', () => {
    expect(src).toContain('gridClass(density)');
    expect(gridClass('comfortable')).toMatch(/^grid-cols-2 /);
    expect(gridClass('compact')).toMatch(/^grid-cols-2 /);
  });
});
