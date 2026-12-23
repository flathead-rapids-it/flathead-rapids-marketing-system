// Face scan of a video: a still frame every 3 seconds (at most 100), each frame scanned like a photo, then one detection
// per person per video. Design: .review/face-recognition-design-v2.md (round 3). Runs on the face-video Lambda (ffmpeg layer, 900 s).
//
// Why frames and not Rekognition Video: its stored-video face APIs return no searchable face id, so faces could not be grouped
// with the ones we already know. Frames reuse the photo path (IndexFaces, SearchFaces, the same groups and rules).
//
// Crash safety (same rules as photos, review B1 and B4):
//  - a lease on the video's face_scans row; a dead lease is taken over and the vector ledger cleans every vector it made;
//  - every IndexFaces vector goes into face_vectors right after the call, before anything else;
//  - the worst case is reserved in the spend ledger first and settled on every exit;
//  - the temp folder with the video and its frames is removed on every exit.
// Keeping three vectors per person is done at the END, in one pass: first the kept row is updated, then the extra vectors are
// deleted from Rekognition, then their ledger rows and detection rows. A crash in that pass leaves a lease; the next claim cleans all.
import { createWriteStream } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { IndexFacesCommand } from '@aws-sdk/client-rekognition';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import {
  FRAME_EVERY_S, FRAME_FFMPEG_MS, KEEP_VECTORS_PER_GROUP, MAX_FACE_VIDEO_BYTES, VIDEO_LEASE_MINUTES, MAX_FACES_PER_FRAME, MAX_FRAMES_PER_VIDEO, VIDEO_DEADLINE_MS, WORST_CASE_VIDEO_CALLS, WORST_CASE_VIDEO_USD,
} from './face-config.js';
import { monthOf, reserve, scanEnabled, settle, videoEnabled } from './face-spend.js';
import { DeadlineError, claimScan, collectionOf, deleteVectors, errName, placeFace, removeAssetFaces, type FaceDeps, type ScanOpts, type ScanResult } from './faces.js';
import { MAX_SOURCE_BYTES, parseProbe, runFfmpeg, type Ffmpeg } from './playback.js';
import type { Bbox } from './face-crop.js';

export type VideoDeps = FaceDeps & { ffmpeg?: Ffmpeg };

/** "Duration: 00:01:23.45" from the stderr of `ffmpeg -i`. Seconds, or null when the file says nothing. */
export function parseDuration(stderr: string): number | null {
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  if (!m) return null;
  const s = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number.isFinite(s) && s > 0 ? s : null;
}

/** Seconds between frames: 3, or longer so that a long video still makes at most 100 frames. */
export const frameInterval = (durationS: number | null): number => Math.max(FRAME_EVERY_S, durationS ? durationS / MAX_FRAMES_PER_VIDEO : 0);

/** One JPEG every `interval` seconds, at most MAX_FRAMES_PER_VIDEO, 1280 px wide at most, upright. */
export const frameArgs = (input: string, pattern: string, interval: number): string[] => [
  '-hide_banner', '-nostdin', '-y', '-i', input, '-an', '-vf', `fps=1/${interval},scale='min(1280,iw)':-2`, '-frames:v', String(MAX_FRAMES_PER_VIDEO), '-q:v', '3', pattern,
];

/** When frame number `i` (0 based) is, in ms. */
export const frameMs = (i: number, interval: number): number => Math.round(i * interval * 1000);

async function sourceOf(data: Buffer) {
  const meta = await sharp(data).metadata();
  if (!meta.width || !meta.height) throw new Error('Cannot read a frame');
  return { data, width: meta.width, height: meta.height };
}

interface Row { id: string; face_id: string; rek_face_id: string; frame_ms: number; sharpness: number | null; bbox: Bbox }
const area = (b: Bbox) => (b.width ?? 0) * (b.height ?? 0);

/**
 * One detection per person (face group) per video: the best frames by sharpness (then face size) are kept, up to KEEP_VECTORS_PER_GROUP
 * vectors; the first of them is the detection row, the others are listed in its rek_extra. Order: update the kept row, delete the other
 * vectors from Rekognition, mark them in the ledger, then delete their rows. Returns how many groups the video has.
 */
export async function consolidateVideo(d: FaceDeps, assetId: string): Promise<number> {
  const { rows } = await d.db.query('SELECT id, face_id, rek_face_id, frame_ms, sharpness, bbox FROM face_detections WHERE asset_id = $1', [assetId]);
  const by = new Map<string, Row[]>();
  for (const r of rows as Row[]) by.set(r.face_id, [...(by.get(r.face_id) ?? []), r]);
  for (const [, list] of by) {
    const ranked = [...list].sort((a, b) => (b.sharpness ?? 0) - (a.sharpness ?? 0) || area(b.bbox) - area(a.bbox) || a.frame_ms - b.frame_ms);
    const [primary, ...rest] = ranked;
    const kept = rest.slice(0, KEEP_VECTORS_PER_GROUP - 1);
    const drop = rest.slice(KEEP_VECTORS_PER_GROUP - 1);
    const times = list.map((r) => r.frame_ms);
    await d.db.query(
      'UPDATE face_detections SET first_ms = $2, last_ms = $3, frames_seen = $4, rek_extra = $5::jsonb WHERE id = $1',
      [primary.id, Math.min(...times), Math.max(...times), list.length, JSON.stringify(kept.map((r) => r.rek_face_id))]
    );
    // Extra rows that are kept as vectors only (not as rows) go too: the row is one per person.
    const rowsToDelete = [...kept, ...drop];
    const vectorsToDelete = drop.map((r) => r.rek_face_id);
    await deleteVectors(d, vectorsToDelete); // reads the answer: an unsuccessful deletion stops the scan (and the next claim cleans)
    if (vectorsToDelete.length) await d.db.query(`UPDATE face_vectors SET state = 'deleted', deleted_at = NOW() WHERE rek_face_id IN (${vectorsToDelete.map((_, i) => `$${i + 1}`).join(', ')})`, vectorsToDelete);
    if (rowsToDelete.length) await d.db.query(`DELETE FROM face_detections WHERE id IN (${rowsToDelete.map((_, i) => `$${i + 1}`).join(', ')})`, rowsToDelete.map((r) => r.id));
  }
  return by.size;
}

/**
 * Scans one video. Safe to run twice, at once, or after a crash (see the header). Never reads the whole library: one video, its frames in /tmp.
 * Skipped without spending: not active, hidden duplicate, scanning off, too big, no video stream.
 */
export async function scanVideo(d: VideoDeps, asset: { id: string; storage_key: string }, opts: ScanOpts = {}): Promise<ScanResult> {
  const none = (status: ScanResult['status'], reason: string): ScanResult => ({ status, faces: 0, created: 0, calls: 0, reason });
  collectionOf(d);
  if (!(await scanEnabled(d.db))) return none('skipped', 'disabled');
  // Off until the owner turns videos on (the owner's decision comes first). No row is written, so the sweep finds the video later.
  if (!(await videoEnabled(d.db))) return none('skipped', 'video_off');
  const claim = await claimScan(d, asset.id, VIDEO_LEASE_MINUTES);
  if (!claim.ok) return none('skipped', claim.reason);
  await d.db.query("UPDATE face_scans SET media_type = 'video' WHERE asset_id = $1", [asset.id]);

  const ff = d.ffmpeg ?? runFfmpeg;
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.deadlineMs ?? VIDEO_DEADLINE_MS);
  const month = monthOf();
  const reserved = { usd: WORST_CASE_VIDEO_USD, calls: WORST_CASE_VIDEO_CALLS };
  let calls = 0;
  let spendOpen = false;
  let dir: string | null = null;
  const skip = async (reason: string): Promise<ScanResult> => {
    await d.db.query("UPDATE face_scans SET status = 'skipped', reason = $2, claimed_at = NULL WHERE asset_id = $1", [asset.id, reason]);
    return none('skipped', reason);
  };
  try {
    await removeAssetFaces(d, asset.id, { keepNamed: true }); // what a dead earlier run left
    dir = await mkdtemp(join(tmpdir(), 'face-video-'));
    // The browser copy (H.264, small) when there is one, else the original.
    const { rows: pb } = await d.db.query('SELECT playback_key FROM asset_playback WHERE asset_id = $1', [asset.id]);
    const got = await d.s3.send(new GetObjectCommand({ Bucket: d.bucket, Key: pb[0]?.playback_key ?? asset.storage_key }));
    if ((got.ContentLength ?? 0) > Math.min(MAX_SOURCE_BYTES, MAX_FACE_VIDEO_BYTES)) return await skip('too_big');
    const file = join(dir, 'source');
    await pipeline(got.Body as NodeJS.ReadableStream, createWriteStream(file));
    const probeText = await ff(['-hide_banner', '-nostdin', '-i', file], true);
    if (!parseProbe(probeText).video) return await skip('no_video');
    const interval = frameInterval(parseDuration(probeText));

    if (!(await reserve(d.db, asset.id, reserved.usd, reserved.calls, { month, tag: opts.tag }))) {
      await d.db.query("UPDATE face_scans SET status = 'budget_paused', reason = 'monthly_cap', claimed_at = NULL, attempts = GREATEST(COALESCE(attempts, 1) - 1, 0) WHERE asset_id = $1", [asset.id]);
      return none('budget_paused', 'monthly_cap');
    }
    spendOpen = true;

    await ff(frameArgs(file, join(dir, 'frame_%04d.jpg'), interval), false, FRAME_FFMPEG_MS);
    const frames = (await readdir(dir)).filter((f) => /^frame_\d+\.jpg$/.test(f)).sort().slice(0, MAX_FRAMES_PER_VIDEO);
    let created = 0;
    let faces = 0;
    for (let i = 0; i < frames.length; i++) {
      if (now() > deadline) throw new DeadlineError();
      const data = await readFile(join(dir, frames[i]));
      const ms = frameMs(i, interval);
      const extId = `${asset.id}:${ms}`;
      calls++; // before the call: a call that fails may still be billed
      const out = await d.rekognition.send(
        new IndexFacesCommand({ CollectionId: collectionOf(d), Image: { Bytes: data }, ExternalImageId: extId, MaxFaces: MAX_FACES_PER_FRAME, QualityFilter: 'AUTO', DetectionAttributes: [] })
      );
      const records = (out.FaceRecords ?? []).filter((r) => r.Face?.FaceId && r.Face.BoundingBox);
      if (!records.length) continue;
      // The ledger first, before any search or row.
      await d.db.query(
        `INSERT INTO face_vectors (rek_face_id, asset_id, attempt) VALUES ${records.map((_, k) => `($${k * 3 + 1}, $${k * 3 + 2}, $${k * 3 + 3})`).join(', ')} ON CONFLICT (rek_face_id) DO NOTHING`,
        records.flatMap((r) => [r.Face!.FaceId!, asset.id, 1])
      );
      const src = await sourceOf(data);
      for (const r of records) {
        const b = r.Face!.BoundingBox!;
        const bbox: Bbox = { left: b.Left ?? 0, top: b.Top ?? 0, width: b.Width ?? 0, height: b.Height ?? 0 };
        const placed = await placeFace(d, { assetId: asset.id, rekId: r.Face!.FaceId!, bbox, src, sameFrameId: extId, video: { frame_ms: ms, sharpness: r.FaceDetail?.Quality?.Sharpness ?? null } }, () => void calls++);
        faces++;
        if (placed.created) created++;
      }
    }
    const groups = await consolidateVideo(d, asset.id);
    await d.db.query(
      "UPDATE face_scans SET face_count = $2, frames = $3, status = 'scanned', calls = COALESCE(calls, 0) + $4, scanned_at = NOW(), claimed_at = NULL, last_error = NULL, reason = NULL WHERE asset_id = $1",
      [asset.id, groups, frames.length, calls]
    );
    spendOpen = false;
    await settle(d.db, asset.id, reserved, calls, { month, tag: opts.tag });
    return { status: 'scanned', faces: groups, created, calls };
  } catch (err) {
    const late = err instanceof DeadlineError;
    try {
      await removeAssetFaces(d, asset.id, { keepNamed: true });
    } catch (undoErr) {
      console.error('studio faces: video cleanup failed, the next claim cleans from the vector ledger', { assetId: asset.id, err: errName(undoErr) });
    }
    try {
      await d.db.query(
        'UPDATE face_scans SET status = $2, reason = $3, last_error = $4, calls = COALESCE(calls, 0) + $5, claimed_at = NULL, face_count = 0 WHERE asset_id = $1',
        [asset.id, late ? 'queued' : 'failed', late ? 'deadline' : 'error', late ? null : errName(err), calls]
      );
    } catch (markErr) {
      console.error('studio faces: could not mark the video scan, the lease will expire', { assetId: asset.id, err: errName(markErr) });
    }
    if (spendOpen) {
      try {
        await settle(d.db, asset.id, reserved, calls, { month, tag: opts.tag });
      } catch (spendErr) {
        console.error('studio faces: could not settle spend, the reservation stays (counts as spent)', { assetId: asset.id, err: errName(spendErr) });
      }
    }
    if (late) return { status: 'queued', faces: 0, created: 0, calls, reason: 'deadline' };
    throw err;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
