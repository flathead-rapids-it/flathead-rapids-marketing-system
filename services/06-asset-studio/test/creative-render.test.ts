// Creative video renderer: encode arguments, dispatcher, and the video job with a mocked database, S3 and ffmpeg.
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { getSlot } from '@frys/ad-specs';
import { cleanRenderId, cleanSpec, ensureCleanRender } from '../src/creative-render/clean.js';
import { JOBS, handleCreativeMessages, parseMessage } from '../src/creative-render/dispatch.js';
import { encodeArgs, profileFor } from '../src/creative-render/encode.js';
import { jobForSlotKind } from '../src/creative-render/jobs.js';
import { videoVariantJob } from '../src/creative-render/video.js';

const M = '6f1a2b3c-0000-4000-8000-000000000001';
const V = '7a000000-0000-4000-8000-000000000001';
const REEL = '9a8b7c6d-0000-4000-8000-000000000010';
const NOELST = join(__dirname, 'fixtures', 'creative-checks', 'noelst.mp4');

describe('encodeArgs', () => {
  const base = { src: '/t/in.mp4', out: '/t/out.mp4', size: { w: 1080, h: 1920 } };
  it('std30: 30 fps constant, no audio, no edit-list flag', () => {
    const a = encodeArgs({ ...base, profile: 'std30' });
    expect(a).toEqual(expect.arrayContaining(['-r', '30', '-fps_mode', 'cfr', '-an', '-movflags', '+faststart']));
    expect(a).not.toContain('-use_editlist');
    expect(a).not.toContain('-c:a');
    expect(a[a.indexOf('-vf') + 1]).toBe('scale=1080:1920:flags=lanczos,setsar=1');
    expect(a[a.length - 1]).toBe('/t/out.mp4');
  });
  it('amazon2997: 29.97 constant, 4.5 Mbps floor, 192k stereo AAC', () => {
    const a = encodeArgs({ ...base, profile: 'amazon2997' });
    expect(a[a.indexOf('-r') + 1]).toBe('30000/1001');
    expect(a[a.indexOf('-minrate') + 1]).toBe('4500k');
    expect(a[a.indexOf('-b:a') + 1]).toBe('192k');
    expect(a[a.indexOf('-ac') + 1]).toBe('2');
    expect(a[a.indexOf('-x264-params') + 1]).toContain('nal-hrd=cbr');
    expect(a).not.toContain('-an');
    expect(a).not.toContain('-use_editlist');
  });
  it('picks the profile from the slot', () => {
    expect(profileFor('amazon2997')).toBe('amazon2997');
    expect(profileFor('std30')).toBe('std30');
    expect(profileFor(null)).toBe('std30');
    expect(getSlot('amazon.dsp_olv.video_9x16')!.profile).toBe('amazon2997');
  });
});

describe('clean master', () => {
  it('derives one stable UUID per master and media version', () => {
    const a = cleanRenderId(M, 1);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(cleanRenderId(M, 1)).toBe(a);
    expect(cleanRenderId(M, 2)).not.toBe(a);
  });
  it('removes overlays and nothing else', () => {
    expect(cleanSpec({ photos: [1], overlays: [{ id: 'x' }], fade_ms: 300 })).toEqual({ photos: [1], overlays: [], fade_ms: 300 });
  });
  it('makes the clean row from the Reel spec with no overlays, then records it on the master', async () => {
    const q: { s: string; p: any[] }[] = [];
    let inserted = false;
    const db = {
      query: async (s: string, p: any[] = []) => {
        s = s.replace(/\s+/g, ' ');
        q.push({ s, p });
        if (s.startsWith('SELECT id, status, storage_key FROM reel_renders')) return { rows: inserted ? [{ id: p[0], status: 'complete', storage_key: 'reels/x.mp4' }] : [] };
        if (s.startsWith('SELECT kind, spec FROM reel_renders')) return { rows: [{ kind: 'slideshow', spec: { photos: [], overlays: [{ id: 'o1' }] } }] };
        if (s.startsWith('INSERT INTO reel_renders')) { inserted = true; return { rows: [] }; }
        if (s.startsWith('SELECT * FROM reel_renders')) return { rows: [{ id: p[0], status: 'complete' }] }; // renderReel skips a finished row
        if (s.startsWith('SELECT status, storage_key FROM reel_renders')) return { rows: [{ status: 'complete', storage_key: 'reels/x.mp4' }] };
        return { rows: [] };
      },
    };
    const master = { id: M, media_version: 1, source: { kind: 'reel', reel_render_id: REEL } };
    const r = await ensureCleanRender({ db, s3: {} as any, bucket: 'b' }, master);
    expect(r.id).toBe(cleanRenderId(M, 1));
    expect(JSON.parse(q.find((x) => x.s.startsWith('INSERT INTO reel_renders'))!.p[2]).overlays).toEqual([]);
    expect(JSON.parse(q.find((x) => x.s.startsWith('UPDATE creative_masters'))!.p[1]).clean_render_id).toBe(r.id);
  });
  it('refuses a master that is not a Reel', async () => {
    await expect(ensureCleanRender({ db: { query: async () => ({ rows: [] }) }, s3: {} as any, bucket: 'b' }, { id: M, media_version: 1, source: { kind: 'clip' } })).rejects.toThrow('Only a Reel');
  });
});

describe('dispatcher', () => {
  it('has one entry per job kind, and video slots map to it', () => {
    expect(Object.keys(JOBS)).toEqual(['video_variant', 'image_variant']);
    expect(jobForSlotKind('video')).toBe('video_variant');
    expect(jobForSlotKind('image')).toBe('image_variant');
  });
  it('reads an EventBridge body and a bare body, and drops anything else', () => {
    expect(parseMessage(JSON.stringify({ 'detail-type': 'studio.creative.requested', detail: { job: 'video_variant', variant_id: V } }))).toEqual({ job: 'video_variant', variant_id: V });
    expect(parseMessage(JSON.stringify({ job: 'video_variant', variant_id: V }))).toEqual({ job: 'video_variant', variant_id: V });
    expect(parseMessage(JSON.stringify({ 'detail-type': 'other', detail: { job: 'video_variant', variant_id: V } }))).toBeNull();
    expect(parseMessage(JSON.stringify({ job: 'video_variant', variant_id: 'nope' }))).toBeNull();
    expect(parseMessage('not json')).toBeNull();
  });
  it('runs known jobs, drops unknown ones, and hands back only a thrown job', async () => {
    const seen: string[] = [];
    const jobs = {
      ok: async (_d: any, j: any) => { seen.push(j.variant_id); return 'done' as const; },
      boom: async () => { throw new Error('db down'); },
    };
    const body = (job: string) => JSON.stringify({ job, variant_id: V });
    const out = await handleCreativeMessages({} as any, { Records: [{ messageId: 'a', body: body('ok') }, { messageId: 'b', body: body('boom') }, { messageId: 'c', body: body('toString') }, { messageId: 'd', body: 'x' }] }, jobs);
    expect(seen).toEqual([V]);
    expect(out.batchItemFailures).toEqual([{ itemIdentifier: 'b' }]);
  });
});

// ---- the video job ----

const STDERR_OK = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'out.mp4':
  Metadata:
    major_brand     : isom
  Duration: 00:00:15.00, start: 0.000000, bitrate: 2500 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1080x1920 [SAR 1:1 DAR 9:16], 2400 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
At least one output file must be specified
`;

let master: any;
let variant: any;
let calls: { s: string; p: any[] }[];
let puts: string[];
let ffCalls: string[][];
let ffFails: boolean;
const mkDb = () => ({
  query: async (s: string, p: any[] = []) => {
    s = s.replace(/\s+/g, ' ').trim();
    calls.push({ s, p });
    if (s.startsWith('SELECT') && s.includes('FROM creative_variants')) return { rows: variant ? [variant] : [] };
    if (s.startsWith('SELECT') && s.includes('FROM creative_masters')) return { rows: master ? [master] : [] };
    if (s.startsWith('UPDATE creative_variants SET status = $2')) return { rows: [{ id: V }] }; // finish() wrote the row
    if (s.includes("SET status = 'rendering'")) return { rows: variant && variant.status === 'pending' ? [{ id: V }] : [] };
    return { rows: [] };
  },
});
const mkDeps = () => ({
  db: mkDb(),
  bucket: 'lib',
  s3: {
    send: async (cmd: any) => {
      const n = cmd.constructor.name;
      if (n === 'GetObjectCommand') return { ContentLength: 10, Body: Readable.from([Buffer.from('data')]) };
      if (n === 'PutObjectCommand') {
        puts.push(cmd.input.Key);
        for await (const _ of cmd.input.Body instanceof Buffer ? [cmd.input.Body] : cmd.input.Body) void _;
      }
      return {};
    },
  } as any,
  ffmpeg: async (args: string[]) => {
    ffCalls.push(args);
    if (ffFails && args.includes('libx264')) throw new Error('ffmpeg failed: secret path /tmp/x');
    const last = args[args.length - 1];
    if (last.endsWith('out.mp4')) copyFileSync(NOELST, last);
    if (last.endsWith('poster.jpg')) copyFileSync(NOELST, last);
    return args.includes('-i') && args.length === 4 ? STDERR_OK : '';
  },
  clean: async () => ({ id: 'c', key: 'reels/c.mp4' }),
});
const final = () => calls.filter((c) => c.s.startsWith('UPDATE creative_variants') && !c.s.includes("'rendering'")).map((c) => c);

beforeEach(() => {
  calls = []; puts = []; ffCalls = []; ffFails = false;
  master = { id: M, kind: 'video', media_version: 1, source: { kind: 'reel', reel_render_id: REEL }, audio_policy: 'none', audio_asset_id: null, consent_state: 'clear' };
  const slot = getSlot('meta.ig_reels.video')!;
  variant = { id: V, master_id: M, media_version: 1, slot_id: slot.id, spec_hash: slot.spec_hash, status: 'pending', stale_reason: null };
});

describe('videoVariantJob', () => {
  it('renders, checks, uploads poster then video, and writes the row', async () => {
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    const slot = getSlot('meta.ig_reels.video')!;
    expect(puts).toEqual([`creatives/${M}/v1/meta.ig_reels.video-1080x1920-${slot.spec_hash.slice(0, 8)}.jpg`, `creatives/${M}/v1/meta.ig_reels.video-1080x1920-${slot.spec_hash.slice(0, 8)}.mp4`]);
    const f = final();
    expect(f).toHaveLength(1);
    expect(['valid', 'valid_unverified']).toContain(f[0].p[1]);
    expect(f[0].p[2]).toBe('std30');
    const checks = JSON.parse(f[0].p[9]);
    expect(checks.find((c: any) => c.id === 'audio_rights')?.ok).toBe(true);
    expect(checks.some((c: any) => c.id === 'moov_first')).toBe(true);
    expect(checks.some((c: any) => String(c.id).startsWith('copy_'))).toBe(false); // words are checked at plan time
    // the encode asked for no audio
    expect(ffCalls.some((a) => a.includes('-an') && a.includes('libx264'))).toBe(true);
  });

  it('fails closed: consent not clear blocks the row and runs no ffmpeg', async () => {
    for (const [state, reason] of [['unknown', 'consent_unknown'], ['blocked', 'consent_blocked'], [undefined, 'consent_unknown']] as const) {
      calls = []; ffCalls = [];
      master.consent_state = state;
      expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('blocked');
      expect(ffCalls).toHaveLength(0);
      expect(calls.find((c) => c.s.includes("status = 'blocked'"))!.p[1]).toBe(reason);
    }
  });

  it('skips a stale row, a changed master, a finished row and a missing row', async () => {
    variant.stale_reason = 'media_changed';
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('skipped');
    variant.stale_reason = null; master.media_version = 2;
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('skipped');
    master.media_version = 1; variant.status = 'valid';
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('skipped');
    variant = null;
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('skipped');
    expect(ffCalls).toHaveLength(0);
  });

  it('does not run when another run holds the row', async () => {
    variant.status = 'rendering'; // claim query only takes pending or long-stale rows (the mock says no)
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('skipped');
    expect(ffCalls).toHaveLength(0);
  });

  it('blocks what V3a cannot make: a wide slot, a music master, a clip master', async () => {
    const wide = getSlot('google.dg.video_16x9')!;
    variant.slot_id = wide.id; variant.spec_hash = wide.spec_hash;
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('blocked');
    expect(calls.find((c) => c.s.includes("status = 'blocked'"))!.p[1]).toBe('needs_reframe');
    const s = getSlot('meta.ig_reels.video')!;
    variant.slot_id = s.id; variant.spec_hash = s.spec_hash;
    master.audio_policy = 'owned';
    calls = [];
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('blocked');
    expect(calls.find((c) => c.s.includes("status = 'blocked'"))!.p[1]).toBe('audio_not_supported');
    expect(ffCalls).toHaveLength(0);
  });

  it('marks the row failed with our own words when ffmpeg breaks, and does not throw', async () => {
    ffFails = true;
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('failed');
    const f = calls.find((c) => c.s.includes("status = 'failed'"))!;
    expect(f.p[1]).toBe('The video could not be made. Ask for the size again.');
    expect(String(f.p[1])).not.toContain('secret');
    expect(puts).toHaveLength(0);
  });

  it('fails a row whose rules changed since it was asked for', async () => {
    variant.spec_hash = 'old';
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('failed');
    expect(ffCalls).toHaveLength(0);
  });

  it('Amazon: encodes with its own profile', async () => {
    const a = getSlot('amazon.dsp_olv.video_9x16')!;
    variant.slot_id = a.id; variant.spec_hash = a.spec_hash;
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    expect(final()[0].p[2]).toBe('amazon2997');
    expect(ffCalls.find((x) => x.includes('libx264'))!).toEqual(expect.arrayContaining(['30000/1001', '4500k', '192k']));
  });
});

describe('fix S: shared tail, floor retry, overlays', () => {
  it('M4: a 9:16 TikTok Reel that lands under the bitrate floor is encoded once more near-constant', async () => {
    const t = getSlot('tiktok.in_feed.video_9x16')!;
    variant.slot_id = t.id; variant.spec_hash = t.spec_hash;
    const low = STDERR_OK.replace('2400 kb/s', '300 kb/s').replace('bitrate: 2500', 'bitrate: 300');
    let probes = 0;
    const deps = mkDeps();
    const base = deps.ffmpeg;
    deps.ffmpeg = async (args: string[]) => {
      await base(args);
      if (args.includes('-i') && args.length === 4) return ++probes === 1 ? low : STDERR_OK;
      return '';
    };
    expect(await videoVariantJob(deps, { variant_id: V })).toBe('done');
    const encodes = ffCalls.filter((a) => a.includes('libx264'));
    expect(encodes).toHaveLength(2);
    expect(encodes[0]).toEqual(expect.arrayContaining(['-crf']));
    expect(encodes[1]).toEqual(expect.arrayContaining(['-minrate', `${Math.ceil(516 * 1.3)}k`]));
  });

  it('M4: a file that meets the floor is encoded once', async () => {
    const t = getSlot('tiktok.in_feed.video_9x16')!;
    variant.slot_id = t.id; variant.spec_hash = t.spec_hash;
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    expect(ffCalls.filter((a) => a.includes('libx264'))).toHaveLength(1);
  });

  it('H2: when the row cannot take the result (consent flipped, row stale) the job is skipped and says so', async () => {
    const deps = mkDeps();
    const q = deps.db.query;
    deps.db = { query: async (s: string, p: any[] = []) => (s.replace(/\s+/g, ' ').startsWith('UPDATE creative_variants SET status = $2') ? { rows: [] } : q(s, p)) };
    expect(await videoVariantJob(deps, { variant_id: V })).toBe('skipped');
  });

  it('H3: the master overlays are drawn into the 9:16 encode, and the words are checked', async () => {
    master.overlays = [{ id: '11111111-1111-4111-8111-111111111111', kind: 'stamp', name: 'star', x: 0.4, y: 0.3, width: 0.3, rotation: 0, start_ms: 0, end_ms: 5000, fade_ms: 0 }];
    master.copy = { primary_texts: ['x'.repeat(250)] };
    expect(await videoVariantJob(mkDeps(), { variant_id: V })).toBe('done');
    const enc = ffCalls.find((a) => a.includes('libx264'))!;
    expect(enc).toContain('-filter_complex');
    expect(enc[enc.indexOf('-filter_complex') + 1]).toContain('overlay=');
    expect(enc.filter((x) => x === '-loop')).toHaveLength(1);
    const checks = JSON.parse(final()[0].p[9]);
    expect(checks.find((c: any) => c.id === 'overlay_in_safe')).toBeTruthy();
    expect(checks.find((c: any) => c.id === 'copy_len')?.ok).toBe(false); // H1: words are checked on every render
  });

  it('H3: with no overlays the encode is the plain chain', async () => {
    await videoVariantJob(mkDeps(), { variant_id: V });
    expect(ffCalls.find((a) => a.includes('libx264'))).not.toContain('-filter_complex');
  });
});
