// V3b: reframed ad videos (crop, blur-fill, trim) from clip, photo and one-clip Reel masters. Mocked database, S3 and ffmpeg,
// plus real ffmpeg runs on tiny files when a local ffmpeg with libx264 exists (FFMPEG_PATH overrides the binary).
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { getSlot } from '@frys/ad-specs';
import { JOBS } from '../src/creative-render/dispatch.js';
import { fileChecks, buildFileInfo } from '../src/creative-checks/index.js';
import { reframeArgs, reframeGraph, firstRate, floorRate } from '../src/creative-render/video-reframe/args.js';
import { durationLimits, fitPlan, overlayTimes, stillMs, trimPlan } from '../src/creative-render/video-reframe/fit.js';
import { reframeVariantJob, videoRouterJob } from '../src/creative-render/video-reframe/job.js';
import { parseMediaInfo } from '../src/reel-args.js';
import { wantsSlideshowCanvas } from '../src/creative-canvas.js';

const M = '6f1a2b3c-0000-4000-8000-000000000001';
const V = '7a000000-0000-4000-8000-000000000001';
const REEL = '9a8b7c6d-0000-4000-8000-000000000010';
const ASSET = '5b000000-0000-4000-8000-000000000002';
const NOELST = join(__dirname, 'fixtures', 'creative-checks', 'noelst.mp4');
const r = (id: string) => getSlot(id)!;

describe('fitPlan', () => {
  const wide = { ratio: { w: 16, h: 9 } };
  const sq = { ratio: { w: 1, h: 1 } };
  const portrait45 = { ratio: { w: 4, h: 5 } };
  const nine = { ratio: { w: 9, h: 16 } };
  it('same shape: scale only', () => {
    expect(fitPlan({ w: 1080, h: 1920 }, nine, null)).toEqual({ mode: 'scale', reframed: false });
  });
  it('9:16 to 1:1 and 4:5: crop a window that holds the focal box', () => {
    const focal = { x: 0.3, y: 0.55, w: 0.3, h: 0.2 };
    const p = fitPlan({ w: 1080, h: 1920 }, sq, focal);
    expect(p.mode).toBe('crop');
    if (p.mode !== 'crop') return;
    expect(p.crop.w).toBe(1080);
    expect(p.crop.h).toBe(1080);
    expect(p.crop.y).toBeLessThanOrEqual(0.55 * 1920);
    expect(p.crop.y + p.crop.h).toBeGreaterThanOrEqual(0.75 * 1920);
    const q = fitPlan({ w: 1080, h: 1920 }, portrait45, focal);
    expect(q.mode).toBe('crop');
  });
  it('a focal box taller than the window: blur-fill, marked reframed', () => {
    expect(fitPlan({ w: 1080, h: 1920 }, sq, { x: 0.3, y: 0.1, w: 0.3, h: 0.8 })).toEqual({ mode: 'blurfill', reframed: true, why: 'focal_outside_crop' });
  });
  it('9:16 to 16:9: blur-fill (a crop would keep 32%); a 16:9 clip to 9:16 crops', () => {
    expect(fitPlan({ w: 1080, h: 1920 }, wide, { x: 0.4, y: 0.4, w: 0.2, h: 0.1 })).toMatchObject({ mode: 'blurfill', why: 'crop_loses_too_much' });
    expect(fitPlan({ w: 1920, h: 1080 }, nine, { x: 0.45, y: 0.3, w: 0.1, h: 0.3 }).mode).toBe('crop');
  });
  it('no focal box: a centred window', () => {
    const p = fitPlan({ w: 1920, h: 1080 }, sq, null);
    expect(p).toMatchObject({ mode: 'crop', crop: { x: 420, w: 1080, h: 1080 } });
  });
});

describe('trimPlan', () => {
  it('leaves a short source alone', () => {
    expect(trimPlan(15_000, { maxMs: 60_000, minMs: 5_000 })).toEqual({ ok: true, frames: 450, trimmed: false });
  });
  it('cuts to the longest allowed length', () => {
    expect(trimPlan(90_000, { maxMs: 60_000, minMs: 0 })).toEqual({ ok: true, frames: 1800, trimmed: true });
  });
  it('cuts on the last whole beat when there is a beat plan', () => {
    // beat 500 ms = 15 frames; 60 s = 1800 frames; exact. Use 7 s limit: 210 frames = 14 beats exactly, so use 7.2 s: 216 -> 14 beats = 210
    expect(trimPlan(30_000, { maxMs: 7_200, minMs: 0 }, 500)).toEqual({ ok: true, frames: 210, trimmed: true });
    // beat 460 ms = 14 frames; 216 frames -> 15 beats = 210
    expect(trimPlan(30_000, { maxMs: 7_200, minMs: 0 }, 460)).toEqual({ ok: true, frames: 210, trimmed: true });
  });
  it('never passes the limit at 29.97 fps (Amazon 120 s)', () => {
    const t = trimPlan(300_000, { maxMs: 120_000, minMs: 6_000 }, null, 30000 / 1001);
    expect(t.ok && (t.frames * 1001) / 30000).toBeLessThanOrEqual(120);
  });
  it('too short is not looped', () => {
    expect(trimPlan(4_000, { maxMs: null, minMs: 5_000 })).toEqual({ ok: false, reason: 'too_short' });
  });
  it('reads the slot rules: longest of any severity, shortest of an error rule', () => {
    expect(durationLimits(r('google.dg.video_16x9').rules)).toMatchObject({ minMs: 5_000, maxMs: 60_000 });
    expect(durationLimits(r('amazon.dsp_olv.video_16x9').rules)).toMatchObject({ minMs: 6_000, maxMs: 120_000 });
  });
  it('a photo plays 6 s, or the slot minimum, never over the maximum', () => {
    expect(stillMs({ minMs: 5_000, maxMs: 60_000 })).toBe(6_000);
    expect(stillMs({ minMs: 10_000, maxMs: 60_000 })).toBe(10_000);
    expect(stillMs({ minMs: 0, maxMs: 4_000 })).toBe(4_000);
  });
});

describe('overlayTimes', () => {
  const o = (id: string, s: number, e: number, f = 300) => ({ id, start_ms: s, end_ms: e, fade_ms: f });
  it('drops what starts after the cut, ends the rest at the cut, shortens the fade', () => {
    const { kept, dropped } = overlayTimes([o('a', 0, 5_000), o('b', 8_000, 12_000), o('c', 9_000, 20_000), o('d', 9_800, 20_000), o('e', 2_000, 2_400, 100)], 10_000);
    expect(kept.map((x) => [x.id, x.start_ms, x.end_ms])).toEqual([['a', 0, 5_000], ['b', 8_000, 10_000], ['c', 9_000, 10_000], ['e', 2_000, 2_400]]);
    expect(dropped).toEqual([{ id: 'd', reason: 'too_brief' }]);
    expect(overlayTimes([o('x', 10_000, 11_000)], 10_000).dropped).toEqual([{ id: 'x', reason: 'after_cut' }]);
    expect(kept.find((x) => x.id === 'c')!.fade_ms).toBe(300);
  });
});

describe('reframeArgs', () => {
  const base = { src: '/t/in.mp4', out: '/t/out.mp4', input: 'video' as const, frames: 300, profile: 'std30' as const, rate: firstRate(null) };
  it('crop to 1:1: crop filter, scale, cfr 30, no audio, no edit-list flag, frame count', () => {
    const a = reframeArgs({ ...base, fit: { mode: 'crop', crop: { x: 0, y: 420, w: 1080, h: 1080 }, reframed: false }, size: { w: 1080, h: 1080 } });
    expect(a[a.indexOf('-filter_complex') + 1]).toBe('[0:v]crop=1080:1080:0:420,scale=1080:1080:flags=lanczos,setsar=1[v]');
    expect(a).toEqual(expect.arrayContaining(['-r', '30', '-fps_mode', 'cfr', '-frames:v', '300', '-an', '-movflags', '+faststart', '-crf', '21']));
    expect(a).not.toContain('-use_editlist');
    expect(a[a.length - 1]).toBe('/t/out.mp4');
  });
  it('blur-fill 16:9: blurred cover background, centred foreground, no black bars', () => {
    const g = reframeGraph({ mode: 'blurfill', reframed: true, why: 'crop_loses_too_much' }, { w: 1920, h: 1080 }, false);
    expect(g).toContain('boxblur=10:2');
    expect(g).toContain('force_original_aspect_ratio=increase,crop=480:270');
    expect(g).toContain('overlay=(W-w)/2:(H-h)/2');
    expect(g).not.toContain('pad=');
  });
  it('a clip starts at its own start time; a photo loops one still picture and is normalised', () => {
    expect(reframeArgs({ ...base, startMs: 2_500, fit: { mode: 'scale', reframed: false }, size: { w: 1080, h: 1920 } })).toEqual(expect.arrayContaining(['-ss', '2.5']));
    const p = reframeArgs({ ...base, input: 'image', fit: { mode: 'scale', reframed: false }, size: { w: 1080, h: 1920 } });
    expect(p.slice(p.indexOf('-loop'), p.indexOf('-loop') + 4)).toEqual(['-loop', '1', '-framerate', '30']);
    expect(p[p.indexOf('-filter_complex') + 1]).toContain('scale=out_range=tv,format=yuv420p');
  });
  it('TikTok floor: higher quality target first, then near-CBR above 516 kbps', () => {
    expect(firstRate(516)).toEqual({ kind: 'crf', crf: 16 });
    expect(firstRate(null)).toEqual({ kind: 'crf', crf: 21 });
    const a = reframeArgs({ ...base, fit: { mode: 'scale', reframed: false }, size: { w: 1080, h: 1920 }, rate: floorRate(516) });
    expect(a[a.indexOf('-minrate') + 1]).toBe('671k');
    expect(a[a.indexOf('-x264-params') + 1]).toContain('nal-hrd=cbr');
  });
  it('Amazon has its own encode: 29.97 fps, 4.5 Mbps near-CBR, silent 192k AAC', () => {
    const a = reframeArgs({ ...base, profile: 'amazon2997', fit: { mode: 'scale', reframed: false }, size: { w: 1920, h: 1080 } });
    expect(a[a.indexOf('-r') + 1]).toBe('30000/1001');
    expect(a[a.indexOf('-minrate') + 1]).toBe('4500k');
    expect(a[a.indexOf('-b:a') + 1]).toBe('192k');
    expect(a).toEqual(expect.arrayContaining(['-map', '[v]', '-map', '1:a:0', '-shortest']));
    expect(a).not.toContain('-an');
  });
});

// ---- the job, mocked ----

const STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'out.mp4':
  Duration: 00:00:15.00, start: 0.000000, bitrate: 2500 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 2400 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
`;
const SRC_STDERR = (w: number, h: number, secs: number) => `Input #0, mov,mp4, from 'source':
  Duration: 00:00:${String(secs).padStart(2, '0')}.00, start: 0.000000, bitrate: 9000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(progressive), ${w}x${h}, 9000 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
`;

let master: any;
let variant: any;
let calls: { s: string; p: any[] }[];
let ffCalls: string[][];
let puts: string[];
let reelKind: string;
let srcInfo: string;
let photoBytes: Buffer;
let outKbps: number;
const mkDeps = () => ({
  db: {
    query: async (s: string, p: any[] = []) => {
      s = s.replace(/\s+/g, ' ').trim();
      calls.push({ s, p });
      if (s.startsWith('SELECT') && s.includes('FROM creative_variants')) return { rows: variant ? [variant] : [] };
      if (s.startsWith('SELECT') && s.includes('FROM creative_masters')) return { rows: master ? [master] : [] };
      if (s.startsWith('UPDATE creative_variants SET status = $2')) return { rows: [{ id: V }] };
      if (s.includes("SET status = 'rendering'")) return { rows: variant && variant.status === 'pending' ? [{ id: V }] : [] };
      if (s.includes('FROM media_assets')) return { rows: [{ media_type: master.source.kind === 'photo' ? 'photo' : 'video', storage_key: 'lib/x', size_bytes: 10 }] };
      if (s.includes('FROM reel_renders')) return { rows: [{ kind: reelKind, spec: { beat: { beat_ms: 500 } } }] };
      return { rows: [] };
    },
  },
  bucket: 'lib',
  s3: {
    send: async (cmd: any) => {
      const n = cmd.constructor.name;
      if (n === 'GetObjectCommand') return { ContentLength: 10, Body: Readable.from([cmd.input.Key === 'lib/x' && master.source.kind === 'photo' ? photoBytes : Buffer.from('data')]) };
      if (n === 'PutObjectCommand') {
        puts.push(cmd.input.Key);
        for await (const _ of cmd.input.Body instanceof Buffer ? [cmd.input.Body] : cmd.input.Body) void _;
      }
      return {};
    },
  } as any,
  ffmpeg: async (args: string[]) => {
    ffCalls.push(args);
    const last = args[args.length - 1];
    if (last.endsWith('out.mp4') || last.endsWith('poster.jpg')) copyFileSync(NOELST, last);
    if (args.includes('-i') && args.length === 4) return args[3].endsWith('out.mp4') ? STDERR.replace('2400 kb/s', `${outKbps} kb/s`) : srcInfo;
    return '';
  },
  clean: async () => ({ id: 'c', key: 'reels/c.mp4' }),
});
const status = () => calls.find((c) => c.s.includes("status = 'blocked'"))?.p[1];
const final = () => calls.filter((c) => c.s.startsWith('UPDATE creative_variants') && !c.s.includes("'rendering'"));
const setSlot = (id: string) => { variant.slot_id = id; variant.spec_hash = r(id).spec_hash; };

beforeEach(() => {
  calls = []; ffCalls = []; puts = []; reelKind = 'video'; outKbps = 2400;
  srcInfo = SRC_STDERR(1080, 1920, 20);
  master = { id: M, kind: 'video', media_version: 1, source: { kind: 'clip', asset_id: ASSET, start_ms: 2_000, end_ms: 17_000 }, audio_policy: 'none', audio_asset_id: null, consent_state: 'clear', focal: { box: { x: 0.3, y: 0.5, w: 0.3, h: 0.2 }, source: 'manual' } };
  variant = { id: V, master_id: M, media_version: 1, slot_id: r('google.dg.video_16x9').id, spec_hash: r('google.dg.video_16x9').spec_hash, status: 'pending', stale_reason: null };
});

describe('reframeVariantJob', () => {
  it('clip master to 16:9: blur-fill, cut from the clip start, checked, uploaded, marked reframed', async () => {
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    const enc = ffCalls.find((a) => a.includes('libx264'))!;
    expect(enc).toEqual(expect.arrayContaining(['-ss', '2', '-frames:v', '450']));
    expect(enc[enc.indexOf('-filter_complex') + 1]).toContain('boxblur');
    const f = final();
    expect(f).toHaveLength(1);
    const checks = JSON.parse(f[0].p[9]);
    expect(checks.find((c: any) => c.id === 'reframed')).toMatchObject({ level: 'warn', ok: false });
    expect(checks.some((c: any) => c.id === 'moov_first')).toBe(true);
    expect(puts).toHaveLength(2);
    expect(['valid', 'valid_unverified', 'invalid']).toContain(f[0].p[1]); // a warn note never makes the status worse
  });

  it('clip master to 1:1: crop around the focal box, no reframed note', async () => {
    setSlot('meta.feed.video_1x1');
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    const enc = ffCalls.find((a) => a.includes('libx264'))!;
    expect(enc[enc.indexOf('-filter_complex') + 1]).toMatch(/^\[0:v\]crop=1080:1080:0:\d+,scale=1080:1080/);
    expect(JSON.parse(final()[0].p[9]).some((c: any) => c.id === 'reframed')).toBe(false);
  });

  it('a clip shorter than the slot minimum is blocked too_short and runs no encode', async () => {
    master.source.end_ms = 5_000; // 3 s; Google needs 5 s
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('blocked');
    expect(status()).toBe('too_short');
    expect(ffCalls.some((a) => a.includes('libx264'))).toBe(false);
  });

  it('SLIDESHOW Reel master: unsupported_until_tb, never valid, no download, no ffmpeg', async () => {
    master.source = { kind: 'reel', reel_render_id: REEL };
    reelKind = 'slideshow';
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('blocked');
    expect(status()).toBe('unsupported_until_tb');
    expect(ffCalls).toHaveLength(0);
    expect(final().filter((c) => String(c.p[1]).startsWith('valid'))).toHaveLength(0);
    expect(puts).toHaveLength(0);
  });

  it('one-clip Reel master with a beat plan: cut on the last whole beat', async () => {
    master.source = { kind: 'reel', reel_render_id: REEL };
    srcInfo = SRC_STDERR(1080, 1920, 59);
    setSlot('amazon.dsp_olv.video_16x9');
    srcInfo = srcInfo.replace('00:00:59.00', '00:02:30.00');
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    const enc = ffCalls.find((a) => a.includes('libx264'))!;
    const frames = Number(enc[enc.indexOf('-frames:v') + 1]);
    const beat = Math.round((500 * 30000) / 1001 / 1000); // 15 frames
    expect(frames % beat).toBe(0);
    expect((frames * 1001) / 30000).toBeLessThanOrEqual(120);
    expect(enc[enc.indexOf('-r') + 1]).toBe('30000/1001');
    expect(enc).toEqual(expect.arrayContaining(['4500k', '192k']));
  });

  it('photo master: a 6 s still video, cropped for 4:5', async () => {
    master = { ...master, kind: 'image', source: { kind: 'photo', asset_id: ASSET }, focal: null };
    photoBytes = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#808080' } }).jpeg().toBuffer();
    setSlot('meta.ig_feed.video_4x5');
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    const enc = ffCalls.find((a) => a.includes('libx264'))!;
    expect(enc).toEqual(expect.arrayContaining(['-loop', '1', '-frames:v', '180']));
    expect(enc[enc.indexOf('-filter_complex') + 1]).toContain('crop=240:300');
  });

  it('TikTok floor: a measured miss is re-encoded once as near-CBR', async () => {
    setSlot('tiktok.in_feed.video_9x16');
    outKbps = 200;
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    const encs = ffCalls.filter((a) => a.includes('libx264'));
    expect(encs).toHaveLength(2);
    expect(encs[0]).toEqual(expect.arrayContaining(['-crf', '16']));
    expect(encs[1]).toEqual(expect.arrayContaining(['-minrate', '671k']));
  });

  it('TikTok floor met on the first encode: one encode', async () => {
    setSlot('tiktok.in_feed.video_9x16');
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    expect(ffCalls.filter((a) => a.includes('libx264'))).toHaveLength(1);
  });

  it('fails closed on consent, and blocks music masters', async () => {
    master.consent_state = 'unknown';
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('blocked');
    expect(status()).toBe('consent_unknown');
    master.consent_state = 'clear'; master.audio_policy = 'owned'; calls = [];
    expect(await reframeVariantJob(mkDeps(), { variant_id: V })).toBe('blocked');
    expect(status()).toBe('audio_not_supported');
    expect(ffCalls).toHaveLength(0);
  });

  it('ffmpeg breaking marks the row failed in our own words and does not throw', async () => {
    const d = mkDeps();
    d.ffmpeg = async (a: string[]) => { if (a.includes('libx264')) throw new Error('ffmpeg failed: /tmp/secret'); return srcInfo; };
    expect(await reframeVariantJob(d, { variant_id: V })).toBe('failed');
    expect(calls.find((c) => c.s.includes("status = 'failed'"))!.p[1]).toBe('The video could not be made. Ask for the size again.');
  });
});

describe('router', () => {
  it('the dispatcher entry for video_variant is the router wrapped by the Tier B slideshow hook (#457)', async () => {
    expect(JOBS.video_variant).not.toBe(videoRouterJob);
    // A non-slideshow master goes through the wrapper to the router: the clip master is reframed, never sent to the canvas path.
    setSlot('google.dg.video_16x9');
    expect(await wantsSlideshowCanvas(mkDeps(), V)).toBe(false);
    await JOBS.video_variant(mkDeps(), { variant_id: V });
    expect(ffCalls.some((a) => a.includes('libx264') && a.includes('-filter_complex'))).toBe(true);
    // A slideshow Reel master on a wide slot is taken by the canvas path, not by the router (which would say unsupported_until_tb).
    calls = []; ffCalls = [];
    master.source = { kind: 'reel', reel_render_id: REEL };
    reelKind = 'slideshow';
    expect(await wantsSlideshowCanvas(mkDeps(), V)).toBe(true);
    await JOBS.video_variant(mkDeps(), { variant_id: V });
    expect(status()).not.toBe('unsupported_until_tb');
  });
  it('9:16 slot from a Reel master stays with V3a; a wide slot or a clip master goes to the reframe job', async () => {
    master.source = { kind: 'reel', reel_render_id: REEL };
    setSlot('meta.ig_reels.video');
    await videoRouterJob(mkDeps(), { variant_id: V }); // V3a path (its own clean step is the mock)
    expect(calls.some((c) => c.s.includes('FROM reel_renders'))).toBe(false);
    calls = [];
    setSlot('google.dg.video_16x9');
    reelKind = 'slideshow';
    await videoRouterJob(mkDeps(), { variant_id: V });
    expect(status()).toBe('unsupported_until_tb');
    calls = []; ffCalls = [];
    master.source = { kind: 'clip', asset_id: ASSET, start_ms: 0, end_ms: 10_000 };
    setSlot('meta.ig_reels.video');
    await videoRouterJob(mkDeps(), { variant_id: V });
    expect(ffCalls.some((a) => a.includes('libx264') && a.includes('-filter_complex'))).toBe(true);
  });
});

// ---- real ffmpeg on tiny files ----

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
const hasX264 = (() => {
  const x = spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  return x.status === 0 && /libx264/.test(x.stdout);
})();

(hasX264 ? describe : describe.skip)('with local ffmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reframe-test-'));
  const src = join(dir, 'src.mp4');
  // 270x480 orange picture with a red block (the "focal" box) at x 100..160, y 300..360.
  beforeAll(() => {
    const a = ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xd0a040:s=270x480:r=30:d=1,drawbox=x=100:y=300:w=60:h=60:color=red:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src];
    expect(spawnSync(FFMPEG, a).status).toBe(0);
  });
  const run = (slotId: string, fit: any, rate = firstRate(null)) => {
    const out = join(dir, `${slotId}.mp4`);
    const slot = r(slotId);
    const res = spawnSync(FFMPEG, reframeArgs({ src, out, input: 'video', frames: 15, fit, profile: slot.profile ?? 'std30', size: slot.size, rate }).slice(0), { encoding: 'utf8' });
    expect(res.status).toBe(0);
    return out;
  };
  const frame = (file: string, w: number, h: number) => spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 }).stdout as Buffer;
  const px = (b: Buffer, w: number, x: number, y: number) => { const i = (y * w + x) * 3; return [b[i], b[i + 1], b[i + 2]]; };

  it('4:5, 1:1 and 16:9 files have exactly the slot size, constant fps, H.264, and no audio', () => {
    const focal = { x: 100 / 270, y: 300 / 480, w: 60 / 270, h: 60 / 480 };
    for (const id of ['meta.ig_feed.video_4x5', 'meta.feed.video_1x1', 'google.dg.video_16x9']) {
      const slot = r(id);
      const out = run(id, fitPlan({ w: 270, h: 480 }, slot, focal));
      const err = spawnSync(FFMPEG, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
      const info = parseMediaInfo(err);
      expect([info.width, info.height]).toEqual([slot.size.w, slot.size.h]);
      expect(info.audio).toBeNull();
      const checks = fileChecks({ slot, info: buildFileInfo({ stderr: err, bytes: 1000, head: readFileSync(out).subarray(0, 100_000), encodedCfr: true }), audio_policy: 'none' });
      for (const c of checks.filter((x) => ['ratio', 'size_exact', 'size_min', 'codec', 'pix_fmt', 'cfr', 'moov_first', 'audio_absent'].includes(x.id))) expect([c.id, c.ok]).toEqual([c.id, true]);
    }
  });

  it('crop to 1:1 keeps the red focal block', () => {
    const slot = r('meta.feed.video_1x1');
    const fit = fitPlan({ w: 270, h: 480 }, slot, { x: 100 / 270, y: 300 / 480, w: 60 / 270, h: 60 / 480 });
    expect(fit.mode).toBe('crop');
    const f = frame(run('meta.feed.video_1x1', fit), 1080, 1080);
    const c = (fit as any).crop;
    const x = Math.round(((130 - c.x) / c.w) * 1080);
    const y = Math.round(((330 - c.y) / c.h) * 1080);
    const [R, G] = px(f, 1080, x, y);
    expect(R).toBeGreaterThan(180);
    expect(G).toBeLessThan(90);
  });

  it('blur-fill 16:9 has no black rows at the top or bottom, and the picture sits in the middle', () => {
    const out = run('google.dg.video_16x9', fitPlan({ w: 270, h: 480 }, r('google.dg.video_16x9'), null));
    const f = frame(out, 1920, 1080);
    for (const [x, y] of [[10, 2], [960, 2], [10, 1077], [1900, 1077]]) expect(px(f, 1920, x, y)[0]).toBeGreaterThan(150); // orange, not black
    const [R, G] = px(f, 1920, 960 + 4, 700); // inside the foreground: orange, not black
    expect(R + G).toBeGreaterThan(100);
  });

  it('a photo master becomes a video of the asked length, and Amazon gets its audio track', () => {
    const jpg = join(dir, 'p.jpg');
    expect(spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=400x300', '-frames:v', '1', jpg]).status).toBe(0);
    const out = join(dir, 'photo-amazon.mp4');
    const slot = r('amazon.dsp_olv.video_16x9');
    const res = spawnSync(FFMPEG, reframeArgs({ src: jpg, out, input: 'image', frames: 60, fit: { mode: 'scale', reframed: false }, profile: 'amazon2997', size: slot.size, rate: firstRate(null) }));
    expect(res.status).toBe(0);
    const info = parseMediaInfo(spawnSync(FFMPEG, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr);
    expect(info.audio).toBe('aac');
    expect(info.durationMs).toBeGreaterThan(1900);
    expect(info.durationMs).toBeLessThan(2200);
    expect(info.fps).toBeCloseTo(29.97, 1);
  });
});
