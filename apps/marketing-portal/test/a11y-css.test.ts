/** @jest-environment node */
import { readFileSync } from 'fs';
import { join } from 'path';

// Guard only: this proves the rule is present, not that focus is visible on a phone (that is a manual check).
const css = readFileSync(join(__dirname, '..', 'app', 'globals.css'), 'utf8');

describe('globals.css focus padding', () => {
  it('pads document scroll by the tab bar and the extra variable', () => {
    const m = css.match(/html\s*\{[^}]*scroll-padding-bottom:\s*([^;]+);/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain('--tabbar-space');
    expect(m![1]).toContain('--focus-extra-bottom');
  });

  it('defaults the extra padding to zero', () => {
    expect(css).toMatch(/--focus-extra-bottom:\s*0px/);
  });
});
