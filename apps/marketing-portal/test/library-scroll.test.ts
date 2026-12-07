import { readFileSync } from 'fs';
import { join } from 'path';

// The real check is test/e2e/library-scroll.mjs (headless Chrome). This guards the class structure.
const src = readFileSync(join(__dirname, '../components/Library.tsx'), 'utf8');

describe('Library detail panel scrolling', () => {
  it('locks the page while the panel is open', () => {
    expect(src).toContain('useScrollLock(!!open)');
  });
  it('the panel is the only scroller and does not chain scroll to the page', () => {
    const panel = src.split('\n').find((l) => l.includes('max-w-2xl') && l.includes('overflow-y-auto'));
    expect(panel).toContain('overscroll-contain');
  });
  it('gives focus back to the tile that opened it', () => {
    expect(src).toContain('opener.current');
  });
});
