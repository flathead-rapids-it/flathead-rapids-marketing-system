import { readFileSync } from 'fs';
import { join } from 'path';

const src = (f: string) => readFileSync(join(__dirname, '../components', f), 'utf8');

describe('recheck fixes C (source checks)', () => {
  it('needs the exact word LIVE, no lower case', () => {
    const s = src('objective/ItemSchedule.tsx');
    expect(s).toContain("typed.trim() !== 'LIVE'");
    expect(s).not.toContain("toUpperCase() !== 'LIVE'");
  });
  it('returns focus to the opener when the real-post dialogs close', () => {
    expect(src('objective/ItemSchedule.tsx')).toMatch(/opener\.current\?\.focus\(\)/);
    expect(src('objective/ItemSchedule.tsx')).toMatch(/confirmOpener\.current\?\.focus\(\)/);
    expect(src('objective/ItemPostNow.tsx')).toMatch(/cancelConfirm/);
    expect(src('objective/ItemPostNow.tsx')).not.toMatch(/Escape' && setConfirming/);
  });
  it('hides the bottom bar while the objective chooser is open', () => {
    expect(src('ReelDetail.tsx')).toContain('{!choosing && <ActionBar');
  });
  it('gives the info button a 44 px target', () => {
    expect(src('InfoIcon.tsx')).toContain('size-11');
  });
});
