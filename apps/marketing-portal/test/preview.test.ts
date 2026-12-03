import { audioStart, contextNow, frameForMs, reelMsAt, silentClock, smoothToward, totalMsOf } from '../lib/preview/clock';
import { SAFE_AREA, STORY_AR, coverWindow, cropAtZoom, cropImageBox, dragCrop, drawFrame, layerSource, outsideLayout, pinchCrop, safeAreaBox, wheelFactor, zoomCrop, zoomOf, type Frame, type Source } from '../lib/preview/draw';

describe('clock math', () => {
  it('starts the song at the Reel position plus the offset', () => {
    expect(audioStart(2000, 500)).toEqual({ delaySec: 0, offsetSec: 2.5 });
    expect(audioStart(2000, -3000)).toEqual({ delaySec: 1, offsetSec: 0 });
    expect(audioStart(0, 0)).toEqual({ delaySec: 0, offsetSec: 0 });
  });
  it('reads the heard context time from getOutputTimestamp, else from currentTime minus latency', () => {
    expect(contextNow({ contextTime: 5, performanceTime: 1000 }, 1250, 9, 0.1)).toBeCloseTo(5.25, 9);
    expect(contextNow({ contextTime: 0, performanceTime: 0 }, 1250, 9, 0.1)).toBeCloseTo(8.9, 9);
    expect(contextNow({}, 0, 0.05, 0.1)).toBe(0);
  });
  it('turns context time into Reel time', () => {
    expect(reelMsAt(12.5, 10, 4000)).toBe(6500);
  });
  it('rounds to a frame and holds the last frame', () => {
    expect(frameForMs(0, 120)).toBe(0);
    expect(frameForMs(1000, 120)).toBe(30);
    expect(frameForMs(16, 120)).toBe(0);
    expect(frameForMs(17, 120)).toBe(1);
    expect(frameForMs(99999, 120)).toBe(119);
    expect(frameForMs(-5, 120)).toBe(0);
    expect(totalMsOf(120)).toBe(4000);
  });
  it('smooths toward the audio clock and snaps on a big gap', () => {
    const a = smoothToward(1000, 1100, 16);
    expect(a).toBeGreaterThan(1000);
    expect(a).toBeLessThan(1100);
    expect(smoothToward(1000, 1100, 100000)).toBeCloseTo(1100, 3);
    expect(smoothToward(1000, 5000, 16)).toBe(5000);
    expect(smoothToward(1000, 1000, 16)).toBe(1000);
  });
  it('silent clock runs from the start position and holds when stopped', async () => {
    let t = 100;
    const c = silentClock(() => t);
    await c.start(2000);
    t = 600;
    expect(c.now()).toBe(2500);
    c.stop();
    t = 9000;
    expect(c.now()).toBe(2500);
  });
});

describe('draw rect math', () => {
  it('covers a wide photo by cutting the sides, a tall one by cutting top and bottom', () => {
    expect(coverWindow(1920, 1080, 1080, 1920)).toEqual({ sx: 656.25, sy: 0, sw: 607.5, sh: 1080 });
    const t = coverWindow(1000, 4000, 1080, 1920);
    expect(t.sw).toBeCloseTo(1000, 6);
    expect(t.sh).toBeCloseTo(1777.78, 1);
    expect(t.sy).toBeCloseTo((4000 - t.sh) / 2, 6);
  });
  it('zooms into the window at the origin (fractions of the covered area)', () => {
    const b = layerSource({ zoom: 2, originX: 0.25, originY: 0.5 }, 1080, 1920, 1080, 1920);
    expect(b).toEqual({ sx: 270, sy: 960, sw: 540, sh: 960 });
    expect(layerSource({ zoom: 1, originX: 0, originY: 0 }, 1080, 1920, 540, 960)).toEqual({ sx: 0, sy: 0, sw: 1080, sh: 1920 });
  });
  it('puts the safe area inside the stage', () => {
    const s = safeAreaBox(1080, 1920);
    expect(s.x).toBeCloseTo(SAFE_AREA.side * 1080, 6);
    expect(s.x + s.w).toBeCloseTo(1080 - SAFE_AREA.side * 1080, 6);
    expect(s.y + s.h).toBeCloseTo(1920 - SAFE_AREA.bottom * 1920, 6);
  });
  it('outside layout: the crop lands on the window and the photo around it', () => {
    const l = outsideLayout({ w: 4000, h: 3000 }, { x: 1000, y: 0, w: 1687, h: 2999 }, 540, 960);
    expect(l.win.w / l.win.h).toBeCloseTo(1687 / 2999, 6);
    expect(l.win.x + l.win.w / 2).toBeCloseTo(270, 6);
    expect(l.photo.x + 1000 * l.k).toBeCloseTo(l.win.x, 6);
    expect(l.photo.y).toBeCloseTo(l.win.y, 6);
    expect(l.photo.w).toBeCloseTo(4000 * l.k, 6);
  });
});

describe('crop editor math', () => {
  const nat = { w: 4000, h: 3000 };
  const crop = { x: 1000, y: 0, w: 1687, h: 2999 };
  it('scales the picture so the crop fills the window', () => {
    const b = cropImageBox(crop, nat, 300);
    expect(b.k).toBeCloseTo(300 / 1687, 9);
    expect(b.left).toBeCloseTo(-1000 * b.k, 9);
    expect(b.width).toBeCloseTo(4000 * b.k, 9);
  });
  it('dragging the picture right moves the crop left, and it stops at the edge', () => {
    const k = 0.2;
    expect(dragCrop(crop, 50, 0, k, nat).x).toBe(750);
    expect(dragCrop(crop, 99999, 0, k, nat).x).toBe(0);
    expect(dragCrop(crop, -99999, 0, k, nat).x).toBe(4000 - 1687);
    expect(dragCrop(crop, 0, 40, k, nat).y).toBe(0);
  });
  it('zooms about the centre and keeps 9:16 inside the photo', () => {
    const z = zoomCrop(crop, 2, nat);
    expect(z.w).toBe(844);
    expect(z.x + z.w / 2).toBeCloseTo(crop.x + crop.w / 2, -1);
    expect(Math.abs(z.w / z.h - STORY_AR)).toBeLessThan(0.002);
    const out = zoomCrop(crop, 0.1, nat);
    expect(out.w).toBe(1687);
    expect(out.h).toBeLessThanOrEqual(3000);
    expect(out.x).toBeGreaterThanOrEqual(0);
  });
  it('zoom level 1 is the largest crop; the slider round-trips', () => {
    expect(zoomOf({ x: 0, y: 0, w: 1687, h: 3000 }, nat)).toBeCloseTo(1, 2);
    const at3 = cropAtZoom(crop, 3, nat);
    expect(zoomOf(at3, nat)).toBeCloseTo(3, 1);
  });
  it('pinch uses the start crop; wheel up zooms in', () => {
    expect(pinchCrop(crop, 1, nat)).toEqual(crop);
    expect(pinchCrop(crop, 2, nat).w).toBeLessThan(crop.w);
    expect(wheelFactor(-100)).toBeGreaterThan(1);
    expect(wheelFactor(100)).toBeLessThan(1);
    expect(wheelFactor(1e9)).toBe(wheelFactor(100));
  });
});

describe('drawFrame', () => {
  const calls: unknown[][] = [];
  const mk = () => {
    calls.length = 0;
    const rec = (name: string) => (...a: unknown[]) => { calls.push([name, ...a]); };
    return {
      save: rec('save'), restore: rec('restore'), fillRect: rec('fillRect'), drawImage: rec('drawImage'), beginPath: rec('beginPath'), rect: rec('rect'), clip: rec('clip'),
      translate: rec('translate'), scale: rec('scale'), strokeRect: rec('strokeRect'), setLineDash: rec('setLineDash'),
      set globalAlpha(v: number) { calls.push(['alpha', v]); }, set fillStyle(v: string) { calls.push(['fill', v]); }, set globalCompositeOperation(v: string) { calls.push(['op', v]); },
      set strokeStyle(_v: string) {}, set lineWidth(_v: number) {},
    } as unknown as CanvasRenderingContext2D;
  };
  const src = { width: 1080, height: 1920 } as Source;
  it('paints the outgoing layer opaque, the incoming one at its alpha, then a flash', () => {
    const frame: Frame = { layers: [{ photo_id: 'a', zoom: 1, originX: 0, originY: 0, alpha: 1 }, { photo_id: 'b', zoom: 1, originX: 0, originY: 0, alpha: 0.5 }], flash: 0.2 };
    drawFrame(mk(), frame, { a: src, b: src }, 540, 960);
    expect(calls.filter((c) => c[0] === 'drawImage')).toHaveLength(2);
    const alphas = calls.filter((c) => c[0] === 'alpha').map((c) => c[1]);
    expect(alphas).toContain(0.5);
    expect(calls).toContainEqual(['op', 'lighter']);
    expect(calls).toContainEqual(['fill', 'rgba(255,255,255,0.2)']);
  });
  it('skips a photo that is not decoded yet and draws no flash for 0', () => {
    drawFrame(mk(), { layers: [{ photo_id: 'x', zoom: 1, originX: 0, originY: 0, alpha: 1 }], flash: 0 }, {}, 540, 960);
    expect(calls.some((c) => c[0] === 'drawImage')).toBe(false);
    expect(calls.some((c) => c[0] === 'op')).toBe(false);
  });
});
