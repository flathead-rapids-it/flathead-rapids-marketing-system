import { readFileSync } from 'fs';
import { join } from 'path';

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('staff sign-in section', () => {
  it('has its own labelled section and keeps the sign-in handlers', () => {
    const src = read('components/AccountBar.tsx');
    expect(src).toContain('Flathead Rapids employees and board members');
    expect(src).toContain('aria-labelledby="staff-signin-heading"');
    expect(src).toContain('onClick={signIn}');
    expect(src).toContain('safe-area-inset-bottom');
    expect(src).toContain('min-h-12');
  });

  it('sits at the bottom of the page, after the uploader and before the footer', () => {
    const page = read('app/page.tsx');
    expect(page.indexOf('<Uploader')).toBeLessThan(page.indexOf('<AccountBar'));
    expect(page.indexOf('<AccountBar')).toBeLessThan(page.indexOf('<footer'));
    expect(read('components/Uploader.tsx')).not.toContain('AccountBar');
  });
});
