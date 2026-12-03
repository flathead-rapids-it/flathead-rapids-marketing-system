// D4: a beat plan sent to POST /reels reaches the beat builders in the render job.
import express from 'express';
import request from 'supertest';
import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { plan, type BeatGrid, type PlanRequest } from '@frys/reel-plan';
import { checkBeatRequest } from '../src/reel-beat-request';
import { countFrames, renderReel } from '../src/reel-render';
import { createReelsRouter } from '../src/routes/reels';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: () => (req: any, _res: any, next: any) => {
    req.user = { oid: 'u1', roles: ['marketing_manager'] };
    next();
  },
}));

const ID = '11111111-2222-4333-8444-555555555555';
const ASSET = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const PHOTOS = ['1', '2', '3', '4', '5', '6'].map((n) => `7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6${n}`);
const CROP = { x: 0, y: 0, w: 1080, h: 1920 };

const grid = (): BeatGrid => {
  const beats = Array.from({ length: 160 }, (_, i) => 250 + i * 500);
  return {
    audio_id: '1', bpm: 120, beats_per_bar: 4, beats_ms: beats, strength: beats.map((_, i) => (i % 4 === 0 ? 80 : 40)), downbeats: beats.map((_, i) => i).filter((i) => i % 4 === 0),
    first_stable_beat_idx: 0, analyzed_to_ms: 80_000, sections: [{ start_ms: 0, end_ms: 80_000, energy: 'mid', change_strength: 0 }],
    drops: [{ t_ms: 10_250, beat_idx: 20, kind: 'drop', strength: 85 }], confidence: { overall: 0.9, label: 'good', half_double_risk: false },
  };
};
const showReq = (): PlanRequest => ({ schema: 'reel-plan-request/1', kind: 'slideshow', grid: grid(), style: 'punchy', photos: PHOTOS.map((id) => ({ id })), length: { target_ms: 20_000 } });
const videoReq = (): PlanRequest => ({ schema: 'reel-plan-request/1', kind: 'video', grid: grid(), style: 'punchy', length: { target_ms: 20_000 }, video: { duration_ms: 40_000, fps: 60 } });
const showBody = () => { const r = showReq(); return { kind: 'slideshow', beat: { request: r, plan: plan(r) } }; };
const videoBody = () => { const r = videoReq(); return { kind: 'video', spec: { asset_id: ASSET, crop: CROP }, beat: { request: r, plan: plan(r) } }; };

describe('checkBeatRequest crops', () => {
  const C = { x: 10, y: 20, w: 540, h: 960 };
  it('keeps crops for photos in the plan and drops the rest', () => {
    const body: any = { ...showBody(), spec: { crops: { [PHOTOS[0]]: C, '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e69': C } } };
    const c = checkBeatRequest(body);
    if (!c.ok) throw new Error(c.message);
    expect((c.value.spec as any).crops).toEqual({ [PHOTOS[0]]: C });
  });
  it('refuses a crop of the wrong shape with a clear message', () => {
    const c = checkBeatRequest({ ...showBody(), crops: { [PHOTOS[0]]: { ...C, h: 500 } } });
    expect(c).toMatchObject({ ok: false, status: 400 });
    expect((c as any).message).toMatch(/shape/);
  });
});

describe('checkBeatRequest', () => {
  it('turns a slideshow plan into a spec that carries the checked plan', () => {
    const c = checkBeatRequest(showBody());
    if (!c.ok) throw new Error(c.message);
    expect(c.value.kind).toBe('slideshow');
    const spec: any = c.value.spec;
    expect(spec.beat.beat_ms).toBe(500);
    expect(spec.beat.plan.schema).toBe('reel-plan/1');
    expect(spec.photos.length).toBe(spec.beat.plan.clips.length);
    expect(c.durationMs).toBe(Math.round((spec.beat.plan.total_frames * 1000) / 30));
  });
  it('turns a video plan into a spec with the asset, crop and trim from the plan', () => {
    const c = checkBeatRequest(videoBody());
    if (!c.ok) throw new Error(c.message);
    const spec: any = c.value.spec;
    expect(spec).toMatchObject({ asset_id: ASSET, crop: CROP });
    expect(spec.end_ms).toBeGreaterThan(spec.start_ms);
    expect(spec.beat.plan.speed_ramps.length).toBeGreaterThan(0);
  });
  it('re-runs the check: a plan with a clip moved is refused or flagged', () => {
    const b: any = showBody();
    b.beat.plan.clips[1].start_frame += 1;
    const c = checkBeatRequest(b);
    expect(c.ok).toBe(false);
  });
  it('refuses a plan of the other kind, a missing crop, and a plan with errors', () => {
    const b: any = showBody();
    expect(checkBeatRequest({ ...b, kind: 'video' }).ok).toBe(false);
    const v: any = videoBody();
    expect(checkBeatRequest({ ...v, spec: { asset_id: ASSET } }).ok).toBe(false);
    const e: any = showBody();
    e.beat.request.length = { target_ms: 2000 };
    e.beat.plan = { ...e.beat.plan };
    expect(checkBeatRequest(e).ok).toBe(false);
  });
});

let inserts: any[];
const app = () => {
  const a = express();
  a.use(express.json({ limit: '5mb' }));
  a.use(
    createReelsRouter({
      bucket: 'b',
      s3: { send: async () => ({}) } as any,
      auth: { tenantId: 't', clientId: 'c' },
      sign: async () => 'u',
      publish: async () => {},
      db: {
        query: async (sql: string, params: any[] = []) => {
          if (sql.startsWith('INSERT INTO reel_renders')) {
            inserts.push(params);
            return { rows: [{ id: ID, kind: params[0], spec: JSON.parse(params[1]), status: 'pending', created_by: params[2] }] };
          }
          if (sql.includes('FROM asset_variants')) return { rows: [{ asset_id: ASSET, preset: 'story', status: 'complete' }] };
          if (sql.includes('media_type')) return { rows: [{ media_type: 'video', size_bytes: '1000' }] };
          if (sql.includes('FROM media_assets')) return { rows: [{ id: ASSET }] };
          return { rows: [] };
        },
      },
    })
  );
  return a;
};

describe('POST /reels with a beat plan', () => {
  beforeEach(() => { inserts = []; });
  it('202 and stores the checked plan for a slideshow and a video', async () => {
    for (const body of [showBody(), videoBody()]) {
      const res = await request(app()).post('/reels').send(body);
      expect(res.status).toBe(202);
    }
    expect(JSON.parse(inserts[0][1]).beat.plan.kind).toBe('slideshow');
    expect(JSON.parse(inserts[1][1]).beat.plan.kind).toBe('video');
  });
  it('422 for a plan with errors and 400 for a body that is not a plan', async () => {
    const e: any = showBody();
    e.beat.plan.clips[1].start_frame += 1;
    const bad = await request(app()).post('/reels').send(e);
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('PLAN_HAS_ERRORS');
    expect((await request(app()).post('/reels').send({ kind: 'slideshow', beat: { request: {}, plan: {} } })).status).toBe(400);
    expect(inserts).toHaveLength(0);
  });
});

// ---- the render job ----
const SOURCE = `  Duration: 00:00:40.00, start: 0.000000, bitrate: 17000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv), 1080x1920, 17000 kb/s, 60 fps, 60 tbr (default)
  Stream #0:1[0x2](und): Audio: aac (LC), 44100 Hz, stereo, fltp (default)`;
const box = (type: string, size: number) => { const b = Buffer.alloc(size); b.writeUInt32BE(size, 0); b.write(type, 4, 'latin1'); return b; };
const MP4_OK = Buffer.concat([box('ftyp', 24), box('moov', 100), box('mdat', 50)]);

let row: any;
let calls: string[][];
let frameReport: string;
let totalFrames: number;
const outReport = () => {
  const sec = (totalFrames / 30).toFixed(3).padStart(6, '0');
  return `  Duration: 00:00:${sec}, start: 0.000000, bitrate: 6000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1080x1920 [SAR 1:1 DAR 9:16], 6000 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 2 kb/s (default)`;
};
const ffmpeg = async (args: string[], allow?: boolean) => {
  calls.push(args);
  if (allow) {
    if (args.includes('null')) return frameReport;
    return args.at(-1)!.endsWith('out.mp4') ? outReport() : SOURCE;
  }
  if (args.includes('-frames:v')) { await writeFile(args.at(-1)!, 'jpg'); return ''; }
  await writeFile(args.at(-1)!, MP4_OK);
  return '';
};
const deps = () => ({
  ffmpeg,
  bucket: 'b',
  db: {
    query: async (text: string, params: any[] = []) => {
      if (text.startsWith('SELECT * FROM reel_renders')) return { rows: [row] };
      if (text.includes('media_type')) return { rows: [{ media_type: 'video', storage_key: 'originals/a.mov', size_bytes: '1000' }] };
      if (text.includes('FROM media_assets')) return { rows: [{ id: ASSET }] };
      if (text.includes('FROM asset_variants')) return { rows: [{ asset_id: ASSET, preset: 'story', status: 'complete', storage_key: `v/${params[0]}.jpg` }] };
      return { rows: [] };
    },
  },
  s3: {
    send: async (cmd: any) => {
      if (cmd.constructor.name === 'GetObjectCommand') return { ContentLength: 10, Body: Readable.from([Buffer.from('data')]) };
      if (cmd.constructor.name === 'PutObjectCommand') for await (const _ of (cmd.input.Body instanceof Buffer ? [cmd.input.Body] : cmd.input.Body)) void _;
      return {};
    },
  } as any,
});

describe('renderReel with a beat plan', () => {
  beforeEach(() => { calls = []; });
  it('a slideshow uses the beat graph (one input per clip) and checks the frame count', async () => {
    const c: any = checkBeatRequest(showBody());
    totalFrames = c.value.spec.beat.plan.total_frames;
    frameReport = `frame= ${totalFrames} fps=0.0 q=-1.0 Lsize=N/A`;
    row = { id: ID, kind: 'slideshow', status: 'pending', spec: c.value.spec };
    expect(await renderReel(deps(), ID)).toBe('complete');
    const run = calls.find((a) => a.includes('-filter_complex'))!;
    expect(run.filter((a) => a === '-i')).toHaveLength(c.value.spec.beat.plan.clips.length + 1);
    expect(run[run.indexOf('-filter_complex') + 1]).toContain('zoompan');
  });
  it('a video uses setpts ramps', async () => {
    const c: any = checkBeatRequest(videoBody());
    totalFrames = c.value.spec.beat.plan.total_frames;
    frameReport = `frame= ${totalFrames}`;
    row = { id: ID, kind: 'video', status: 'pending', spec: c.value.spec };
    expect(await renderReel(deps(), ID)).toBe('complete');
    const run = calls.find((a) => a.includes('-vf'))!;
    expect(run[run.indexOf('-vf') + 1]).toContain('setpts=');
  });
  it('a picture with the wrong number of frames is a permanent failure', async () => {
    const c: any = checkBeatRequest(showBody());
    totalFrames = c.value.spec.beat.plan.total_frames;
    frameReport = `frame= ${totalFrames - 1}`;
    row = { id: ID, kind: 'slideshow', status: 'pending', spec: c.value.spec };
    expect(await renderReel(deps(), ID)).toBe('failed');
  });
  it('no frame= in ffmpeg output: other checks pass, so the Reel is accepted', async () => {
    const c: any = checkBeatRequest(showBody());
    totalFrames = c.value.spec.beat.plan.total_frames;
    frameReport = 'size=N/A time=00:00:12.00 bitrate=N/A speed=40x';
    row = { id: ID, kind: 'slideshow', status: 'pending', spec: c.value.spec };
    expect(await renderReel(deps(), ID)).toBe('complete');
    const count = calls.find((a) => a.includes('null'))!;
    expect(count).not.toContain('copy');
  });
  it('no frame= and another check fails: the error carries the end of ffmpeg output', async () => {
    const c: any = checkBeatRequest(showBody());
    totalFrames = c.value.spec.beat.plan.total_frames;
    frameReport = 'size=N/A time=00:00:12.00 SAMPLE-TAIL';
    row = { id: ID, kind: 'slideshow', status: 'pending', spec: c.value.spec };
    const orig = deps();
    const bad = { ...orig, s3: orig.s3 };
    const wrongLen = async (args: string[], allow?: boolean) => {
      const r = await ffmpeg(args, allow);
      return allow && args.at(-1)!.endsWith('out.mp4') ? r.replace(/Duration: [\d:.]+/, 'Duration: 00:00:03.000') : r;
    };
    let saved = '';
    const db = { query: async (t: string, p: any[] = []) => { if (t.includes("status = 'failed'")) saved = p[1]; return orig.db.query(t, p); } };
    expect(await renderReel({ ...bad, ffmpeg: wrongLen, db } as any, ID)).toBe('failed');
    expect(saved).toContain('SAMPLE-TAIL');
  });
  it('countFrames reads the last progress line', () => {
    expect(countFrames('frame=    1 fps=0\rframe=  300 fps=9 q=-1.0')).toBe(300);
    expect(countFrames('nothing')).toBeNull();
  });
});
