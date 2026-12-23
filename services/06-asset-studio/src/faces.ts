// Face IDs for Library photos. No names, ever: a face is an anonymous UUID of our own.
//
// How it works: Rekognition IndexFaces puts each face of a photo into one collection. For each new face we
// SearchFaces (by its Rekognition face id) to find the same person in OTHER photos. A match reuses that
// person's face_id; no match makes a new face_id and a 128 px crop in our own bucket (faces/<face_id>.jpg).
// The Rekognition face id is only a pointer kept in face_detections; face_id is what the portal shows.
//
// Cost (Rekognition, per call, about $0.001): one IndexFaces per photo + one SearchFaces per face found.
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { DeleteFacesCommand, IndexFacesCommand, SearchFacesCommand } from '@aws-sdk/client-rekognition';
import { randomUUID } from 'node:crypto';
import { detectionCopy, loadSource, putJpeg } from './render.js';
import { faceThumbKey, renderFaceThumb, type Bbox } from './face-crop.js';
export { FACE_THUMB_SIZE, faceThumbKey, renderFaceThumb, thumbBox, type Bbox } from './face-crop.js';
import { isOpFailure, lastMergeInto, mergeGroups, splitGroup, undoOp, type OpFailure, type Who } from './face-ops.js';
import type { Deps } from './routes/variants.js';

/** How alike two faces must be (0-100) to count as one person. High on purpose: a wrong merge puts two children under one ID. */
export const MATCH_THRESHOLD = 95;
/** Rekognition's own limit for one DeleteFaces call is 4096; we send far fewer. */
const DELETE_CHUNK = 100;


export type FaceDeps = Pick<Deps, 'db' | 's3' | 'rekognition' | 'bucket'> & { collection?: string };

/** The Rekognition collection. Terraform makes it and sets REKOGNITION_FACE_COLLECTION. */
export function collectionOf(d: { collection?: string }): string {
  const c = d.collection ?? process.env.REKOGNITION_FACE_COLLECTION;
  if (!c) throw new Error('REKOGNITION_FACE_COLLECTION is not set');
  return c;
}

const inList = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

async function deleteRekFaces(d: FaceDeps, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
    await d.rekognition.send(new DeleteFacesCommand({ CollectionId: collectionOf(d), FaceIds: ids.slice(i, i + DELETE_CHUNK) }));
  }
}

/**
 * Removes a face's picture and row, and the picture and row of every face that was merged into it
 * (they were kept only so the merge could be undone). The crop has a fixed key, so it goes even if its row is missing.
 */
async function dropFace(d: FaceDeps, faceId: string): Promise<void> {
  const { rows } = await d.db.query('SELECT face_id FROM faces WHERE merged_into = $1', [faceId]);
  for (const r of rows) {
    await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: faceThumbKey(r.face_id) }));
    await d.db.query('DELETE FROM faces WHERE face_id = $1', [r.face_id]);
  }
  await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: faceThumbKey(faceId) }));
  await d.db.query('DELETE FROM faces WHERE face_id = $1', [faceId]);
}

/**
 * Takes a photo's faces out: Rekognition, rows, and the crop of any face that is left in no photo.
 * Safe to repeat (Rekognition files and rows go before the rows that say what is left). Returns how many faces it removed.
 */
export async function removeAssetFaces(d: FaceDeps, assetId: string): Promise<number> {
  const { rows } = await d.db.query('SELECT face_id, rek_face_id FROM face_detections WHERE asset_id = $1', [assetId]);
  const rek = rows.map((r) => r.rek_face_id).filter((x): x is string => typeof x === 'string');
  if (rek.length) await deleteRekFaces(d, rek);
  await d.db.query('DELETE FROM face_detections WHERE asset_id = $1', [assetId]);
  for (const faceId of new Set(rows.map((r) => r.face_id as string))) {
    const { rows: left } = await d.db.query('SELECT 1 FROM face_detections WHERE face_id = $1 LIMIT 1', [faceId]);
    if (left[0]) continue;
    await dropFace(d, faceId);
  }
  return rows.length;
}

/**
 * Delete one face ID everywhere: every Rekognition face behind it, the crop, the rows. Safe to repeat.
 * The photos stay marked "scanned", so the face does not come back on the next scan. Returns false when there is no such face.
 */
export async function deleteFace(d: FaceDeps, faceId: string): Promise<boolean> {
  const { rows: face } = await d.db.query('SELECT face_id FROM faces WHERE face_id = $1', [faceId]);
  const { rows } = await d.db.query('SELECT rek_face_id FROM face_detections WHERE face_id = $1', [faceId]);
  if (!face[0] && !rows[0]) return false;
  const rek = rows.map((r) => r.rek_face_id).filter((x): x is string => typeof x === 'string');
  if (rek.length) await deleteRekFaces(d, rek);
  // DSQL changes at most 3,000 rows per transaction: delete in slices.
  for (;;) {
    const { rows: part } = await d.db.query('SELECT id FROM face_detections WHERE face_id = $1 LIMIT 2500', [faceId]);
    if (!part.length) break;
    await d.db.query(`DELETE FROM face_detections WHERE id IN (${inList(part.length)})`, part.map((r) => r.id));
  }
  await dropFace(d, faceId);
  return true;
}

export interface ScanResult {
  status: 'scanned' | 'skipped';
  faces: number;
  created: number;
  /** Rekognition calls made (IndexFaces + SearchFaces), for the cost estimate. */
  calls: number;
}

/**
 * Finds the faces in one photo and gives each a face ID. Once per photo: a second call (or a second run at the same
 * moment) finds the face_scans row and does nothing. On a failure everything this call added is taken out again and
 * the error is thrown, so a retry starts clean.
 */
export async function scanPhoto(d: FaceDeps, asset: { id: string; storage_key: string }): Promise<ScanResult> {
  const collection = collectionOf(d);
  const claim = await d.db.query('INSERT INTO face_scans (asset_id, face_count) VALUES ($1, 0) ON CONFLICT (asset_id) DO NOTHING RETURNING asset_id', [asset.id]);
  if (!claim.rows[0]) return { status: 'skipped', faces: 0, created: 0, calls: 0 };

  let calls = 0;
  const indexed: string[] = [];
  try {
    const src = await loadSource(d.s3, d.bucket, asset.storage_key);
    const out = await d.rekognition.send(
      new IndexFacesCommand({
        CollectionId: collection,
        Image: { Bytes: await detectionCopy(src) },
        ExternalImageId: asset.id,
        MaxFaces: 50,
        QualityFilter: 'AUTO', // drops faces too small or blurry to match
        DetectionAttributes: [],
      })
    );
    calls++;
    const records = (out.FaceRecords ?? []).filter((r) => r.Face?.FaceId && r.Face.BoundingBox);
    indexed.push(...records.map((r) => r.Face!.FaceId!));

    let created = 0;
    for (const r of records) {
      const rekId = r.Face!.FaceId!;
      const b = r.Face!.BoundingBox!;
      const bbox: Bbox = { left: b.Left ?? 0, top: b.Top ?? 0, width: b.Width ?? 0, height: b.Height ?? 0 };

      const found = await d.rekognition.send(new SearchFacesCommand({ CollectionId: collection, FaceId: rekId, MaxFaces: 10, FaceMatchThreshold: MATCH_THRESHOLD }));
      calls++;
      // Two faces in one photo are two people, so matches from this same photo never count.
      const others = (found.FaceMatches ?? []).filter((m) => m.Face?.FaceId && m.Face.FaceId !== rekId && m.Face.ExternalImageId !== asset.id);
      let faceId: string | undefined;
      if (others.length) {
        const { rows } = await d.db.query(`SELECT rek_face_id, face_id FROM face_detections WHERE rek_face_id IN (${inList(others.length)})`, others.map((m) => m.Face!.FaceId));
        // Matches come best first: the closest face that we know decides the ID.
        faceId = others.map((m) => rows.find((x) => x.rek_face_id === m.Face!.FaceId)?.face_id).find((x): x is string => !!x);
      }
      if (!faceId) {
        faceId = randomUUID();
        const key = faceThumbKey(faceId);
        await putJpeg(d.s3, d.bucket, key, await renderFaceThumb(src, bbox));
        await d.db.query('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [faceId, key]);
        created++;
      }
      await d.db.query('INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, $3, $4)', [faceId, asset.id, rekId, JSON.stringify(bbox)]);
    }
    await d.db.query('UPDATE face_scans SET face_count = $2, scanned_at = NOW() WHERE asset_id = $1', [asset.id, records.length]);
    return { status: 'scanned', faces: records.length, created, calls };
  } catch (err) {
    // Undo: Rekognition faces that never got a row, then whatever rows exist, then the claim, so a retry can run.
    try {
      if (indexed.length) await deleteRekFaces(d, indexed);
      await removeAssetFaces(d, asset.id);
      await d.db.query('DELETE FROM face_scans WHERE asset_id = $1', [asset.id]);
    } catch (undoErr) {
      console.error('studio faces: undo failed, run the scan again after deleting this photo\'s face_scans row', { assetId: asset.id, err: String(undoErr) });
    }
    throw err;
  }
}

/** Same as scanPhoto, but never throws: a face scan must not fail the photo's other work. */
export async function tryScanPhoto(d: FaceDeps, asset: { id: string; storage_key: string }): Promise<void> {
  try {
    await scanPhoto(d, asset);
  } catch (err) {
    console.error('studio faces: scan failed', { assetId: asset.id, err: String(err) });
  }
}

export type { Who } from './face-ops.js';
export type Failure = OpFailure;
const failure = (error: Failure['error'], message: string): Failure => ({ error, message });

/**
 * The calls the existing screens and routes make. They run on the operation engine (face-ops.ts): every merge, split
 * and undo is an op row first, in chunks of 2,500 rows, and Undo works on any merge that nothing newer touches.
 */
export async function mergeFaces(d: FaceDeps, keptId: string, fromId: string, who: Who): Promise<{ merge_id: string; moved: number } | Failure> {
  const r = await mergeGroups(d, keptId, fromId, who);
  return isOpFailure(r) ? r : { merge_id: r.op_id, moved: r.moved };
}

/** The merge that Undo would reverse for this face: the newest one into it, not undone, still inside its 30 day window. */
export async function lastMerge(d: FaceDeps, keptId: string) {
  return lastMergeInto(d.db, keptId);
}

/** Undoes the newest merge into `keptId`. Refused (CHANGED_SINCE) when a newer change touched one of its faces. */
export async function undoMerge(d: FaceDeps, keptId: string, who: Who = { oid: 'unknown' }): Promise<{ moved: number } | Failure> {
  const m = await lastMergeInto(d.db, keptId);
  if (!m) return failure('NOTHING_TO_UNDO', 'The last merge can no longer be undone.');
  const r = await undoOp(d, m.id, who);
  return isOpFailure(r) ? r : { moved: r.moved };
}

/**
 * "Not the same person": takes this face's appearance in one photo out into a face ID of its own, with a new picture.
 * The Rekognition face keeps its row, so later matches follow the new ID. To put it back, merge the two faces (or Undo).
 */
export async function splitFace(d: FaceDeps, faceId: string, assetId: string, who: Who = { oid: 'unknown' }): Promise<{ face_id: string } | Failure> {
  const { rows } = await d.db.query('SELECT id FROM face_detections WHERE face_id = $1 AND asset_id = $2', [faceId, assetId]);
  if (!rows[0]) return failure('NOT_FOUND', 'That photo does not have this face.');
  const r = await splitGroup(d, faceId, rows.map((x) => x.id as string), who);
  return isOpFailure(r) ? r : { face_id: r.face_id };
}
