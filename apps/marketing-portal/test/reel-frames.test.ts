import { PRESETS, STRENGTHS, boxOf, clampFraming, faceGuard, focusFromFaces, framesToSend, motionAsMove, moveFraming, presetMove, presetOf, swapMove, withFrames, zoomFraming } from '../lib/reel-frames';
import { fixedPlan, slideshowSpec, type Photo } from '../lib/reels';
import { parseView, type ReelDraft } from '../lib/reel-draft';
import { check, validate, planSchema, motionSafe, type Plan } from '@frys/reel-plan';

const photo = (id: string): Photo => ({ assetId: `a-${id}`, variantId: id, name: id, thumbUrl: null });

describe('framing maths', () => {
  it('keeps the window inside the photo', () => {
    expect(clampFraming({ cx: 0, cy: 1, zoom: 2 })).toEqual({ cx: 0.25, cy: 0.75, zoom: 2 });
    expect(clampFraming({ cx: 0.2, cy: 0.5, zoom: 9 }).zoom).toBe(2);
    expect(clampFraming({ cx: 0.2, cy: 0.5, zoom: 0.3 })).toEqual({ cx: 0.5, cy: 0.5, zoom: 1 });
  });
  it('box is 1/zoom wide and tall, inside the photo, 9:16 shape kept', () => {
    const b = boxOf({ cx: 0.5, cy: 0.5, zoom: 2 });
    expect(b).toEqual({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  });
  it('moves and zooms without leaving the photo', () => {
    expect(moveFraming({ cx: 0.5, cy: 0.5, zoom: 2 }, -1, 1)).toEqual({ cx: 0.25, cy: 0.75, zoom: 2 });
    expect(zoomFraming({ cx: 0.9, cy: 0.5, zoom: 1.2 }, 2).cx).toBe(0.75);
  });
});

describe('presets', () => {
  it('every preset at every strength is read back as itself', () => {
    for (const p of PRESETS) {
      for (const s of STRENGTHS) {
        const got = presetOf(presetMove(p.id, s.id));
        expect(got.preset).toBe(p.id);
        if (p.id !== 'still') expect(got.strength).toBe(s.id);
      }
    }
  });
  it('a dragged move is custom; pans slide edge to edge', () => {
    const m = presetMove('zoom_in', 'normal');
    expect(presetOf({ ...m, to: { ...m.to, cx: 0.6 } }).preset).toBe('custom');
    const pan = presetMove('pan_lr', 'strong');
    expect(pan.from.cx).toBeLessThan(0.5);
    expect(pan.to.cx).toBeGreaterThan(0.5);
    expect(swapMove(pan).from).toEqual(pan.to);
  });
  it('the Reel-wide motions have a move', () => {
    expect(presetOf(motionAsMove('zoom_in')).preset).toBe('zoom_in');
    expect(presetOf(motionAsMove('zoom_out')).preset).toBe('zoom_out');
    expect(presetOf(motionAsMove('still')).preset).toBe('still');
  });
});

describe('what is sent', () => {
  const ids = ['a', 'b', 'c'];
  const mv = presetMove('zoom_in');
  it('only photos in the Reel, and nothing when none is set', () => {
    expect(framesToSend(ids, { b: mv, z: mv })).toEqual({ b: mv });
    expect(framesToSend(ids, {})).toEqual({});
  });
  it('plain spec carries frames only when set', () => {
    const photos = ids.map(photo);
    expect((slideshowSpec(photos, [3000, 3000, 3000], 'zoom_in', 500, {}, {}) as any).spec.frames).toBeUndefined();
    expect((slideshowSpec(photos, [3000, 3000, 3000], 'zoom_in', 500, {}, { b: mv }) as any).spec.frames).toEqual({ b: mv });
  });
  it('preview plan and beat plan use the photo move, others keep theirs', () => {
    const p = fixedPlan(ids.map(photo), [3000, 3000, 3000], 500, 'zoom_in', { b: mv });
    expect(p.clips.map((c) => c.motion.type)).toEqual(['zoom_in', 'frames', 'zoom_in']);
    const body = withFrames({ request: {}, plan: p }, { b: mv });
    expect((body.plan as typeof p).clips[1].motion).toMatchObject({ type: 'frames', ease: 'in_out' });
    expect((body.plan as typeof p).clips[0].motion.type).toBe('zoom_in');
    expect(withFrames({ plan: p }, {})).toEqual({ plan: p });
  });
  it('a plan with frames passes the plan schema', () => {
    const p = fixedPlan(ids.map(photo), [3000, 3000, 3000], 500, 'zoom_in', { b: presetMove('pan_lr', 'strong') });
    expect(validate(planSchema, p as unknown as Plan)).toEqual([]);
    void check;
  });
});

describe('face guard', () => {
  const face = { left: 0.1, top: 0.4, width: 0.15, height: 0.15 };
  it('maps faces from the original to the Reel picture', () => {
    const f = focusFromFaces([face], { w: 2000, h: 2000 }, { x: 0, y: 0, w: 1125, h: 2000 });
    expect(f?.x).toBeCloseTo(200 / 1125, 5);
    expect(f?.w).toBeCloseTo(300 / 1125, 5);
    expect(focusFromFaces([], { w: 10, h: 10 }, { x: 0, y: 0, w: 5, h: 10 })).toBeNull();
  });
  it('is ok, risk (either end) or unknown', () => {
    const focus = { x: 0.1, y: 0.4, w: 0.15, h: 0.15 };
    const stay = { from: { cx: 0.5, cy: 0.5, zoom: 1 }, to: { cx: 0.2, cy: 0.48, zoom: 1.2 }, ease: 'in_out' as const };
    expect(faceGuard(stay, focus, motionSafe)).toBe('ok');
    expect(faceGuard({ ...stay, to: { cx: 0.8, cy: 0.5, zoom: 1.6 } }, focus, motionSafe)).toBe('risk');
    expect(faceGuard(swapMove({ ...stay, to: { cx: 0.8, cy: 0.5, zoom: 1.6 } }), focus, motionSafe)).toBe('risk');
    expect(faceGuard(stay, undefined, motionSafe)).toBe('unknown');
    expect(faceGuard(stay, focus)).toBe('unknown');
    expect(faceGuard(stay, null, motionSafe)).toBe('ok');
  });
});

describe('address and draft', () => {
  it('panel=motion is read, anything else is null', () => {
    expect(parseView('?step=timing&clip=abc&panel=motion')).toMatchObject({ clip: 'abc', panel: 'motion' });
    expect(parseView('?panel=other').panel).toBeNull();
  });
  it('an older draft without frames is still a draft shape', () => {
    const d: Pick<ReelDraft, 'frames'> = {};
    expect(d.frames).toBeUndefined();
  });
});
