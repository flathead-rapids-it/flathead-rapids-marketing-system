import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(__dirname, '../components/ReelBuilder.tsx'), 'utf8');

describe('Media step in the maker', () => {
  it('gives Suggest the photos already picked', () => {
    expect(src).toContain('current={pickedPhotos}');
  });
  it('Next says why it is off: the picked count, or pick a video', () => {
    expect(src).toContain('mediaReason(shownPane, pickedPhotos.length, MIN_PHOTOS)');
    expect(src).toContain("'Pick a video to go on.'");
  });
  it('the photo preparation wait sits in the bar with a Cancel that stops the loop', () => {
    expect(src).toContain('cancelPrep.current = true');
    expect(src).toContain('if (cancelPrep.current) return');
  });
  it('uses the shared button styles, no local copies', () => {
    expect(src).not.toMatch(/^const (btn|primary) =/m);
    expect(src).toContain("from './ui'");
  });
});
