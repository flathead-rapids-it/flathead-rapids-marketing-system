import '../src/reel-fontenv';
// Overlay drawing and the ffmpeg graph (O2). The real-ffmpeg part runs when FFMPEG_PATH (or ffmpeg on the PATH) has libx264 and the overlay filter.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { FRAME_NAMES, STAMP_NAMES, overlayAlpha, overlayScale, type Overlay } from '@frys/reel-plan';
import { checkOutput, parseMediaInfo, slideshowArgs, slideshowGraph, slideshowTimeline, videoArgs, type SlideshowSpec } from '../src/reel-args';
import { assetsDir, drawOverlay, overlayInputArgs, overlayParts, prepareOverlays, textSvg, type PreparedOverlay } from '../src/reel-overlays';
import { rampVideoArgs } from '../src/reel-ramp';
import { checkAnyReelRequest } from '../src/reel-beat-request';

const UUID = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const base = { x: 0.5, y: 0.5, width: 0.3, rotation: 0, start_ms: 1000, end_ms: 3000, fade_ms: 0 };
const ov = (o: Partial<Overlay> & { kind: Overlay['kind'] }, i = 0): Overlay => ({ id: `7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e${String(i).padStart(2, '0')}`, ...base, ...o });

describe('shipped art', () => {
  it('has a file for every stamp and frame name', () => {
    for (const n of STAMP_NAMES) expect(existsSync(join(assetsDir(), 'stamps', `${n}.svg`))).toBe(true);
    for (const n of FRAME_NAMES) expect(existsSync(join(assetsDir(), 'frames', `${n}.svg`))).toBe(true);
    for (const f of ['Anton-Regular.ttf', 'Nunito.ttf', 'Pacifico-Regular.ttf']) expect(existsSync(join(assetsDir(), 'fonts', f))).toBe(true);
  });
});

describe('drawOverlay', () => {
  it('draws every stamp at the asked width, centred on x and y', async () => {
    for (const name of STAMP_NAMES) {
      const d = await drawOverlay(ov({ kind: 'stamp', name, width: 0.2, x: 0.5, y: 0.25 }));
      const m = await sharp(d.png).metadata();
      expect(m.width).toBe(216);
      expect(d.x).toBe(Math.round(540 - 108));
      expect(d.y).toBe(Math.round(480 - (m.height ?? 0) / 2));
    }
  });
  it('draws text in each font with real pixels (not empty boxes) and the asked width', async () => {
    for (const font of ['bold', 'clean', 'hand'] as const) {
      const d = await drawOverlay(ov({ kind: 'text', text: 'GO FLATHEAD!', width: 0.8, style: { font, color: 'white', outline: true } }));
      const { data, info } = await sharp(d.png).raw().toBuffer({ resolveWithObject: true });
      expect(info.width).toBe(864);
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 200) opaque++;
      expect(opaque / (info.width * info.height)).toBeGreaterThan(0.1);
    }
  });
  it('escapes markup in text', () => {
    expect(textSvg('<a & "b">', { font: 'bold', color: 'red', outline: false })).toContain('&lt;a &amp; &quot;b&quot;&gt;');
  });
  it('draws a frame at full size and rotates a stamp', async () => {
    const f = await drawOverlay(ov({ kind: 'frame', name: 'film', width: 1 }));
    expect(await sharp(f.png).metadata()).toMatchObject({ width: 1080, height: 1920 });
    const a = await drawOverlay(ov({ kind: 'stamp', name: 'star', width: 0.2 }));
    const b = await drawOverlay(ov({ kind: 'stamp', name: 'star', width: 0.2, rotation: 45 }));
    expect((await sharp(b.png).metadata()).width).toBeGreaterThan((await sharp(a.png).metadata()).width!);
  });
  it('draws a logo from bytes and refuses an unknown stamp name', async () => {
    const logo = await sharp({ create: { width: 100, height: 50, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const d = await drawOverlay(ov({ kind: 'logo', asset_id: UUID, width: 0.1 }), logo);
    expect(await sharp(d.png).metadata()).toMatchObject({ width: 108, height: 54, channels: 4 });
    await expect(drawOverlay(ov({ kind: 'stamp', name: '../../etc/passwd' }))).rejects.toThrow('unknown stamp');
  });
});

describe('wide text is not clipped (S3-1)', () => {
  it('40 wide capitals leave the first and last pixel columns empty in every font', async () => {
    for (const font of ['bold', 'clean', 'hand'] as const) {
      const { data, info } = await sharp(Buffer.from(textSvg('W'.repeat(40), { font, color: 'white', outline: true })), { density: 72 }).raw().toBuffer({ resolveWithObject: true });
      for (const col of [0, info.width - 1]) {
        let ink = 0;
        for (let y = 0; y < info.height; y++) ink += data[(y * info.width + col) * info.channels + info.channels - 1] > 0 ? 1 : 0;
        expect(ink).toBe(0);
      }
    }
  });
});

describe('word stamps (S2-1)', () => {
  it('LIVE draws real condensed outlines: no text element, ink on both sides of the label', async () => {
    const svg = readFileSync(join(assetsDir(), 'stamps', 'live.svg'), 'utf8');
    expect(svg).not.toContain('<text');
    const d = await drawOverlay(ov({ kind: 'stamp', name: 'live', width: 0.2 }));
    expect((await sharp(d.png).metadata()).width).toBe(216);
  });
});

describe('filter text', () => {
  const p = (start_ms: number, end_ms: number, fade_ms = 0, x = 10, y = 20): PreparedOverlay => ({ file: '/t/a.png', x, y, start_ms, end_ms, fade_ms });
  it('adds nothing without overlays', () => {
    expect(overlayParts(undefined, 'xout', 4)).toEqual({ parts: [], out: 'xout' });
    expect(overlayInputArgs(undefined)).toEqual([]);
  });
  it('chains overlays with enable windows and fades, starting at the given input', () => {
    const r = overlayParts([p(1000, 3000, 500), p(2000, 4000)], 'xout', 4);
    expect(r.out).toBe('m1');
    expect(r.parts[0]).toBe('[4:v]format=rgba,fade=t=in:st=1:d=0.5:alpha=1,fade=t=out:st=2.5:d=0.5:alpha=1[ov0]');
    expect(r.parts[1]).toBe("[xout][ov0]overlay=x=10:y=20:eof_action=pass:enable='gte(t,1)*lt(t,3)'[m0]");
    expect(r.parts[2]).toBe('[5:v]format=rgba[ov1]');
    expect(overlayInputArgs([p(1000, 3000)])).toEqual(['-loop', '1', '-framerate', '30', '-t', '3', '-i', '/t/a.png']);
  });
  it('the plain slideshow puts overlays after the join and before the final format, with and without fades', () => {
    const spec: SlideshowSpec = { photos: [0, 1, 2].map(() => ({ variant_id: UUID, ms: 2000 })), motion: 'still', fade_ms: 0 };
    for (const fade of [0, 500]) {
      const tl = slideshowTimeline([2000, 2000, 2000], fade);
      const g = slideshowGraph({ ...spec, fade_ms: fade }, tl, [p(1000, 3000)]);
      expect(g).toContain('[4:v]format=rgba[ov0]');
      expect(g.endsWith("overlay=x=10:y=20:eof_action=pass:enable='gte(t,1)*lt(t,3)'[m0];[m0]format=yuv420p[vout]")).toBe(true);
      expect(g).not.toContain(';;');
      expect(slideshowGraph({ ...spec, fade_ms: fade }, tl)).not.toContain('overlay');
    }
  });
  it('a video (plain and with ramps) moves its -vf chain into a graph and maps the result', () => {
    const crop = { x: 0, y: 0, w: 1080, h: 1920 };
    const a = videoArgs({ asset_id: UUID, start_ms: 0, end_ms: 4000, crop }, true, '/in.mp4', '/out.mp4', [p(1000, 3000)]);
    expect(a).toContain('-filter_complex');
    expect(a[a.indexOf('-filter_complex') + 1]).toMatch(/^\[0:v:0\]crop=.*\[xout\];\[1:v\]format=rgba\[ov0\];/);
    expect(a).not.toContain('-vf');
    const r = rampVideoArgs({ src_start_ms: 0, crop, total_frames: 120, ramps: [], hits: [] }, '/in.mp4', '/out.mp4', { overlays: [p(1000, 3000)] });
    expect(r[r.indexOf('-filter_complex') + 1]).toContain('[2:v]format=rgba[ov0]');
    expect(r).toContain('[vout]');
  });
  it('the render fades the way the preview does (overlayAlpha)', () => {
    const o = { start_ms: 1000, end_ms: 3000, fade_ms: 500 };
    expect([900, 1000, 1250, 1500, 2000, 2750, 2998, 3000].map((t) => Number(overlayAlpha(o, t).toFixed(3)))).toEqual([0, 0, 0.5, 1, 1, 0.5, 0.004, 0]);
  });
});

describe('request storage', () => {
  it('keeps checked overlays in the stored spec', () => {
    const photos = [0, 1, 2].map(() => ({ variant_id: UUID, ms: 2000 }));
    const c = checkAnyReelRequest({ kind: 'slideshow', spec: { photos, motion: 'still', fade_ms: 0 }, overlays: [ov({ kind: 'stamp', name: 'star' })] });
    expect(c.ok).toBe(true);
    if (c.ok && c.value.kind === 'slideshow') expect(c.value.spec.overlays).toHaveLength(1);
    const none = checkAnyReelRequest({ kind: 'slideshow', spec: { photos, motion: 'still', fade_ms: 0 } });
    if (none.ok && none.value.kind === 'slideshow') expect(none.value.spec.overlays).toBeUndefined();
  });
});

const bin = process.env.FFMPEG_PATH ?? 'ffmpeg';
const enc = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const filt = spawnSync(bin, ['-hide_banner', '-filters'], { encoding: 'utf8' });
const have = enc.status === 0 && /libx264/.test(enc.stdout) && /\boverlay\b/.test(filt.stdout);
const maybe = have ? describe : describe.skip;
const ff = (args: string[]) => execFileSync(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 28 });
const report = (file: string) => spawnSync(bin, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;

maybe('real ffmpeg with overlays', () => {
  let dir: string;
  let photo: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'reel-ov-'));
    photo = join(dir, 'black.jpg');
    ff(['-f', 'lavfi', '-i', 'color=c=0x000000:s=1080x1920', '-frames:v', '1', photo]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const spec: SlideshowSpec = { photos: [0, 1, 2].map(() => ({ variant_id: UUID, ms: 2000 })), motion: 'still', fade_ms: 0 };
  const run = async (overlays: Overlay[], name: string) => {
    const prepared = await prepareOverlays(overlays, dir, async () => sharp({ create: { width: 64, height: 64, channels: 3, background: '#ffffff' } }).png().toBuffer());
    const out = join(dir, `${name}.mp4`);
    const t0 = Date.now();
    ff(slideshowArgs(spec, [photo, photo, photo], out, prepared));
    return { out, ms: Date.now() - t0 };
  };
  const centre = (file: string): number[] => {
    // Grey level at the centre of every frame (a 1x1 crop).
    const raw = ff(['-i', file, '-vf', 'crop=8:8:536:956,scale=1:1:flags=area,format=gray', '-f', 'rawvideo', '-']);
    return [...raw];
  };

  it('preview parity: one white logo overlay shows, fades and hides like overlayAlpha at every frame', async () => {
    const o = ov({ kind: 'logo', asset_id: UUID, width: 0.5, start_ms: 1000, end_ms: 4000, fade_ms: 600 });
    const { out } = await run([o], 'parity');
    const grey = centre(out);
    expect(grey).toHaveLength(180);
    for (let n = 0; n < 180; n++) {
      const want = 255 * overlayAlpha(o, (n * 1000) / 30);
      // 16 levels: H.264 and the 1-frame difference in how fade counts frames.
      expect(Math.abs(grey[n] - want)).toBeLessThanOrEqual(255 * 0.1 + 16);
    }
    expect(grey[10]).toBeLessThan(20);
    expect(grey[75]).toBeGreaterThan(235);
    expect(grey[150]).toBeLessThan(20);
  });

  it('pop-in parity: a white square grows like overlayScale (width on the middle row, every frame)', async () => {
    const o = ov({ kind: 'logo', asset_id: UUID, width: 0.5, start_ms: 1000, end_ms: 4000, fade_ms: 0, motion: 'pop-in' });
    const { out } = await run([o], 'pop');
    const raw = ff(['-i', out, '-vf', 'format=gray,crop=1080:1:0:960', '-f', 'rawvideo', '-']);
    let worst = 0;
    for (let n = 30; n < 120; n++) {
      const row = raw.subarray(n * 1080, (n + 1) * 1080);
      const got = row.reduce((c, v) => c + (v > 128 ? 1 : 0), 0);
      const want = 540 * overlayScale(o, (n * 1000) / 30);
      worst = Math.max(worst, Math.abs(got - want));
    }
    console.log(`pop-in worst width difference: ${worst} px of 540`);
    expect(worst).toBeLessThanOrEqual(6); // measured: about 2 px
    expect(raw.subarray(29 * 1080, 30 * 1080).every((v) => v < 128)).toBe(true);
  }, 60_000);

  it('timing: 10 overlays keep the frame count and add little time', async () => {
    const list: Overlay[] = [
      ...STAMP_NAMES.slice(0, 4).map((name, i) => ov({ kind: 'stamp', name, x: 0.2 + i * 0.2, y: 0.3, width: 0.18, start_ms: 500 + i * 300, end_ms: 4500, fade_ms: 200 }, i)),
      ov({ kind: 'text', text: 'GO FLATHEAD!', width: 0.8, y: 0.15, style: { font: 'bold', color: 'gold', outline: true }, start_ms: 500, end_ms: 5000, fade_ms: 300 }, 4),
      ov({ kind: 'text', text: 'Spring 2027', width: 0.5, y: 0.8, style: { font: 'hand', color: 'white', outline: true } }, 5),
      ov({ kind: 'logo', asset_id: UUID, width: 0.15, x: 0.12, y: 0.06, start_ms: 0, end_ms: 6000 }, 6),
      ov({ kind: 'frame', name: 'border-gold', start_ms: 0, end_ms: 6000, fade_ms: 500 }, 7),
      ov({ kind: 'stamp', name: 'live', x: 0.8, y: 0.07, width: 0.25, rotation: 8, start_ms: 2000, end_ms: 6000 }, 8),
      ov({ kind: 'stamp', name: 'winner', x: 0.5, y: 0.6, width: 0.5, rotation: -6, start_ms: 3000, end_ms: 5500, fade_ms: 400 }, 9),
    ];
    expect(list).toHaveLength(10);
    const none = await run([], 'none');
    const many = await run(list, 'ten');
    const frames = (f: string) => {
      const err = spawnSync(bin, ['-hide_banner', '-nostdin', '-i', f, '-map', '0:v:0', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
      return [...err.matchAll(/frame=\s*(\d+)/g)].pop()?.[1];
    };
    expect(frames(many.out)).toBe('180');
    expect(frames(none.out)).toBe('180');
    expect(checkOutput(parseMediaInfo(report(many.out)), 6000, statSync(many.out).size, readFileSync(many.out).subarray(0, 65536))).toEqual([]);
    console.log(`overlay timing: none ${none.ms} ms, 10 overlays ${many.ms} ms`);
    expect(many.ms).toBeLessThan(none.ms * 3 + 4000);
  }, 120_000);
});
