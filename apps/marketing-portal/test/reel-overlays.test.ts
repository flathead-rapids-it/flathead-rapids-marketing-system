import { readdirSync } from 'fs';
import { join } from 'path';
import { STAMP_NAMES, FRAME_NAMES, overlayAlpha, overlayScale, type Overlay } from '@frys/reel-plan';
import {
  MAX_OVERLAYS, SAFE, applyCorner, applyPinch, boxPx, dragBy, duplicateOverlay, fitOverlay, laneRows, makeOverlay, moveEdge, moveIntoSafe, newOverlayId, overlayName, overlaysForLength,
  parseOverlayView, pinchOf, readOverlays, recallLogoSpot, rememberLogoSpot, safeWarning, slide, unsafeSides, cutText, STAMP_GROUPS, overlayProblems, withOverlays,
} from '../lib/reel-overlays';
import { loadDraft, saveDraft, type ReelDraft } from '../lib/reel-draft';
import { drawOverlay, handleBox, type OverlayArt } from '../lib/preview/overlays';

const TOTAL = 20_000;
const stamp = (over: Partial<Overlay> = {}): Overlay => ({ id: newOverlayId(), kind: 'stamp', name: 'star', x: 0.5, y: 0.4, width: 0.28, rotation: 0, start_ms: 1000, end_ms: 3000, fade_ms: 300, ...over });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('names and art files', () => {
  it('the tray shows every stamp once', () => {
    const shown = STAMP_GROUPS.flatMap((g) => g.names).sort();
    expect(shown).toEqual([...STAMP_NAMES].sort());
  });
  it('every stamp, frame and font the render knows is in the portal public folder', () => {
    const files = readdirSync(join(__dirname, '..', 'public', 'reel-stamps'));
    for (const n of [...STAMP_NAMES, ...FRAME_NAMES]) expect(files).toContain(`${n}.svg`);
    const fonts = readdirSync(join(__dirname, '..', 'public', 'reel-fonts'));
    for (const f of ['Anton-Regular.ttf', 'Nunito.ttf', 'Pacifico-Regular.ttf']) expect(fonts).toContain(f);
  });
});

describe('newOverlayId', () => {
  it('is a version 4 UUID the server accepts', () => {
    for (let i = 0; i < 50; i++) expect(newOverlayId()).toMatch(UUID);
  });
});

describe('makeOverlay', () => {
  it('puts a stamp at the playhead for 2 s inside the safe area', () => {
    const o = makeOverlay({ kind: 'stamp', name: 'star' }, 5000, TOTAL, 0)!;
    expect([o.start_ms, o.end_ms, o.fade_ms]).toEqual([5000, 7000, 300]);
    expect(unsafeSides(o)).toEqual([]);
  });
  it('near the end of the Reel it still gets 2 s', () => {
    const o = makeOverlay({ kind: 'stamp', name: 'star' }, 19_900, TOTAL, 0)!;
    expect([o.start_ms, o.end_ms]).toEqual([18_000, 20_000]);
  });
  it('refuses a 21st overlay', () => {
    expect(makeOverlay({ kind: 'stamp', name: 'star' }, 0, TOTAL, MAX_OVERLAYS)).toBeNull();
  });
  it('text starts with a placeholder in the first font; a frame covers the whole Reel; a logo stays 6 s from the start', () => {
    const t = makeOverlay({ kind: 'text' }, 1000, TOTAL, 0)!;
    expect(t.text).toBe('Your text');
    expect(t.style).toEqual({ font: 'bold', color: 'white', outline: true });
    const f = makeOverlay({ kind: 'frame', name: 'film' }, 1000, TOTAL, 0)!;
    expect([f.start_ms, f.end_ms, f.width, f.fade_ms]).toEqual([0, TOTAL, 1, 0]);
    const l = makeOverlay({ kind: 'logo', asset_id: newOverlayId() }, 9000, TOTAL, 0, { x: 0.3, y: 0.2, width: 0.2 })!;
    expect([l.start_ms, l.end_ms, l.x, l.width]).toEqual([0, 6000, 0.3, 0.2]);
  });
});

describe('fitOverlay', () => {
  it('keeps every field inside what the server accepts', () => {
    const o = fitOverlay(stamp({ x: 1.4, y: -2, width: 3, rotation: 270, start_ms: -50.4, end_ms: 99_999.6, fade_ms: 50_000 }), TOTAL);
    expect([o.x, o.y, o.width, o.rotation, o.start_ms, o.end_ms]).toEqual([1, 0, 1, -90, 0, TOTAL]);
    expect(o.fade_ms).toBe(TOTAL / 2);
    expect(Number.isInteger(o.start_ms) && Number.isInteger(o.end_ms) && Number.isInteger(o.fade_ms)).toBe(true);
  });
  it('cuts text to 40 characters and never splits an emoji', () => {
    const t = fitOverlay({ ...stamp(), kind: 'text', text: '😀'.repeat(60), style: { font: 'bold', color: 'white', outline: false } }, TOTAL);
    expect([...t.text!].length).toBe(40);
    expect(cutText('a'.repeat(50))).toHaveLength(40);
  });
  it('a shorter Reel pulls an overlay in, and drops one that starts after the end', () => {
    const r = overlaysForLength([stamp({ start_ms: 1000, end_ms: 9000 }), stamp({ start_ms: 8000, end_ms: 9000 })], 5000);
    expect(r.list).toHaveLength(1);
    expect(r.list[0].end_ms).toBe(5000);
    expect(r.dropped).toBe(1);
  });
});

describe('safe area', () => {
  it('a stamp in the middle is fine; one at the bottom or the edge is flagged with plain words', () => {
    expect(safeWarning(stamp())).toBeNull();
    const low = stamp({ y: 0.9 });
    expect(unsafeSides(low)).toContain('bottom');
    expect(safeWarning(low)).toMatch(/caption/);
    expect(unsafeSides(stamp({ x: 0.99 }))).toContain('right');
    expect(unsafeSides(stamp({ y: 0.02 }))).toContain('top');
  });
  it('a frame is never flagged', () => {
    expect(unsafeSides({ ...stamp(), kind: 'frame', name: 'film', x: 0.5, y: 0.5, width: 1 })).toEqual([]);
  });
  it('Move into safe area fixes any position, also when turned, and shrinks one that is too big', () => {
    for (const s of [stamp({ y: 0.95 }), stamp({ x: 0, y: 0 }), stamp({ x: 1, y: 1, rotation: 45 }), stamp({ width: 1, rotation: 30 })]) {
      const m = moveIntoSafe(s);
      expect(unsafeSides(m)).toEqual([]);
    }
    expect(moveIntoSafe(stamp({ width: 1 })).width).toBeLessThan(1);
  });
  it('text with an unusual shape is moved using its own shape', () => {
    const t: Overlay = { ...stamp({ y: 0.97, width: 0.8 }), kind: 'text', text: 'GOAL!', style: { font: 'bold', color: 'gold', outline: true } };
    const aspect = 4;
    const m = moveIntoSafe(t, aspect);
    expect(unsafeSides(m, aspect)).toEqual([]);
    const b = boxPx(m, aspect);
    expect(b.cy + b.bh / 2).toBeLessThanOrEqual((1 - SAFE.bottom) * 1920 + 1);
  });
});

describe('touch maths', () => {
  it('pinch scales the width by the finger ratio and turns by the angle', () => {
    const start = stamp({ width: 0.2, rotation: 10 });
    const p0 = pinchOf({ x: 0, y: 0 }, { x: 100, y: 0 });
    const p1 = pinchOf({ x: 0, y: 0 }, { x: 0, y: 200 });
    const o = applyPinch(start, p0, p1);
    expect(o.width).toBeCloseTo(0.4);
    expect(o.rotation).toBeCloseTo(100);
  });
  it('fitOverlay brings a pinch past the limits back', () => {
    const o = fitOverlay(applyPinch(stamp({ width: 0.2 }), { dist: 10, angle: 0 }, { dist: 1000, angle: 400 }), TOTAL);
    expect(o.width).toBe(1);
    expect(o.rotation).toBeGreaterThanOrEqual(-180);
    expect(o.rotation).toBeLessThanOrEqual(180);
  });
  it('a corner drag farther out makes it bigger', () => {
    const o = applyCorner(stamp({ width: 0.2 }), { x: 60, y: 0 }, { x: 120, y: 0 }, { x: 0, y: 0 });
    expect(o.width).toBeCloseTo(0.4);
    expect(o.rotation).toBeCloseTo(0);
  });
  it('a drag moves by the share of the stage', () => {
    const o = dragBy(stamp({ x: 0.5, y: 0.5 }), 54, 96, 540);
    expect([o.x, o.y]).toEqual([0.6, 0.6]);
  });
});

describe('lane', () => {
  it('overlapping bars go on different rows; bars that only touch share a row', () => {
    const a = stamp({ start_ms: 0, end_ms: 2000 });
    const b = stamp({ start_ms: 1000, end_ms: 3000 });
    const c = stamp({ start_ms: 2000, end_ms: 4000 });
    const { rows, count } = laneRows([a, b, c]);
    expect(rows[a.id]).toBe(0);
    expect(rows[b.id]).toBe(1);
    expect(rows[c.id]).toBe(0);
    expect(count).toBe(2);
  });
  it('edges stop at the other edge and at the Reel; slide keeps the length', () => {
    const o = stamp({ start_ms: 1000, end_ms: 3000 });
    expect(moveEdge(o, 'start', 5000, TOTAL).start_ms).toBe(3000 - 300);
    expect(moveEdge(o, 'end', 99_999, TOTAL).end_ms).toBe(TOTAL);
    expect(moveEdge(o, 'end', 0, TOTAL).end_ms).toBe(1300);
    const s = slide(o, 100_000, TOTAL);
    expect([s.start_ms, s.end_ms]).toEqual([TOTAL - 2000, TOTAL]);
    expect(slide(o, -5000, TOTAL).start_ms).toBe(0);
  });
  it('duplicate has its own id and sits a little aside', () => {
    const o = stamp();
    const d = duplicateOverlay(o, TOTAL);
    expect(d.id).not.toBe(o.id);
    expect(d.x).toBeGreaterThan(o.x);
    expect(overlayName(d)).toBe('Star');
  });
});

describe('address, drafts and the last logo spot', () => {
  it('reads ?panel=stamps&overlay=<id>; a bad id is ignored', () => {
    const id = newOverlayId();
    expect(parseOverlayView(`?panel=stamps&overlay=${id}`)).toEqual({ panel: true, overlay: id });
    expect(parseOverlayView(`?overlay=${id.toUpperCase()}`)).toEqual({ panel: true, overlay: id });
    expect(parseOverlayView('?panel=stamps&overlay=nope')).toEqual({ panel: true, overlay: null });
    expect(parseOverlayView('?panel=motion')).toEqual({ panel: false, overlay: null });
    expect(parseOverlayView('')).toEqual({ panel: false, overlay: null });
  });
  it('readOverlays keeps plausible objects and ignores the rest', () => {
    expect(readOverlays(undefined)).toEqual([]);
    expect(readOverlays([stamp(), { kind: 'bomb' }, null, 5])).toHaveLength(1);
    expect(readOverlays(Array.from({ length: 30 }, () => stamp()))).toHaveLength(MAX_OVERLAYS);
  });
  it('the logo spot is remembered, and a broken value gives the default', () => {
    const mem: Record<string, string> = {};
    const store = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
    rememberLogoSpot(store, { x: 0.2, y: 0.3, width: 0.4 });
    expect(recallLogoSpot(store)).toEqual({ x: 0.2, y: 0.3, width: 0.4 });
    mem['reel.logoSpot'] = '{"x":9}';
    expect(recallLogoSpot(store).x).toBe(0.82);
    expect(recallLogoSpot(null).width).toBe(0.22);
  });
});

describe('preview drawing follows the render rules', () => {
  const calls: string[] = [];
  const ctx = new Proxy({ alpha: 1 } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { calls.push(`${k}:${a.map((x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : '')).join(',')}@${t.globalAlpha}`); return { width: 100, actualBoundingBoxAscent: 80, actualBoundingBoxDescent: 20 }; }),
    set: (t, k: string, v) => { t[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  const img = { width: 200, height: 200 } as unknown as CanvasImageSource;
  const art: OverlayArt = { stamp: () => img, frame: () => img, logo: () => null };
  beforeEach(() => { calls.length = 0; });

  it('draws nothing outside the window, and fades like overlayAlpha', () => {
    const o = stamp({ start_ms: 1000, end_ms: 3000, fade_ms: 600 });
    drawOverlay(ctx, o, 500, 540, 960, art);
    drawOverlay(ctx, o, 3000, 540, 960, art);
    expect(calls.filter((c) => c.startsWith('drawImage'))).toHaveLength(0);
    drawOverlay(ctx, o, 1300, 540, 960, art);
    const d = calls.find((c) => c.startsWith('drawImage'))!;
    expect(Number(d.split('@')[1])).toBeCloseTo(overlayAlpha(o, 1300));
    expect(overlayAlpha(o, 1300)).toBeCloseTo(0.5);
  });
  it('a stamp is drawn centred, as wide as the overlay says', () => {
    drawOverlay(ctx, stamp({ x: 0.5, y: 0.5, width: 0.5 }), 1500, 540, 960, art);
    expect(calls.find((c) => c.startsWith('translate'))).toMatch(/^translate:270,480/);
    expect(calls.find((c) => c.startsWith('drawImage'))).toMatch(/^drawImage:,-135,-135,270,270/);
  });
  it('pop-in grows from the centre with the shared overlayScale; no pop-in draws at 1', () => {
    const o = stamp({ start_ms: 1000, end_ms: 3000, fade_ms: 0, motion: 'pop-in' });
    drawOverlay(ctx, o, 1090, 540, 960, art);
    const k = overlayScale(o, 1090);
    expect(k).toBeGreaterThan(0.3);
    expect(k).toBeLessThan(1);
    expect(calls.find((c) => c.startsWith('scale'))).toBe(`scale:${Math.round(k * 100) / 100},${Math.round(k * 100) / 100}@1`);
    calls.length = 0;
    drawOverlay(ctx, { ...o, motion: 'none' }, 1090, 540, 960, art);
    expect(calls.find((c) => c.startsWith('scale'))).toBe('scale:1,1@1');
  });
  it('a stamp whose picture has not loaded is skipped, not drawn wrong', () => {
    drawOverlay(ctx, stamp(), 1500, 540, 960, { ...art, stamp: () => null });
    expect(calls.some((c) => c.startsWith('drawImage'))).toBe(false);
  });
  it('the handle box matches the drawn size on a stage of that width', () => {
    const b = handleBox(stamp({ x: 0.5, y: 0.5, width: 0.5 }), 200, art);
    expect([b.cx, b.w, b.h]).toEqual([100, 100, 100]);
  });
});

describe('the request and the draft', () => {
  it('an empty text overlay stops the Reel with plain words', () => {
    const t: Overlay = { ...stamp(), kind: 'text', text: '   ', style: { font: 'bold', color: 'white', outline: true } };
    expect(overlayProblems([stamp(), t])[0]).toMatch(/empty/);
    expect(overlayProblems([stamp()])).toEqual([]);
  });
  it('overlays ride beside the spec, fitted to the Reel; no overlays leaves the body alone', () => {
    const body = { kind: 'slideshow', spec: { photos: [] } };
    expect(withOverlays(body, [], TOTAL)).toBe(body);
    expect(withOverlays(body, undefined, TOTAL)).toBe(body);
    const r = withOverlays(body, [stamp({ end_ms: 99_999 }), stamp({ start_ms: 19_900, end_ms: 20_500 })], TOTAL);
    expect(r.spec).toBe(body.spec);
    expect(r.overlays).toHaveLength(1);
    expect(r.overlays![0].end_ms).toBe(TOTAL);
  });
  it('a draft keeps its overlays through save and load', () => {
    const mem: Record<string, string> = {};
    const store = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; }, removeItem: (k: string) => { delete mem[k]; }, key: (i: number) => Object.keys(mem)[i] ?? null, get length() { return Object.keys(mem).length; } };
    const o = stamp();
    const d = { v: 1, savedAt: Date.now(), step: 'timing', kind: 'slideshow', track: null, pickedPhotos: [], pickedVideo: [], photos: [], clips: null, photoMs: null, motion: 'still', fadeMs: 0, crops: {}, title: '', musicVol: 100, origVol: 0, overlays: [o] } as unknown as ReelDraft;
    expect(saveDraft(store, 'abcd2345', d)).toBe(true);
    expect(readOverlays(loadDraft(store, 'abcd2345')?.overlays)).toEqual([o]);
  });
});
