// Tier B: slideshow Reels at another canvas (4:5, 1:1, 16:9). Pure geometry, mocked job, and a tiny real ffmpeg run when ffmpeg is on the host.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { getSlot } from '@frys/ad-specs';
import { checkOutput, parseMediaInfo, slideshowArgs, slideshowGraph, slideshowTimeline } from '../src/reel-args.js';
import { beatGraph } from '../src/reel-timeline.js';
import { layoutOverlays, mapFrames, mapMotion, photoWindow, safeBoxPx, canvasProblem } from '../src/reel-canvas.js';
import { drawOverlay, prepareOverlays } from '../src/reel-overlays.js';
import { renderVariant } from '../src/render.js';
import { canvasRenderId, slideshowCanvasJob, slotSafeBox, wantsSlideshowCanvas, withSlideshowCanvas } from '../src/creative-canvas.js';
import { goldenParts, hashOf, SLIDE } from './reel-canvas-golden';

// Taken from the code before the Canvas change. If one of these moves, a 1080x1920 Reel is no longer byte-identical.
const GOLDEN: Record<string, string> = {
  slide: '9c5632ba630ff0434b46076102290a5fafa2c2f339eece7095cb2272190cf594',
  slideOv: '13bbee2070d0346320d993b325f9f8c0860867a86a2c56ea5bd78ce199f0f6cb',
  slideCut: '473a91e5b3bec9afbc0603f8a22261c54049ffa3086fafa9c1680819721f0804',
  graph: 'f9e7880310d81e76b57b639ff3a2763cca95099e512db7feff553d067baef25c',
  video: '6de78cf73af903b9353e2cc04713b729a57b03cd5d1297647069f22031847e13',
  videoOv: '87b2a74347423e922f78e7cd4ede12ab81bacb625519349c3ed713b748f07228',
  check: 'a6dfe7b905c5e8b87f2845ec429376988d498ce2fbdaca08bf13b6440b6d56fc',
  beat: '3e85c284fa2b68c0efb5f748527774e47397b4849cc01340cd6e020e608124d9',
  ramp: '6352b962ca75ba30eadb36d5d6aad17efa2f070466acadc010bbd2cf69c71554',
};

describe('default 1080x1920 output is unchanged', () => {
  const g = goldenParts();
  for (const k of Object.keys(GOLDEN)) it(`${k}: same arguments as before the Canvas argument`, () => expect(hashOf(g[k])).toBe(GOLDEN[k]));
});

describe('canvas arguments', () => {
  const files = ['/t/a.jpg', '/t/b.jpg', '/t/c.jpg'];
  it.each([[1080, 1350], [1080, 1080], [1920, 1080]])('%ix%i: every size in the graph follows the canvas', (w, h) => {
    const a = slideshowArgs(SLIDE, files, '/t/o.mp4', undefined, { w, h });
    const g = a[a.indexOf('-filter_complex') + 1];
    expect(g).toContain(`scale=${w * 2}:${h * 2}:flags=lanczos`);
    expect(g).toContain(`:s=${w}x${h}:fps=30`);
    expect(g).not.toContain('1080x1920');
    expect(a).toEqual(expect.arrayContaining(['-r', '30']));
  });
  it('the beat graph follows the canvas too', () => {
    const show: any = { total_frames: 120, hits: [], clips: [
      { variant_id: 'a', start_frame: 0, end_frame: 60, fade_frames: 0, motion: { type: 'still' } },
      { variant_id: 'b', start_frame: 60, end_frame: 120, fade_frames: 0, motion: { type: 'still' } },
    ] };
    const g = beatGraph(show, { canvas: { w: 1920, h: 1080 } });
    expect(g).toContain(':s=1920x1080:fps=30');
    expect(g).not.toContain('1080x1920');
  });
  it('the output check uses the canvas', () => {
    const info = { width: 1080, height: 1350, durationMs: 1000, fps: 30, video: 'h264', pixFmt: 'yuv420p', audio: 'aac', sampleRate: 48000 };
    const moov = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('moov')]);
    expect(checkOutput(info, 1000, 10, moov, { w: 1080, h: 1350 })).toEqual([]);
    expect(checkOutput(info, 1000, 10, moov)).toEqual(['size is 1080x1350, not 1080x1920']);
  });
  it('refuses odd or silly sizes', () => {
    expect(canvasProblem({ w: 1080, h: 1350 })).toBeNull();
    expect(canvasProblem({ w: 1081, h: 1350 })).toMatch(/even/);
    expect(canvasProblem({ w: 100, h: 1350 })).toMatch(/even/);
    expect(canvasProblem({ w: 1080, h: 99999 })).toMatch(/even/);
    expect(canvasProblem(null)).toMatch(/even/);
  });
});

describe('geometry', () => {
  const story = { x: 1125, y: 0, w: 1125, h: 2000 }; // 9:16 window of a 3375x2000 landscape photo
  it('4:5 window comes from the original, wider than the 9:16 one, and holds the 9:16 window', () => {
    const w = photoWindow(3375, 2000, { w: 1080, h: 1350 }, story, []);
    expect(w.h).toBe(2000);
    expect(w.w).toBe(1600);
    expect(w.x).toBeLessThanOrEqual(story.x);
    expect(w.x + w.w).toBeGreaterThanOrEqual(story.x + story.w);
  });
  it('16:9 follows the faces inside the framing, not faces cropped out of it', () => {
    const inside = { left: 0.5, top: 0.1, width: 0.05, height: 0.1 };
    const outside = { left: 0.02, top: 0.1, width: 0.05, height: 0.1 };
    const a = photoWindow(3375, 2000, { w: 1920, h: 1080 }, story, [inside, outside]);
    const b = photoWindow(3375, 2000, { w: 1920, h: 1080 }, story, []);
    expect(a.w).toBe(3375);
    expect(a.y).toBeLessThan(b.y); // the face sits high, so the window sits high
  });
  it('moves zoom and pan points into the new window and keeps the zoom', () => {
    const win = { x: 700, y: 0, w: 1600, h: 2000 };
    const m = mapFrames({ from: { cx: 0.5, cy: 0.5, zoom: 1 }, to: { cx: 1, cy: 0, zoom: 1.5 }, ease: 'in_out' }, story, win);
    expect(m.from.cx).toBeCloseTo((1125 + 562.5 - 700) / 1600, 5);
    expect(m.from.cy).toBeCloseTo(0.5, 5);
    expect(m.to.cx).toBeCloseTo((2250 - 700) / 1600, 5);
    expect(m.to.zoom).toBe(1.5);
    expect(mapMotion({ type: 'zoom_in', from: 1, to: 1.1, anchor: { x: 0, y: 0.5 } }, story, win)).toMatchObject({ type: 'zoom_in', anchor: { x: (1125 - 700) / 1600, y: 0.5 } });
    expect(mapMotion({ type: 'still' }, story, win)).toEqual({ type: 'still' });
  });
  it('lays overlays out inside the safe box of the new canvas, frames untouched', () => {
    const base = { rotation: 0, start_ms: 0, end_ms: 1000, fade_ms: 0 } as const;
    const list: any[] = [
      { id: 'a', kind: 'stamp', name: 'star', x: 0.5, y: 0.4, width: 0.3, ...base },
      { id: 'b', kind: 'stamp', name: 'star', x: 0.5, y: 0.95, width: 0.3, ...base }, // far below the 9:16 safe box
      { id: 'f', kind: 'frame', name: 'border-white', x: 0.5, y: 0.5, width: 1, ...base },
    ];
    const c = { w: 1920, h: 1080 };
    const out = layoutOverlays(list, c);
    const box = safeBoxPx(c);
    expect(box).toEqual({ x: 115, y: 65, w: 1690, h: 950 });
    for (const o of out.slice(0, 2)) {
      expect(o.x * c.w).toBeGreaterThanOrEqual(box.x - 1);
      expect(o.x * c.w).toBeLessThanOrEqual(box.x + box.w + 1);
      expect(o.y * c.h).toBeGreaterThanOrEqual(box.y - 1);
      expect(o.y * c.h).toBeLessThanOrEqual(box.y + box.h + 1);
    }
    expect(out[1].y).toBeCloseTo((box.y + box.h) / c.h, 2); // clamped to the bottom of the box
    expect(out[2]).toEqual(list[2]);
  });
  it('uses the slot safe zones when it has them, and the inset otherwise', () => {
    expect(slotSafeBox(getSlot('meta.ig_reels.video')!)).toBeDefined();
    expect(slotSafeBox(getSlot('meta.ig_feed.video_4x5')!)).toBeUndefined();
    expect(safeBoxPx({ w: 1080, h: 1350 })).toEqual({ x: 65, y: 81, w: 950, h: 1188 });
  });
});

describe('drawing', () => {
  const star: any = { id: 'a', kind: 'stamp', name: 'star', x: 0.5, y: 0.5, width: 0.3, rotation: 0, start_ms: 0, end_ms: 1000, fade_ms: 0 };
  it('a default drawing is where it always was, and a boxed one stays inside its box', async () => {
    const d = await drawOverlay(star);
    expect(d.x).toBe(Math.round(0.5 * 1080 - d.w / 2));
    expect(d.y).toBe(Math.round(0.5 * 1920 - d.h / 2));
    const box = { x: 100, y: 100, w: 200, h: 150 };
    const t = await drawOverlay({ ...star, x: 0.99, y: 0.99 }, undefined, { w: 1080, h: 1350 }, box);
    expect(t.w).toBeLessThanOrEqual(box.w);
    expect(t.h).toBeLessThanOrEqual(box.h);
    expect(t.x).toBeGreaterThanOrEqual(box.x);
    expect(t.x + t.w).toBeLessThanOrEqual(box.x + box.w);
    expect(t.y + t.h).toBeLessThanOrEqual(box.y + box.h);
  });
  it('a frame fills the canvas', async () => {
    const f = await drawOverlay({ ...star, kind: 'frame', name: 'border-white' }, undefined, { w: 1920, h: 1080 });
    expect([f.w, f.h]).toEqual([1920, 1080]);
    const m = await sharp(f.png).metadata();
    expect([m.width, m.height]).toEqual([1920, 1080]);
  });
});

describe('the creative job', () => {
  const M = '6f1a2b3c-0000-4000-8000-000000000001';
  const V = '7a000000-0000-4000-8000-000000000001';
  const REEL = '9a8b7c6d-0000-4000-8000-000000000010';
  const feed = getSlot('meta.ig_feed.video_4x5')!;
  const nine = getSlot('meta.ig_reels.video')!;

  const mk = (slotId: string, kind: string, src: any) => ({
    query: async (s: string) => {
      if (s.startsWith('SELECT master_id, slot_id')) return { rows: [{ master_id: M, slot_id: slotId }] };
      if (s.startsWith('SELECT kind, source FROM creative_masters')) return { rows: [{ kind: 'video', source: src }] };
      if (s.startsWith('SELECT kind FROM reel_renders')) return { rows: [{ kind }] };
      return { rows: [] };
    },
  });
  const dep = (db: any) => ({ db, s3: {} as any, bucket: 'b' });

  it('finds a non-9:16 video slot on a slideshow Reel and nothing else', async () => {
    const reel = { kind: 'reel', reel_render_id: REEL };
    expect(await wantsSlideshowCanvas(dep(mk(feed.id, 'slideshow', reel)), V)).toBe(true);
    expect(await wantsSlideshowCanvas(dep(mk(feed.id, 'video', reel)), V)).toBe(false);
    expect(await wantsSlideshowCanvas(dep(mk(nine.id, 'slideshow', reel)), V)).toBe(false); // 9:16 stays with the video job
    expect(await wantsSlideshowCanvas(dep(mk(feed.id, 'slideshow', { kind: 'clip' })), V)).toBe(false);
  });
  it('the wrapper hands other jobs to the wrapped job', async () => {
    const next = jest.fn(async () => 'done' as const);
    expect(await withSlideshowCanvas(next)(dep({ query: async () => ({ rows: [] }) }), { variant_id: V })).toBe('done');
    expect(next).toHaveBeenCalledTimes(1);
  });
  it('the render row id depends on master, version and size', () => {
    const a = canvasRenderId(M, 1, 1080, 1350);
    expect(canvasRenderId(M, 1, 1080, 1350)).toBe(a);
    expect(canvasRenderId(M, 2, 1080, 1350)).not.toBe(a);
    expect(canvasRenderId(M, 1, 1080, 1080)).not.toBe(a);
  });
  it('blocks a master with music instead of mixing it', async () => {
    const variant = { id: V, master_id: M, media_version: 1, copy_version: 1, slot_id: feed.id, spec_version: 1, spec_hash: feed.spec_hash, status: 'pending', stale_reason: null };
    const master = { id: M, kind: 'video', media_version: 1, source: { kind: 'reel', reel_render_id: REEL }, audio_policy: 'owned', audio_asset_id: M, consent_state: 'clear' };
    const q: string[] = [];
    const db = {
      query: async (s: string) => {
        s = s.replace(/\s+/g, ' ');
        q.push(s);
        if (s.includes('FROM creative_variants WHERE id')) return { rows: [variant] };
        if (s.includes('FROM creative_masters WHERE id')) return { rows: [master] };
        if (s.startsWith('UPDATE creative_variants SET status = $2')) return { rows: [{ id: V }] };
        if (s.startsWith("UPDATE creative_variants SET status = 'rendering'")) return { rows: [{ id: V }] };
        return { rows: [] };
      },
    };
    expect(await slideshowCanvasJob(dep(db), { variant_id: V })).toBe('blocked');
    expect(q.some((s) => s.includes("status = 'blocked'") && !s.includes('consent'))).toBe(true);
  });
});

// ---- real ffmpeg (skipped when the host has none with libx264 and aac) ----
const bin = process.env.FFMPEG_PATH ?? 'ffmpeg';
const probe = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const have = probe.status === 0 && /libx264/.test(probe.stdout) && /\baac\b/.test(probe.stdout);
(have ? describe : describe.skip)('real ffmpeg: a landscape photo re-rendered at each canvas', () => {
  const ff = (args: string[]) => execFileSync(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 28 });
  let dir: string;
  const UUID = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
  // 3375x2000 grey photo with a red "face" block at x 1550..1700, y 300..500, inside the 9:16 window x 1125..2250.
  const IMG = { w: 3375, h: 2000 };
  const FACE = { left: 1550 / 3375, top: 300 / 2000, width: 150 / 3375, height: 200 / 2000 };
  const story = { x: 1125, y: 0, w: 1125, h: 2000 };
  let source: { data: Buffer; width: number; height: number };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'reel-canvas-'));
    const block = await sharp({ create: { width: 150, height: 200, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const data = await sharp({ create: { width: IMG.w, height: IMG.h, channels: 3, background: '#808080' } }).composite([{ input: block, left: 1550, top: 300 }]).jpeg({ quality: 95 }).toBuffer();
    source = { data, width: IMG.w, height: IMG.h };
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each([[1080, 1350], [1080, 1080], [1920, 1080]])('%ix%i: right size, 30 fps, keeps the face, no bars', async (w, h) => {
    const win = photoWindow(IMG.w, IMG.h, { w, h }, story, [FACE]);
    const file = join(dir, `p-${w}x${h}.jpg`);
    writeFileSync(file, await renderVariant(source as any, win, w, h));
    const spec = { photos: [0, 1, 2].map(() => ({ variant_id: UUID, ms: 2000 })), motion: 'still' as const, fade_ms: 0 };
    const out = join(dir, `o-${w}x${h}.mp4`);
    ff(slideshowArgs(spec, [file, file, file], out, undefined, { w, h }));
    const meta = spawnSync(bin, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
    expect(checkOutput(parseMediaInfo(meta), 6000, statSync(out).size, readFileSync(out).subarray(0, 65536), { w, h })).toEqual([]);
    // the red block must be in the frame, where the window puts it
    const fx = Math.round(((1625 - win.x) / win.w) * w);
    const fy = Math.round(((400 - win.y) / win.h) * h);
    const px = ff(['-i', out, '-vf', `select=eq(n\\,30),crop=4:4:${fx - 2}:${fy - 2},scale=1:1:flags=area,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-']);
    expect(px[0]).toBeGreaterThan(200);
    expect(px[1]).toBeLessThan(60);
    const c = ff(['-i', out, '-vf', 'select=eq(n\\,30),crop=4:4:0:0,scale=1:1:flags=area,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-']);
    expect(c[0]).toBeGreaterThan(80); // the corner is the photo, not a bar
    expect(slideshowGraph(spec as any, slideshowTimeline([2000, 2000, 2000], 0), undefined, { w, h })).toContain(`s=${w}x${h}`);
  });

  it('draws overlays inside the safe box', async () => {
    const c = { w: 1920, h: 1080 };
    const star: any = { id: 'a', kind: 'stamp', name: 'star', x: 0.5, y: 0.4, width: 0.5, rotation: 0, start_ms: 0, end_ms: 1000, fade_ms: 0 };
    const ov = await prepareOverlays(layoutOverlays([star], c), dir, async () => Buffer.alloc(0), c, safeBoxPx(c));
    const box = safeBoxPx(c);
    expect(ov).toHaveLength(1);
    expect(ov[0].x).toBeGreaterThanOrEqual(box.x);
    expect(ov[0].y).toBeGreaterThanOrEqual(box.y);
  });
});
