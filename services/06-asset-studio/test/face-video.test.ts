// Face scan of videos on a real (in-memory) database. Rekognition, S3 and ffmpeg are fakes: no AWS call, no spend, no real video.
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { scanVideo, frameArgs, frameInterval, frameMs, parseDuration } from '../src/face-video';
import { scanPhoto } from '../src/faces';
import { handleVideoMessages, assetIdOf } from '../src/face-video-lambda';
import { findScanCandidates, runSweep } from '../src/face-sweep';
import { scanRunningOn } from '../src/face-erase';
import { MAX_ATTEMPTS } from '../src/face-config';
import { COST_PER_CALL_USD, MAX_FRAMES_PER_VIDEO, WORST_CASE_VIDEO_LIMIT_USD, WORST_CASE_VIDEO_USD } from '../src/face-config';
import { monthSpend } from '../src/face-spend';
import { newFaceTestDb, type FaceTestDb } from './helpers/face-db';

jest.setTimeout(60_000);

let db: FaceTestDb;
let frameJpeg: Buffer;
let collection: Map<string, { ext: string; person: string; sharp: number }>;
let rekCalls: string[];
let nextRek: number;
/** Who is in frame number i (0 based), as labels. */
let script: (i: number) => string[];
let throwAtFrame = -1;
let indexed: number;
let probeText: string;
let frameCount: number;
let ffmpegCalls: string[][];
let s3Reads: string[];
let videoBytes: number;
let allSharp: number[];

const probe = (secs: number, video = true) => `Input #0, mov\n  Duration: 00:00:${String(secs).padStart(2, '0')}.00, start: 0\n${video ? '  Stream #0:0: Video: h264, yuv420p, 1280x720\n' : '  Stream #0:0: Audio: aac\n'}`;

const rekognition = {
  send: async (cmd: any) => {
    const name = cmd.constructor.name;
    rekCalls.push(name);
    const i = cmd.input;
    if (name === 'IndexFacesCommand') {
      const ext = i.ExternalImageId as string;
      const ms = Number(ext.split(':')[1]);
      const idx = indexed++;
      if (idx === throwAtFrame) throw Object.assign(new Error('secret'), { name: 'ThrottlingException' });
      return {
        FaceRecords: script(Math.round(ms / 3000)).map((person, n) => {
          const id = `rek-${nextRek++}`;
          const sharpness = 50 + ((nextRek * 7) % 40);
          collection.set(id, { ext, person, sharp: sharpness });
          allSharp.push(sharpness);
          return { Face: { FaceId: id, BoundingBox: { Left: 0.05 + n * 0.3, Top: 0.2, Width: 0.2, Height: 0.3 } }, FaceDetail: { Quality: { Sharpness: sharpness } } };
        }),
      };
    }
    if (name === 'SearchFacesCommand') {
      const me = collection.get(i.FaceId)!;
      return { FaceMatches: [...collection].filter(([id, f]) => id !== i.FaceId && f.person === me.person).map(([id, f]) => ({ Similarity: 99, Face: { FaceId: id, ExternalImageId: f.ext } })) };
    }
    if (name === 'DeleteFacesCommand') {
      for (const id of i.FaceIds) collection.delete(id);
      return {};
    }
    throw new Error(`unexpected ${name}`);
  },
} as any;

const s3 = {
  send: async (cmd: any) => {
    const n = cmd.constructor.name;
    if (n === 'GetObjectCommand') {
      s3Reads.push(cmd.input.Key);
      return { Body: Readable.from([Buffer.from('video-bytes')]), ContentLength: videoBytes };
    }
    return {};
  },
} as any;

/** Fake ffmpeg: the probe call returns the text; the frame call writes `frameCount` small JPEGs into the folder of the output pattern. */
const ffmpeg = async (args: string[]) => {
  ffmpegCalls.push(args);
  if (!args.includes('-vf')) return probeText;
  const pattern = args[args.length - 1];
  const dir = pattern.slice(0, pattern.lastIndexOf('/'));
  const { writeFile } = await import('node:fs/promises');
  for (let k = 1; k <= frameCount; k++) await writeFile(`${dir}/frame_${String(k).padStart(4, '0')}.jpg`, frameJpeg);
  return '';
};
const deps = () => ({ db, s3, rekognition, bucket: 'library', collection: 'faces-test', ffmpeg });

const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
async function video(): Promise<{ id: string; storage_key: string }> {
  const id = randomUUID();
  await q("INSERT INTO media_assets (id, media_type, storage_key) VALUES ($1, 'video', 'orig.mov')", [id]);
  return { id, storage_key: 'orig.mov' };
}
const scanRow = async (id: string) => (await q('SELECT * FROM face_scans WHERE asset_id = $1', [id])).rows[0];
const dets = async (id: string) => (await q('SELECT * FROM face_detections WHERE asset_id = $1 ORDER BY first_ms, face_id', [id])).rows;
const tmpLeft = () => readdirSync(tmpdir()).filter((f) => f.startsWith('face-video-')).length;

beforeAll(async () => {
  db = await newFaceTestDb();
  frameJpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
}, 60_000);
afterAll(() => db.end());
beforeEach(async () => {
  await db.reset();
  collection = new Map();
  rekCalls = [];
  nextRek = 1;
  script = () => [];
  throwAtFrame = -1;
  indexed = 0;
  probeText = probe(31);
  frameCount = 11;
  ffmpegCalls = [];
  s3Reads = [];
  videoBytes = 1000;
  allSharp = [];
  delete process.env.FACE_MONTHLY_CAP_USD;
  delete process.env.FACE_SCAN_ENABLED;
  delete process.env.FACE_VIDEO_ENABLED;
  await q("INSERT INTO face_flags (key, value) VALUES ('video_enabled', 'true')"); // videos are off by default; most tests need them on
});

describe('the frame plan', () => {
  it('is a frame every 3 seconds, and a longer gap for a long video so it never passes 100 frames', () => {
    expect(frameInterval(null)).toBe(3);
    expect(frameInterval(31)).toBe(3);
    expect(frameInterval(300)).toBe(3);
    expect(frameInterval(600)).toBe(6);
    expect(frameInterval(3600)).toBe(36);
    expect(frameMs(4, 3)).toBe(12000);
    expect(frameMs(1, 36)).toBe(36000);
  });
  it('reads the duration from ffmpeg and puts the limits in the arguments', () => {
    expect(parseDuration('Duration: 01:02:03.50, start')).toBeCloseTo(3723.5);
    expect(parseDuration('nothing here')).toBeNull();
    const a = frameArgs('/in', '/out/frame_%04d.jpg', 36);
    expect(a).toContain('fps=1/36,scale=\'min(1280,iw)\':-2');
    expect(a[a.indexOf('-frames:v') + 1]).toBe(String(MAX_FRAMES_PER_VIDEO));
  });
  it('the worst case for one video stays under the limit', () => {
    expect(WORST_CASE_VIDEO_USD).toBeLessThanOrEqual(WORST_CASE_VIDEO_LIMIT_USD);
  });
});

describe('scanVideo', () => {
  it('groups the people across frames, keeps 3 vectors per person, one detection per person with first and last time', async () => {
    script = (i) => [...(i <= 4 ? ['ann'] : []), ...(i >= 3 && i <= 8 ? ['bob'] : [])];
    const v = await video();
    const r = await scanVideo(deps(), v);
    expect(r).toMatchObject({ status: 'scanned', faces: 2, created: 2 });
    const rows = await dets(v.id);
    expect(rows).toHaveLength(2);
    const ann = rows.find((x) => x.first_ms === 0)!;
    const bob = rows.find((x) => x.first_ms === 9000)!;
    expect(ann).toMatchObject({ media_type: 'video', last_ms: 12000, frames_seen: 5 });
    expect(bob).toMatchObject({ last_ms: 24000, frames_seen: 6 });
    expect(ann.rek_extra).toHaveLength(2);
    expect(bob.rek_extra).toHaveLength(2);
    expect(collection.size).toBe(6); // 3 per person, 5 and 6 were indexed
    expect((await q('SELECT COUNT(*) AS n FROM faces')).rows[0].n).toBe(2);
    expect(await scanRow(v.id)).toMatchObject({ status: 'scanned', media_type: 'video', frames: 11, face_count: 2 });
    expect(tmpLeft()).toBe(0);
  });

  it('the vectors it keeps are the sharpest ones', async () => {
    script = () => ['ann'];
    const v = await video();
    await scanVideo(deps(), v);
    const [row] = await dets(v.id);
    const keptIds = [row.rek_face_id, ...row.rek_extra];
    const kept = keptIds.map((id: string) => collection.get(id)!.sharp).sort((x: number, y: number) => y - x);
    expect(kept).toEqual([...allSharp].sort((x, y) => y - x).slice(0, 3)); // the best three of all 11 frames
    expect(collection.size).toBe(3);
    expect(row.sharpness).toBe(Math.max(...kept));
  });

  it('two faces in one frame are two groups, and a person already known from a photo keeps that group', async () => {
    script = (i) => (i === 0 ? ['twin', 'twin'] : ['ann']);
    const photo = randomUUID();
    await q("INSERT INTO media_assets (id, storage_key) VALUES ($1, 'p.jpg')", [photo]);
    // a photo of ann scanned first (the photo path uses the same fake Rekognition with whole-photo ids)
    const photoRek = { send: async (cmd: any) => (cmd.constructor.name === 'IndexFacesCommand' ? (collection.set('rek-photo', { ext: photo, person: 'ann', sharp: 60 }), { FaceRecords: [{ Face: { FaceId: 'rek-photo', BoundingBox: { Left: 0.1, Top: 0.1, Width: 0.3, Height: 0.3 } } }] }) : rekognition.send(cmd)) } as any;
    const sharpS3 = { send: async (cmd: any) => (cmd.constructor.name === 'GetObjectCommand' ? { Body: { transformToByteArray: async () => new Uint8Array(frameJpeg) } } : {}) } as any;
    await scanPhoto({ db, s3: sharpS3, rekognition: photoRek, bucket: 'library', collection: 'faces-test' }, { id: photo, storage_key: 'p.jpg' });
    const photoGroup = (await q('SELECT face_id FROM face_detections WHERE asset_id = $1', [photo])).rows[0].face_id;
    const v = await video();
    await scanVideo(deps(), v);
    const rows = await dets(v.id);
    expect(rows).toHaveLength(3); // ann (from the photo's group), twin, twin
    expect(rows.filter((r) => r.face_id === photoGroup)).toHaveLength(1);
    expect(new Set(rows.map((r) => r.face_id)).size).toBe(3);
  });

  it('settles the spend to the real calls (frames plus searches) and counts it in the month', async () => {
    script = (i) => (i < 2 ? ['ann'] : []);
    const v = await video();
    const r = await scanVideo(deps(), v, { tag: 'test-round3' });
    expect(r.calls).toBe(11 + 2);
    expect(Math.round((await monthSpend(db)) / COST_PER_CALL_USD)).toBe(13);
    expect(Math.round((await monthSpend(db, undefined, 'test-round3')) / COST_PER_CALL_USD)).toBe(13);
  });

  it('never makes more than 100 frames even if ffmpeg writes more', async () => {
    frameCount = 140;
    probeText = probe(59, true).replace('00:00:59.00', '01:00:00.00');
    const v = await video();
    await scanVideo(deps(), v);
    expect(rekCalls.filter((c) => c === 'IndexFacesCommand')).toHaveLength(MAX_FRAMES_PER_VIDEO);
    expect(ffmpegCalls[1].join(' ')).toContain('fps=1/36');
  });

  it('uses the playback copy when there is one, the original when not', async () => {
    const [a, b] = [await video(), await video()];
    await q("INSERT INTO asset_playback (asset_id, playback_key, action) VALUES ($1, 'playback/x.mp4', 'remux')", [a.id]);
    await scanVideo(deps(), a);
    await scanVideo(deps(), b);
    expect(s3Reads).toEqual(['playback/x.mp4', 'orig.mov']);
  });

  it('skips a video with no picture, or too big, without spending a cent', async () => {
    const [a, b] = [await video(), await video()];
    probeText = probe(10, false);
    expect(await scanVideo(deps(), a)).toMatchObject({ status: 'skipped', reason: 'no_video' });
    probeText = probe(10);
    videoBytes = 1_600_000_000;
    expect(await scanVideo(deps(), b)).toMatchObject({ status: 'skipped', reason: 'too_big' });
    expect(rekCalls).toEqual([]);
    expect((await q('SELECT COUNT(*) AS n FROM face_spend')).rows[0].n).toBe(0);
    expect(await findScanCandidates(db, 10, 'video')).toEqual([]); // skipped for good, the sweep leaves it
    expect(tmpLeft()).toBe(0);
  });

  it('is left alone over the cap or when scanning is off', async () => {
    const v = await video();
    process.env.FACE_MONTHLY_CAP_USD = '0.5';
    expect(await scanVideo(deps(), v)).toMatchObject({ status: 'budget_paused' });
    expect(rekCalls).toEqual([]);
    process.env.FACE_MONTHLY_CAP_USD = '20';
    await q("INSERT INTO face_flags (key, value) VALUES ('scan_enabled', 'false')");
    expect(await scanVideo(deps(), v)).toMatchObject({ reason: 'disabled' });
    await q("UPDATE face_flags SET value = 'true'");
    expect(await scanVideo(deps(), v)).toMatchObject({ status: 'scanned' });
  });
});

describe('videos are off until the owner turns them on', () => {
  it('a video is left alone (no row, no call, no spend) while the flag is off, and the sweep queues none; the env switch also turns it on', async () => {
    await q("UPDATE face_flags SET value = 'false' WHERE key = 'video_enabled'");
    const v = await video();
    await q("INSERT INTO asset_playback (asset_id, playback_key, action) VALUES ($1, 'p.mp4', 'remux')", [v.id]);
    expect(await scanVideo(deps(), v)).toMatchObject({ status: 'skipped', reason: 'video_off' });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(v.id)).toBeUndefined();
    const sent: string[][] = [];
    expect((await runSweep(deps(), async () => {}, 200, async (x) => void sent.push(x))).queued).toBe(0);
    expect(sent).toEqual([]);
    process.env.FACE_VIDEO_ENABLED = 'true';
    script = () => ['ann'];
    expect(await scanVideo(deps(), v)).toMatchObject({ status: 'scanned' });
  });
});

describe('crashes leave no orphan face data', () => {
  it('a failure in frame 4 takes out every vector, row and crop it made, keeps the row with the attempt, and a retry works', async () => {
    script = () => ['ann'];
    throwAtFrame = 3;
    const v = await video();
    await expect(scanVideo(deps(), v)).rejects.toThrow();
    expect(collection.size).toBe(0); // no orphan in Rekognition
    expect((await q('SELECT COUNT(*) AS n FROM face_detections')).rows[0].n).toBe(0);
    expect((await q('SELECT COUNT(*) AS n FROM faces')).rows[0].n).toBe(0);
    expect(await scanRow(v.id)).toMatchObject({ status: 'failed', attempts: 1, last_error: 'ThrottlingException' });
    expect(JSON.stringify(await scanRow(v.id))).not.toContain('secret');
    expect(tmpLeft()).toBe(0);
    expect(Math.round((await monthSpend(db)) / COST_PER_CALL_USD)).toBe(4 + 3); // 3 frames with a search each, plus the 4th that failed
    throwAtFrame = -1;
    indexed = 0;
    expect(await scanVideo(deps(), v)).toMatchObject({ status: 'scanned' });
    expect(await scanRow(v.id)).toMatchObject({ status: 'scanned', attempts: 2 });
  });

  it('a scan that died (lease and vectors left, no catch ran) is taken over and cleaned from the ledger', async () => {
    script = () => ['ann'];
    const v = await video();
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [v.id]);
    await q("INSERT INTO face_scans (asset_id, face_count, status, attempts, claimed_at) VALUES ($1, 0, 'scanning', 1, NOW() - INTERVAL '30 minutes')", [v.id]);
    for (const id of ['dead-1', 'dead-2', 'dead-3']) {
      collection.set(id, { ext: `${v.id}:3000`, person: 'x', sharp: 1 });
      await q('INSERT INTO face_vectors (rek_face_id, asset_id) VALUES ($1, $2)', [id, v.id]);
    }
    expect((await findScanCandidates(db, 10, 'video')).map((x) => x.id)).toEqual([v.id]);
    await scanVideo(deps(), v);
    expect([...collection.keys()].some((k) => k.startsWith('dead-'))).toBe(false);
    expect(await scanRow(v.id)).toMatchObject({ status: 'scanned', attempts: 2 });
  });

  it('two scans of one video at once: one scans', async () => {
    script = () => ['ann'];
    const v = await video();
    const [a, b] = await Promise.all([scanVideo(deps(), v), scanVideo(deps(), v)]);
    expect([a.status, b.status].sort()).toEqual(['scanned', 'skipped']);
    expect(rekCalls.filter((c) => c === 'IndexFacesCommand')).toHaveLength(11);
  });

  it('stops at the deadline, cleans up, and leaves the video queued', async () => {
    script = () => ['ann'];
    const v = await video();
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [v.id]);
    let t = 0;
    const r = await scanVideo(deps(), v, { deadlineMs: 10, now: () => (t += 4) });
    expect(r).toMatchObject({ status: 'queued', reason: 'deadline' });
    expect(collection.size).toBe(0);
    expect((await q('SELECT COUNT(*) AS n FROM face_detections')).rows[0].n).toBe(0);
    expect((await findScanCandidates(db, 10, 'video')).map((x) => x.id)).toEqual([v.id]);
    expect(tmpLeft()).toBe(0);
  });

  it('Delete forever on a video removes every vector (also the extras), rows and the ledger', async () => {
    script = () => ['ann'];
    const v = await video();
    await scanVideo(deps(), v);
    expect(collection.size).toBe(3);
    const { removeAssetFaces } = await import('../src/faces');
    await removeAssetFaces(deps() as any, v.id);
    expect(collection.size).toBe(0);
    expect((await q('SELECT COUNT(*) AS n FROM face_detections')).rows[0].n).toBe(0);
    expect((await q('SELECT COUNT(*) AS n FROM faces')).rows[0].n).toBe(0);
  });
});

describe('a long video keeps its lease (review M-A)', () => {
  const lease = (id: string, minutes: number) => q("INSERT INTO face_scans (asset_id, face_count, status, attempts, claimed_at) VALUES ($1, 0, 'scanning', 1, NOW() - ($2::int * INTERVAL '1 minute'))", [id, minutes]);

  it('a video scan 12 minutes in is still alive: a second claimer, the sweep and an erase all leave it alone', async () => {
    script = () => ['ann'];
    const v = await video();
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [v.id]);
    await lease(v.id, 12);
    expect(await scanVideo(deps(), v)).toMatchObject({ status: 'skipped', reason: 'in_progress' });
    expect(rekCalls).toEqual([]);
    expect(await findScanCandidates(db, 10, 'video')).toEqual([]);
    const g = randomUUID();
    await q('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [g, `faces/${g}.jpg`]);
    await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, 'r', '{}')", [g, v.id]);
    expect(await scanRunningOn(db, [g])).toBe(true); // an erase would wait
  });

  it('after 20 minutes the video lease is dead and the scan is taken over; a PHOTO lease dies after 10', async () => {
    script = () => ['ann'];
    const v = await video();
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [v.id]);
    await lease(v.id, 25);
    expect((await findScanCandidates(db, 10, 'video')).map((x) => x.id)).toEqual([v.id]);
    expect(await scanVideo(deps(), v)).toMatchObject({ status: 'scanned' });
    const p = randomUUID();
    await q("INSERT INTO media_assets (id, storage_key) VALUES ($1, 'p.jpg')", [p]);
    await lease(p, 12);
    expect((await findScanCandidates(db, 10, 'photo')).map((x) => x.id)).toEqual([p]);
  });
});

describe('a video that always runs out of time stops (review M-B)', () => {
  it('three deadline runs, then too_long: failed, no more calls, not queued by the sweep', async () => {
    script = () => ['ann'];
    const v = await video();
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [v.id]);
    const slow = () => { let t = 0; return { deadlineMs: 10, now: () => (t += 4) }; };
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      expect(await scanVideo(deps(), v, slow())).toMatchObject({ status: 'queued', reason: 'deadline' });
      expect(await scanRow(v.id)).toMatchObject({ status: 'queued', reason: 'deadline', attempts: i });
    }
    expect((await findScanCandidates(db, 10, 'video')).map((x) => x.id)).toEqual([]); // used up: the sweep leaves it
    rekCalls = [];
    expect(await scanVideo(deps(), v, slow())).toMatchObject({ status: 'skipped', reason: 'too_long' });
    expect(rekCalls).toEqual([]);
    expect(await scanRow(v.id)).toMatchObject({ status: 'failed', reason: 'too_long' });
    expect(collection.size).toBe(0);
  });

  it('a queued item that is not a deadline (or has tries left) is still swept', async () => {
    const v = await video();
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '3 hours' WHERE id = $1", [v.id]);
    await q("INSERT INTO face_scans (asset_id, face_count, status, reason, attempts) VALUES ($1, 0, 'queued', 'deadline', 1)", [v.id]);
    expect((await findScanCandidates(db, 10, 'video')).map((x) => x.id)).toEqual([v.id]);
  });
});

describe('sweep and queue', () => {
  it('finds a video only when it has a playback copy or is an hour old, never a photo, and scans no hidden copy', async () => {
    const [fresh, withCopy, old] = [await video(), await video(), await video()];
    await q("INSERT INTO asset_playback (asset_id, playback_key, action) VALUES ($1, 'p.mp4', 'remux')", [withCopy.id]);
    await q("UPDATE media_assets SET created_at = NOW() - INTERVAL '2 hours' WHERE id = $1", [old.id]);
    await q("INSERT INTO media_assets (id, storage_key) VALUES ($1, 'p.jpg')", [randomUUID()]);
    expect((await findScanCandidates(db, 10, 'video')).map((x) => x.id).sort()).toEqual([withCopy.id, old.id].sort());
    expect((await findScanCandidates(db, 10, 'photo')).length).toBe(1);
    void fresh;
  });

  it('the sweep queues videos on their own queue', async () => {
    const v = await video();
    await q("INSERT INTO asset_playback (asset_id, playback_key, action) VALUES ($1, 'p.mp4', 'remux')", [v.id]);
    const photos: string[][] = [];
    const videos: string[][] = [];
    const r = await runSweep(deps(), async (x) => void photos.push(x), 200, async (x) => void videos.push(x));
    expect(photos).toEqual([]);
    expect(videos).toEqual([[v.id]]);
    expect(r.queued).toBe(1);
  });

  it('reads both message shapes, drops a bad one, and hands a failure back to SQS', async () => {
    const v = await video();
    expect(assetIdOf(JSON.stringify({ asset_id: v.id }))).toBe(v.id);
    expect(assetIdOf(JSON.stringify({ 'detail-type': 'catalog.asset.created', detail: { asset_id: v.id, media_type: 'video' } }))).toBe(v.id);
    expect(assetIdOf('nope')).toBeNull();
    expect(assetIdOf(JSON.stringify({ asset_id: 'x' }))).toBeNull();
    script = () => ['ann'];
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const ok = await handleVideoMessages(deps(), { Records: [{ messageId: 'm1', body: JSON.stringify({ detail: { asset_id: v.id } }) }, { messageId: 'm2', body: 'garbage' }] });
    expect(ok.batchItemFailures).toEqual([]);
    expect(await scanRow(v.id)).toMatchObject({ status: 'scanned' });
    const w = await video();
    throwAtFrame = indexed;
    const bad = await handleVideoMessages(deps(), { Records: [{ messageId: 'm3', body: JSON.stringify({ asset_id: w.id }) }] });
    expect(bad.batchItemFailures).toEqual([{ itemIdentifier: 'm3' }]);
  });
});
