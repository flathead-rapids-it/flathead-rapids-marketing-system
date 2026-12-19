// Looks (O6): the filter text, the request check, every builder, and a real-ffmpeg comparison with the preview maths (applyLook).
// The real-ffmpeg part runs when FFMPEG_PATH (or ffmpeg on the PATH) has libx264, colorchannelmixer and lutrgb.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOOK_NAMES, applyLook, type LookName } from '@frys/reel-plan';
import { NORMALISE, slideshowArgs, slideshowGraph, slideshowTimeline, videoArgs, type SlideshowSpec } from '../src/reel-args';
import { checkAnyReelRequest } from '../src/reel-beat-request';
import { checkLooks, lookFilter } from '../src/reel-looks';
import { rampVideoArgs } from '../src/reel-ramp';
import { beatGraph, beatSlideshowArgs, type BeatSlideshow } from '../src/reel-timeline';

const A = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e01';
const B = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e02';
const C = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e03';
const OTHER = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e09';
const still = { type: 'still' } as const;

describe('lookFilter', () => {
  it('has no filter for none, nothing or an unknown name, and one for every other look', () => {
    expect(lookFilter(undefined)).toBeNull();
    expect(lookFilter('none')).toBeNull();
    expect(lookFilter('sepia; rm')).toBeNull();
    for (const n of LOOK_NAMES.filter((x) => x !== 'none')) expect(lookFilter(n)).toMatch(/^colorchannelmixer=rr=[\d.]+:rg=.*,lutrgb=r='.*':g='.*':b='.*'$/);
  });
  it('black and white mixes all three channels the same way', () => {
    expect(lookFilter('bw')).toContain('rr=0.2126:rg=0.7152:rb=0.0722:gr=0.2126');
  });
});

describe('checkLooks (trust boundary)', () => {
  it('accepts known names and keeps photo ids from this Reel only', () => {
    expect(checkLooks('warm', { [A]: 'bw', [OTHER]: 'cool' }, [A, B])).toEqual({ look: 'warm', looks: { [A]: 'bw' } });
    expect(checkLooks('none', undefined, [A])).toEqual({});
    expect(checkLooks(undefined, { [A]: 'none' }, [A])).toEqual({ looks: { [A]: 'none' } }); // a photo can switch the Reel look off
  });
  it('matches photo ids without regard to case, stored under the Reel spelling', () => {
    expect(checkLooks(undefined, { [A.toUpperCase()]: 'bw' }, [A])).toEqual({ looks: { [A]: 'bw' } });
    // one photo used twice in a Reel is one entry: both uses follow it
    expect(checkLooks(undefined, { [A]: 'bw' }, [A, B, A])).toEqual({ looks: { [A]: 'bw' } });
  });
  it('refuses unknown names, odd shapes and bad ids', () => {
    expect('error' in checkLooks('neon', undefined, [A])).toBe(true);
    expect('error' in checkLooks(5, undefined, [A])).toBe(true);
    expect('error' in checkLooks('warm', { [A]: 'neon' }, [A])).toBe(true);
    expect('error' in checkLooks('warm', { 'not-an-id': 'warm' }, [A])).toBe(true);
    expect('error' in checkLooks('warm', [A], [A])).toBe(true);
  });
});

describe('request: the look is stored in the spec', () => {
  const body = { kind: 'slideshow', spec: { photos: [A, B, C].map((v) => ({ variant_id: v, ms: 3000 })), motion: 'still', fade_ms: 0 } };
  it('keeps look and looks, drops none, refuses a bad name', () => {
    const ok = checkAnyReelRequest({ ...body, look: 'vivid', looks: { [B]: 'bw', [OTHER]: 'warm' } });
    expect(ok.ok && (ok.value.spec as SlideshowSpec).look).toBe('vivid');
    expect(ok.ok && (ok.value.spec as SlideshowSpec).looks).toEqual({ [B]: 'bw' });
    const none = checkAnyReelRequest({ ...body, look: 'none' });
    expect(none.ok && 'look' in none.value.spec).toBe(false);
    const bad = checkAnyReelRequest({ ...body, look: 'neon' });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.code).toBe('BAD_LOOK');
  });
  it('video Reels take a look but no per-photo looks', () => {
    const v = { kind: 'video', spec: { asset_id: A, start_ms: 0, end_ms: 5000, crop: { x: 0, y: 0, w: 540, h: 960 } }, look: 'cool', looks: { [A]: 'warm' } };
    const r = checkAnyReelRequest(v);
    expect(r.ok && (r.value.spec as { look?: string }).look).toBe('cool');
    expect(r.ok && 'looks' in r.value.spec).toBe(false);
  });
});

describe('the look sits before NORMALISE and before the overlays in every builder', () => {
  const f = lookFilter('warm')!;
  const spec: SlideshowSpec = { photos: [A, B, C].map((v) => ({ variant_id: v, ms: 3000 })), motion: 'still', fade_ms: 0, look: 'warm', looks: { [B]: 'bw' } };
  it('plain slideshow: one look call per photo, the photo look wins', () => {
    const g = slideshowGraph(spec, slideshowTimeline([3000, 3000, 3000], 0));
    expect(g.split(f).length - 1).toBe(2);
    expect(g.split(lookFilter('bw')!).length - 1).toBe(1);
    expect(g).toContain(`${f},${NORMALISE}[v0]`);
    expect(g).toContain(`${lookFilter('bw')},${NORMALISE}[v1]`);
  });
  it('plain slideshow with no look is the same text as before', () => {
    const { look: _l, looks: _s, ...bare } = spec;
    expect(slideshowGraph(bare, slideshowTimeline([3000, 3000, 3000], 0))).not.toContain('colorchannelmixer');
  });
  it('beat slideshow', () => {
    const s: BeatSlideshow = { total_frames: 180, hits: [], clips: [A, B, C].map((v, i) => ({ variant_id: v, start_frame: i * 60, end_frame: i * 60 + 60, fade_frames: 0, motion: still })) };
    const g = beatGraph(s, { look: 'warm', looks: { [B]: 'none' } });
    expect(g.split('colorchannelmixer').length - 1).toBe(2);
    expect(g).toContain(`${f},${NORMALISE}[v0]`);
    expect(g).toContain(`,${NORMALISE}[v1]`);
    expect(g).not.toContain(`${f},${NORMALISE}[v1]`);
  });
  it('plain video and ramp video', () => {
    const crop = { x: 0, y: 0, w: 540, h: 960 };
    const a = videoArgs({ asset_id: A, start_ms: 0, end_ms: 4000, crop, look: 'cool' }, true, '/in.mp4', '/out.mp4');
    expect(a[a.indexOf('-vf') + 1]).toContain(`${lookFilter('cool')},${NORMALISE}`);
    const r = rampVideoArgs({ src_start_ms: 0, crop, total_frames: 120, ramps: [], hits: [] }, '/in.mp4', '/out.mp4', { look: 'cool' });
    expect(r[r.indexOf('-vf') + 1]).toContain(`${lookFilter('cool')},${NORMALISE}`);
  });
  it('with overlays the look is still in the first part of the graph, before the overlay chain', () => {
    const o = [{ input: '/o.png', start: 0, end: 2, fade: 0, x: 0, y: 0 }] as never;
    const a = videoArgs({ asset_id: A, start_ms: 0, end_ms: 4000, crop: { x: 0, y: 0, w: 540, h: 960 }, look: 'cool' }, true, '/in.mp4', '/out.mp4', o);
    const g = a[a.indexOf('-filter_complex') + 1];
    expect(g.indexOf('colorchannelmixer')).toBeGreaterThan(-1);
    expect(g.indexOf('colorchannelmixer')).toBeLessThan(g.indexOf('overlay'));
  });
});

const bin = process.env.FFMPEG_PATH ?? 'ffmpeg';
const enc = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const filt = spawnSync(bin, ['-hide_banner', '-filters'], { encoding: 'utf8' });
const have = enc.status === 0 && /libx264/.test(enc.stdout) && /colorchannelmixer/.test(filt.stdout) && /lutrgb/.test(filt.stdout);
const maybe = have ? describe : describe.skip;
const ff = (args: string[], input?: Buffer) => execFileSync(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 28, input });

/** Stated tolerance. Filter against applyLook on exact RGB: 2 levels (ffmpeg rounds to 8 bits between the colour mix and the lut). A whole render (JPEG, 4:2:0, H.264, range change): 6 levels of 255. */
const FILTER_TOL = 2;
const RENDER_TOL = 6;
const looks = LOOK_NAMES.filter((n): n is Exclude<LookName, 'none'> => n !== 'none');

maybe('real ffmpeg: the render matches the preview maths', () => {
  let dir: string;
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'reel-look-')); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it(`the filter on exact RGB equals applyLook within ${FILTER_TOL} levels (every look, 216 colours + a grey ramp)`, () => {
    const px: number[][] = [];
    for (const r of [0, 51, 102, 153, 204, 255]) for (const g of [0, 51, 102, 153, 204, 255]) for (const b of [0, 51, 102, 153, 204, 255]) px.push([r, g, b]);
    for (let v = 0; v < 256; v += 5) px.push([v, v, v]);
    while (px.length % 2) px.push([0, 0, 0]);
    const w = px.length;
    const raw = Buffer.from(px.flat());
    for (const name of looks) {
      const out = ff(['-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${w}x1`, '-i', 'pipe:0', '-vf', `format=gbrp,${lookFilter(name)},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], raw);
      let worst = 0;
      px.forEach((p, i) => {
        const want = applyLook(name, p[0], p[1], p[2]);
        for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(out[i * 3 + c] - want[c]));
      });
      expect(`${name} ${worst <= FILTER_TOL ? 'ok' : worst}`).toBe(`${name} ok`);
    }
  });

  const colours = [[200, 100, 50], [60, 120, 200], [128, 128, 128]];
  const photos = () => colours.map(([r, g, b], i) => {
    const f = join(dir, `p${i}.jpg`);
    ff(['-f', 'lavfi', '-i', `color=c=0x${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}:s=1080x1920`, '-frames:v', '1', '-q:v', '2', f]);
    return f;
  });
  /** Colour at the centre of each of the three 2 s clips, from a finished file. */
  const centres = (file: string): number[][] => [10, 90, 150].map((n) => [...ff(['-i', file, '-vf', `select=eq(n\\,${n}),crop=8:8:536:956,scale=1:1:flags=area,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'])]);
  const check = (file: string, base: number[][], name: LookName, perPhoto: (LookName | undefined)[] = []) => {
    const got = centres(file);
    got.forEach((g, i) => {
      const want = applyLook(perPhoto[i] ?? name, base[i][0], base[i][1], base[i][2]);
      for (let c = 0; c < 3; c++) expect(`${name} photo ${i} ch ${c}: ${Math.abs(g[c] - want[c]) <= RENDER_TOL ? 'ok' : `${g[c]} vs ${want[c].toFixed(1)}`}`).toBe(`${name} photo ${i} ch ${c}: ok`);
    });
  };

  it(`plain slideshow render equals applyLook within ${RENDER_TOL} levels, per photo look included`, () => {
    const files = photos();
    const spec: SlideshowSpec = { photos: files.map((_, i) => ({ variant_id: [A, B, C][i], ms: 2000 })), motion: 'still', fade_ms: 0 };
    const render = (s: SlideshowSpec, name: string) => { const out = join(dir, `${name}.mp4`); ff(slideshowArgs(s, files, out)); return out; };
    const base = centres(render(spec, 'base'));
    for (const name of looks) check(render({ ...spec, look: name }, name), base, name);
    check(render({ ...spec, look: 'warm', looks: { [B]: 'bw', [C]: 'none' } }, 'mixed'), base, 'warm', [undefined, 'bw', 'none']);
  }, 180_000);

  it('beat slideshow render equals applyLook', () => {
    const files = photos();
    const s: BeatSlideshow = { total_frames: 180, hits: [], clips: [A, B, C].map((v, i) => ({ variant_id: v, start_frame: i * 60, end_frame: i * 60 + 60, fade_frames: 0, motion: still })) };
    const render = (o: object, name: string) => { const out = join(dir, `${name}.mp4`); ff(beatSlideshowArgs(s, files, out, o)); return out; };
    const base = centres(render({}, 'bbase'));
    check(render({ look: 'cool', looks: { [A]: 'faded' } }, 'bcool'), base, 'cool', ['faded']);
  }, 120_000);

  it('plain video and ramp video renders equal applyLook', () => {
    const src = join(dir, 'src.mp4');
    ff(['-f', 'lavfi', '-i', 'color=c=0xc86432:s=1280x720:r=30:d=6', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
    const crop = { x: 0, y: 0, w: 405, h: 720 };
    const mid = (file: string) => [...ff(['-i', file, '-vf', 'select=eq(n\\,60),crop=8:8:536:956,scale=1:1:flags=area,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'])];
    const outs: Record<string, string> = {};
    for (const look of ['none', 'vivid'] as const) {
      outs[`v-${look}`] = join(dir, `v-${look}.mp4`);
      ff(videoArgs({ asset_id: A, start_ms: 0, end_ms: 4000, crop, look }, true, src, outs[`v-${look}`]));
      outs[`r-${look}`] = join(dir, `r-${look}.mp4`);
      ff(rampVideoArgs({ src_start_ms: 0, crop, total_frames: 120, ramps: [], hits: [] }, src, outs[`r-${look}`], { look }));
    }
    for (const k of ['v', 'r']) {
      const b = mid(outs[`${k}-none`]);
      const want = applyLook('vivid', b[0], b[1], b[2]);
      const got = mid(outs[`${k}-vivid`]);
      for (let c = 0; c < 3; c++) expect(Math.abs(got[c] - want[c])).toBeLessThanOrEqual(RENDER_TOL);
    }
  }, 120_000);
});
