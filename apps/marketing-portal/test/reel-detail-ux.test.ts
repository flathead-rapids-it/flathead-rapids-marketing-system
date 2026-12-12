import { readFileSync } from 'fs';
import { join } from 'path';
import { postReason } from '../lib/actionBar';

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('Reel page Post button', () => {
  it('says why it is off until the Reel is complete', () => {
    expect(postReason('complete')).toBeNull();
    expect(postReason('rendering')).toBe('Available when the Reel is ready.');
    expect(postReason('failed')).toMatch(/could not be made/);
  });
  it('sits in the action bar, with Duplicate on the left', () => {
    const s = read('components/ReelDetail.tsx');
    expect(s).toContain('<ActionBar');
    expect(s).toContain("label: 'Duplicate'");
    expect(s).not.toMatch(/>\s*Post this Reel\s*<\/button>/);
  });
  it('the objective list opens scrolled into view, and the ready notice exists', () => {
    const s = read('components/ReelDetail.tsx');
    expect(s).toContain('useReveal(choosingRef, choosing)');
    expect(s).toContain('The Reel is ready.');
    expect(s).toContain('You can leave');
  });
  it('delete uses the shared danger button, with a spinner', () => {
    const s = read('components/ReelDetail.tsx');
    expect(s).toContain('variant="danger"');
    expect(s).not.toContain('bg-red-700');
  });
});

describe('objective chooser', () => {
  it('has no bare Loading text and shows a spinner on the clicked row', () => {
    const s = read('components/objective/ReelToObjective.tsx');
    expect(s).not.toContain('Loading…</p>');
    expect(s).toContain('busyLabel="Adding…"');
  });
});
