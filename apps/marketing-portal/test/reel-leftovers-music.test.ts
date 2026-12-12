import { readFileSync } from 'fs';
import { join } from 'path';
import { BEAT_SKIPPED, beatFailText } from '../lib/reels';

const src = readFileSync(join(__dirname, '../components/ReelBuilder.tsx'), 'utf8');

describe('music step leftovers', () => {
  it('words a skipped beat differently from a failed one', () => {
    expect(beatFailText(BEAT_SKIPPED)).toContain('skipped');
    expect(beatFailText('boom')).toContain('Could not read the beat: boom');
  });
  it('shows elapsed seconds, Skip and Undo', () => {
    expect(src).toContain('Finding the beats (${beatSecs} s)');
    expect(src).toContain('Skip the beats');
    expect(src).toContain('Song removed:');
  });
  it('mounts the picker only after the address is read, so a shared link keeps its filters', () => {
    expect(src).toContain('{ready && <MusicPicker');
  });
});
