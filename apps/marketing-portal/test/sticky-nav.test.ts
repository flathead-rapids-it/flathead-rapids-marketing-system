import { readFileSync } from 'fs';
import { join } from 'path';

// The real check is test/e2e/sticky-nav.mjs (headless Chrome). This guards the class structure.
const src = readFileSync(join(__dirname, '../components/Shell.tsx'), 'utf8');
const nav = src.match(/<nav aria-label="Main, desktop" className="([^"]+)"/)?.[1] ?? '';

describe('desktop left nav stays in view', () => {
  it('is sticky, as tall as the screen, and scrolls inside itself', () => {
    for (const c of ['md:sticky', 'md:top-0', 'md:h-dvh', 'md:self-start', 'md:overflow-y-auto', 'md:overscroll-contain']) expect(nav).toContain(c);
  });
  it('stays hidden on phones, where the bottom tab bar takes over', () => {
    expect(nav.split(' ')).toContain('hidden');
    expect(nav).toContain('md:flex');
  });
  it('keeps the width the fixed bulk bar offsets by', () => {
    expect(nav).toContain('w-56');
  });
});
