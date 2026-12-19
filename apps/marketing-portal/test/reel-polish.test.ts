import { readFileSync } from 'fs';
import { join } from 'path';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

// Behaviour of these was checked in headless Chrome (a harness page with the real VideoBeatPlan); these keep the wiring from slipping.
describe('speed lane polish', () => {
  const plan = src('components/beat/VideoBeatPlan.tsx');
  it('has Undo and Redo for speed edits, with Ctrl/Cmd+Z, Shift+Z and Y, and not while typing in a field', () => {
    expect(plan).toContain('Undo speed edit');
    expect(plan).toContain('Redo speed edit');
    expect(plan).toContain("window.addEventListener('keydown', onKey)");
    expect(plan).toContain("closest?.('input, select, textarea");
  });
  it('a new suggestion or the plain trim starts a new history', () => {
    expect(plan.match(/resetHist\(\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it('drops ramp and panel from the address when there is no plan', () => {
    expect(plan).toContain('rampId && (!plan ||');
  });
  it('the lane label stays at the left edge of the scrolled timeline, and chips use the same short ID as the lane', () => {
    const lane = src('components/beat/SpeedLane.tsx');
    expect(lane).toContain('sticky left-1');
    expect(lane).toContain('Speed change ${shortId(r.id)}');
    expect(plan).toContain('Speed change ${shortId(picked.id)}');
  });
});

describe('photo timeline polish', () => {
  const tl = src('components/SlideshowTimeline.tsx');
  it('closes the motion panel and clears it from the address when its photo is gone', () => {
    expect(tl).toContain('if (motionId && mIdx < 0) { setMotionId(null); setParams({ panel: null }); }');
  });
  it('its Undo and Redo say what they undo', () => {
    expect(tl).toContain('aria-label="Undo timeline edit"');
    expect(tl).toContain('aria-label="Redo timeline edit"');
  });
});
