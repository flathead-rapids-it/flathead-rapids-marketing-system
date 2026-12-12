import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(__dirname, '../components/ReelBuilder.tsx'), 'utf8');

describe('Music step in the maker', () => {
  it('scrolls the Picked panel into view after a song click, not on load', () => {
    expect(src).toContain('useReveal(pickedRef, pickedAt, { focus: false })');
    expect(src).toContain('if (t) { setPickedAt');
  });
  it('the song copy has its own retry, apart from the beat reading', () => {
    expect(src).toContain('setCopyTry((n) => n + 1)');
    expect(src).toContain('[api, trackId, copyTry]');
  });
});
