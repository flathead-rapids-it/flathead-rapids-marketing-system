import { readFileSync } from 'fs';
import { join } from 'path';
import { easeAt, motionSafe } from '../src/motion';
import { motionAt } from '../src/preview';
import { planSchema } from '../src/schemas';
import { validate } from '../src/validate';
import type { Ease, Focus, Motion, Plan } from '../src/types';

const EASES: Ease[] = ['linear', 'in', 'out', 'in_out'];
const frames = (from: [number, number, number], to: [number, number, number], ease: Ease = 'in_out'): Motion => ({
  type: 'frames', from: { cx: from[0], cy: from[1], zoom: from[2] }, to: { cx: to[0], cy: to[1], zoom: to[2] }, ease,
});

describe('easeAt', () => {
  it.each(EASES)('%s starts at 0, ends at 1 and never goes down', (e) => {
    expect(easeAt(e, 0)).toBe(0);
    expect(easeAt(e, 1)).toBe(1);
    let prev = 0;
    for (let i = 1; i <= 100; i++) {
      const v = easeAt(e, i / 100);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe('frames motionAt', () => {
  it('hits the start and end framing exactly', () => {
    const m = frames([0.5, 0.5, 1.1], [0.6, 0.5, 1.3]);
    const a = motionAt(m, 0, 31, 0);
    const b = motionAt(m, 30, 31, 0);
    expect(a.zoom).toBeCloseTo(1.1, 9);
    expect(a.originX).toBeCloseTo(0.5 - 0.5 / 1.1, 9);
    expect(b.zoom).toBeCloseTo(1.3, 9);
    expect(b.originX).toBeCloseTo(0.6 - 0.5 / 1.3, 9);
  });
  it('keeps the window inside the photo for any framing, ease and frame', () => {
    for (const e of EASES) {
      for (const [fx, fy, tx, ty] of [[0, 0, 1, 1], [1, 1, 0, 0], [0.5, 0.5, 0.5, 0.5], [0, 1, 1, 0]]) {
        const m = frames([fx, fy, 1.7], [tx, ty, 3], e);
        for (let on = 0; on < 40; on++) {
          const r = motionAt(m, on, 40, 0);
          expect(r.originX).toBeGreaterThanOrEqual(0);
          expect(r.originY).toBeGreaterThanOrEqual(0);
          expect(r.originX + 1 / r.zoom).toBeLessThanOrEqual(1 + 1e-9);
          expect(r.originY + 1 / r.zoom).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    }
  });
  it('a linear frames move equals the old pan at the same scale', () => {
    const pan: Motion = { type: 'pan', scale: 1.2, from: { x: 0.4, y: 0.5 }, to: { x: 0.6, y: 0.5 } };
    const f = frames([0.4, 0.5, 1.2], [0.6, 0.5, 1.2], 'linear');
    for (let on = 0; on < 30; on++) expect(motionAt(f, on, 30, 0)).toEqual(motionAt(pan, on, 30, 0));
  });
});

describe('face-safe check', () => {
  const face: Focus = { x: 0.1, y: 0.4, w: 0.15, h: 0.15 };
  it('passes when both ends keep the face inside', () => {
    expect(motionSafe(frames([0.5, 0.5, 1], [0.2, 0.48, 1.2]), face)).toBe(true);
  });
  it('fails when only the end breaks it', () => {
    expect(motionSafe(frames([0.5, 0.5, 1], [0.8, 0.5, 1.6]), face)).toBe(false);
  });
  it('fails when only the start breaks it (zoom out)', () => {
    expect(motionSafe(frames([0.8, 0.5, 1.6], [0.5, 0.5, 1]), face)).toBe(false);
  });
  it('zoom_in with from above to is checked at the start too', () => {
    const out: Motion = { type: 'zoom_in', from: 1.8, to: 1, anchor: { x: 0.9, y: 0.5 } };
    expect(motionSafe(out, face)).toBe(false);
    expect(motionSafe({ type: 'zoom_in', from: 1, to: 1.08, anchor: { x: 0.5, y: 0.5 } }, face)).toBe(true);
  });
});

describe('schema', () => {
  const plan = JSON.parse(readFileSync(join(__dirname, 'golden', 'slideshow-calm.json'), 'utf8')) as Plan;
  it('accepts a plan with a frames clip and refuses a bad one', () => {
    const ok = { ...plan, clips: plan.clips.map((c, i) => (i === 0 ? { ...c, motion: frames([0.5, 0.5, 1], [0.4, 0.5, 1.2]) } : c)) };
    expect(validate(planSchema, ok)).toEqual([]);
    const bad = { ...plan, clips: plan.clips.map((c, i) => (i === 0 ? { ...c, motion: frames([0.5, 0.5, 1], [0.4, 0.5, 1.2], 'bounce' as Ease) } : c)) };
    expect(validate(planSchema, bad).length).toBeGreaterThan(0);
  });
});
