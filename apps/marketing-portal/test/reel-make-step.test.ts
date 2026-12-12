import { readFileSync } from 'fs';
import { join } from 'path';
import { makePrimary } from '../lib/actionBar';

const src = readFileSync(join(__dirname, '../components/ReelBuilder.tsx'), 'utf8');

describe('Make step button', () => {
  it('is busy with its own label while sending', () => {
    const p = makePrimary({ starting: true, timingOk: true, onMake: () => {} });
    expect(p).toMatchObject({ label: 'Make the Reel', busy: true, busyLabel: 'Making…', disabled: false, reason: null });
  });
  it('is disabled with a reason when timing is not valid', () => {
    const p = makePrimary({ starting: false, timingOk: false, onMake: () => {} });
    expect(p.disabled).toBe(true);
    expect(p.reason).toMatch(/Timing/);
  });
  it('lives in the action bar, not in the page, and a double tap is guarded', () => {
    expect(src).toContain('makePrimary(');
    expect(src).not.toMatch(/>\s*Make the Reel\s*<\/button>/);
    expect(src).toContain('if (makingRef.current) return');
  });
  it('the error shows inside the Make section with what is safe', () => {
    expect(src).toContain('Nothing was made. Your choices are kept.');
    expect(src).toContain("step !== 'render' && <Wait active={false} message=\"\" error={error}");
  });
});
