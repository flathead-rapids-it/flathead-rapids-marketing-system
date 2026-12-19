import { readFileSync } from 'fs';
import { join } from 'path';
import { keyboardInset } from '../components/useKeyboardInset';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('keyboardInset', () => {
  test('no keyboard: the address bar moving is not a keyboard', () => {
    expect(keyboardInset(780, 780, 0)).toBe(0);
    expect(keyboardInset(780, 740, 0)).toBe(0);
  });
  test('keyboard open: the covered height', () => {
    expect(keyboardInset(780, 440, 0)).toBe(340);
    expect(keyboardInset(780, 440, 20)).toBe(320);
  });
});

describe('phone bottom stack', () => {
  test('both bars sit at the keyboard or the tab bar, never at two different offsets', () => {
    for (const f of ['components/ActionBar.tsx', 'components/objective/BulkBar.tsx']) {
      const s = read(f);
      expect(s).toContain('bottom-[var(--bar-bottom,var(--tabbar-h))]');
      expect(s).toContain('useKeyboardInset()');
      expect(s).not.toContain('--tabbar-space');
    }
  });
  test('the action bar is slim on a phone and keeps its desktop padding', () => {
    const s = read('components/ActionBar.tsx');
    expect(s).toContain('py-1 ');
    expect(s).toContain('md:py-2');
  });
  test('an open post shrinks the objective header on phones only', () => {
    const s = read('components/objective/ObjectiveDetail.tsx');
    expect(s).toContain("tab === 'posts' && !!itemParam");
    expect(s).toContain("'max-md:hidden'");
    expect(s).not.toMatch(/onPost \? 'hidden'/);
  });
  test('the post screen has one Back on a phone and one on desktop', () => {
    const s = read('components/objective/ItemView.tsx');
    expect(s.match(/← All posts/g)).toHaveLength(2);
    expect(s).toContain('max-md:hidden');
    expect(s).toContain('md:hidden');
  });
});
