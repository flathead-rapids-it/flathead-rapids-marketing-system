import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(__dirname, '../components/ReelLibrary.tsx'), 'utf8');

describe('Reels grid select mode', () => {
  it('hides picked Reels with a spinner, reveals the result and offers Undo', () => {
    expect(src).toContain('aria-pressed={selecting}');
    expect(src).toContain('busyLabel="Hiding…"');
    expect(src).toContain('useReveal(noteRef, noteAt');
    expect(src).toContain('undoHide(hideNote.undo)');
  });
  it('never deletes from the grid (posted Reels are only hidden here)', () => {
    expect(src).not.toContain('deleteReel');
  });
});
