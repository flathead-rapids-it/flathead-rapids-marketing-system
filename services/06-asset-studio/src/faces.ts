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
import { detectionCopy, loadSource, putJpeg, type Source } from './render.js';
import { CROP_CACHE_CONTROL, deleteCropEverywhere, faceThumbKey, renderFaceThumb, type Bbox } from './face-crop.js';
export { FACE_THUMB_SIZE, faceThumbKey, renderFaceThumb, thumbBox, type Bbox } from './face-crop.js';
import { isOpFailure, lastMergeInto, mergeGroups, resolveLiveGroup, splitGroup, undoOp, type OpFailure, type Who } from './face-ops.js';
import { LEASE_MINUTES, MATCH_THRESHOLD, SUGGEST_THRESHOLD, MAX_ATTEMPTS, MAX_FACES_PER_PHOTO, WORST_CASE_PHOTO_CALLS, WORST_CASE_PHOTO_USD } from './face-config.js';
import { monthOf, reserve, scanEnabled, settle } from './face-spend.js';
import type { Deps, TxQuery } from './routes/variants.js';

export { MATCH_THRESHOLD };
/** Rekognition's own limit for one DeleteFaces call is 4096; we send far fewer. */
const DELETE_CHUNK = 100;


export type FaceDeps = Pick<Deps, 'db' | 's3' | 'rekognition' | 'bucket'> & { collection?: string };

/** The Rekognition collection. Terraform makes it and sets REKOGNITION_FACE_COLLECTION. */
export function collectionOf(d: { collection?: string }): string {
  const c = d.collection ?? process.env.REKOGNITION_FACE_COLLECTION;
  if (!c) throw new Error('REKOGNITION_FACE_COLLECTION is not set');
  return c;
}

/** The Rekognition vectors behind detection rows: the row's own and, for a video, the other kept ones (rek_extra). */
export const vectorsOf = (rows: { rek_face_id?: unknown; rek_extra?: unknown }[]): string[] => [...new Set(rows.flatMap((r) => [r.rek_face_id, ...(Array.isArray(r.rek_extra) ? r.rek_extra : [])]).filter((x): x is string => typeof x === 'string' && x !== ''))];

const inList = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');

/**
 * Deletes vectors from the collection, 100 at a time, and READS the answer: DeleteFaces can succeed as a call and still list vectors it
 * could not delete (review B1). A vector that is already gone (NOT_FOUND) is fine; anything else throws, so the caller stops before it
 * forgets the vector (rows, ledger) and the op can be run again.
 */
export async function deleteVectors(d: Pick<FaceDeps, 'rekognition' | 'collection'>, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
    const out = await d.rekognition.send(new DeleteFacesCommand({ CollectionId: collectionOf(d), FaceIds: ids.slice(i, i + DELETE_CHUNK) }));
    const bad = (out?.UnsuccessfulFaceDeletions ?? []).filter((u: { Reasons?: string[] }) => !(u.Reasons ?? []).every((r) => r === 'NOT_FOUND'));
    if (bad.length) throw Object.assign(new Error('DeleteFaces could not delete some vectors'), { name: 'DeleteFacesIncomplete', code: String(bad.length) });
  }
}
const deleteRekFaces = deleteVectors;

/**
 * Removes a group: its picture and row, and the picture and row of every group that was merged into it (kept only so the merge could
 * be undone). Also closes its open person link, removes its suggestions and "not the same" pairs, so nothing points at a missing group
 * (review M3). A named group, or any group a person deletes, leaves one `group_delete` op row (who, when, which group; no names).
 * The crop has a fixed key, so it goes even if its row is missing.
 */
async function dropFace(d: FaceDeps, faceId: string, who?: Who): Promise<void> {
  const { rows: kids } = await d.db.query('SELECT face_id FROM faces WHERE merged_into = $1', [faceId]);
  const { rows: link } = await d.db.query('SELECT 1 FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL LIMIT 1', [faceId]);
  const ids = [...kids.map((k) => k.face_id as string), faceId];
  for (const id of ids) {
    await deleteCropEverywhere(d.s3, d.bucket, faceThumbKey(id));
    await d.db.query("UPDATE face_group_person SET valid_to = NOW(), ended_by = $2, end_reason = 'group_deleted' WHERE face_id = $1 AND valid_to IS NULL", [id, who?.oid ?? 'system']);
    await d.db.query('DELETE FROM face_group_suggestion WHERE face_id = $1', [id]);
    await d.db.query('DELETE FROM face_not_same WHERE face_a = $1 OR face_b = $1', [id]);
    await d.db.query('DELETE FROM faces WHERE face_id = $1', [id]);
  }
  if (who || link[0]) {
    const { rows: op } = await d.db.query(
      "INSERT INTO face_ops (kind, status, actor_oid, actor_name, done_at) VALUES ('group_delete', 'applied', $1, $2, NOW()) RETURNING id",
      [who?.oid ?? 'system', who?.name ?? null]
    );
    await d.db.query("INSERT INTO face_op_groups (op_id, face_id, role) VALUES ($1, $2, 'deleted')", [op[0].id, faceId]);
  }
}

/**
 * Takes a photo's faces out: Rekognition, rows, and the crop of any face that is left in no photo.
 * Safe to repeat (Rekognition files and rows go before the rows that say what is left). Returns how many faces it removed.
 */
export async function removeAssetFaces(d: FaceDeps, assetId: string, opts: { keepNamed?: boolean } = {}): Promise<number> {
  const { rows } = await d.db.query('SELECT face_id, rek_face_id, rek_extra FROM face_detections WHERE asset_id = $1', [assetId]);
  // The vector ledger knows vectors that never got a detection row (a scan that died between IndexFaces and the insert).
  const { rows: ledger } = await d.db.query("SELECT rek_face_id FROM face_vectors WHERE asset_id = $1 AND state = 'indexed'", [assetId]);
  const rek = vectorsOf([...rows, ...ledger]);
  if (rek.length) await deleteRekFaces(d, rek);
  await d.db.query("UPDATE face_vectors SET state = 'deleted', deleted_at = NOW() WHERE asset_id = $1 AND state = 'indexed'", [assetId]);
  await d.db.query('DELETE FROM face_detections WHERE asset_id = $1', [assetId]);
  for (const faceId of new Set(rows.map((r) => r.face_id as string))) {
    const { rows: left } = await d.db.query('SELECT 1 FROM face_detections WHERE face_id = $1 LIMIT 1', [faceId]);
    if (left[0]) continue;
    // A scan that is cleaning up before it runs again must not throw away staff's work: a named group stays, empty (review M8).
    if (opts.keepNamed) {
      const { rows: named } = await d.db.query('SELECT 1 FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL LIMIT 1', [faceId]);
      if (named[0]) continue;
    }
    await dropFace(d, faceId);
  }
  return rows.length;
}

/**
 * Delete one face ID everywhere: every Rekognition face behind it, the crop, the rows. Safe to repeat.
 * The photos stay marked "scanned", so the face does not come back on the next scan. Returns false when there is no such face.
 */
export async function deleteFace(d: FaceDeps, faceId: string, who?: Who): Promise<boolean> {
  const { rows: face } = await d.db.query('SELECT face_id FROM faces WHERE face_id = $1', [faceId]);
  const { rows } = await d.db.query('SELECT rek_face_id, rek_extra FROM face_detections WHERE face_id = $1', [faceId]);
  if (!face[0] && !rows[0]) return false;
  const rek = vectorsOf(rows);
  if (rek.length) await deleteRekFaces(d, rek);
  // DSQL changes at most 3,000 rows per transaction: delete in slices.
  for (;;) {
    const { rows: part } = await d.db.query('SELECT id FROM face_detections WHERE face_id = $1 LIMIT 2500', [faceId]);
    if (!part.length) break;
    await d.db.query(`DELETE FROM face_detections WHERE id IN (${inList(part.length)})`, part.map((r) => r.id));
  }
  await dropFace(d, faceId, who);
  return true;
}

export interface ScanResult {
  status: 'scanned' | 'skipped' | 'budget_paused' | 'queued';
  faces: number;
  created: number;
  /** Rekognition calls made (IndexFaces + SearchFaces), for the cost estimate. */
  calls: number;
  /** Why nothing was scanned (skipped, queued, budget_paused). */
  reason?: string;
}

export interface ScanOpts {
  /** Stop starting new Rekognition work after this many ms from the start (the 29 s API Lambda). The photo goes back to the queue. */
  deadlineMs?: number;
  /** Marks the spend rows (for test spend). */
  tag?: string;
  now?: () => number;
}

export class DeadlineError extends Error {}
/** An error's name and code only. A Rekognition or SDK message can carry request data, so it is never logged or stored. */
export const errName = (e: unknown): string => {
  const x = e as { name?: string; code?: string } | null;
  return `${x?.name ?? 'Error'}${x?.code ? `:${x.code}` : ''}`.slice(0, 80);
};

const tx = <T>(d: FaceDeps, fn: (q: TxQuery) => Promise<T>) => {
  if (!d.db.transaction) throw new Error('This database handle has no transaction support');
  return d.db.transaction(fn);
};

export type Claim = { ok: true } | { ok: false; reason: string };

/**
 * Takes the lease on one photo, in one transaction. Every claimer writes the same face_scans row, so two at once
 * cannot both win. A live lease, a finished scan and a photo that failed too often are left alone. A dead lease
 * (older than LEASE_MINUTES) and a failed, queued or budget-paused photo are taken over.
 */
export async function claimScan(d: FaceDeps, assetId: string, leaseMinutes: number = LEASE_MINUTES): Promise<Claim> {
  return tx(d, async (q) => {
    const { rows: a } = await q.query('SELECT status FROM media_assets WHERE id = $1', [assetId]);
    if (!a[0] || a[0].status !== 'active') return { ok: false, reason: 'not_active' };
    // A hidden duplicate is the same picture as a kept one: scanning it would index the same faces twice.
    const { rows: dup } = await q.query("SELECT 1 FROM asset_dup_links WHERE asset_id = $1 AND state = 'hidden' LIMIT 1", [assetId]);
    const { rows } = await q.query(
      `SELECT status, reason, COALESCE(attempts, 0) AS attempts, (claimed_at IS NULL OR claimed_at < NOW() - ($2::int * INTERVAL '1 minute')) AS stale
         FROM face_scans WHERE asset_id = $1`,
      [assetId, leaseMinutes]
    );
    const s = rows[0];
    if (dup[0]) {
      if (!s) await q.query("INSERT INTO face_scans (asset_id, face_count, status, reason, attempts) VALUES ($1, 0, 'skipped', 'hidden_duplicate', 0)", [assetId]);
      return { ok: false, reason: 'hidden_duplicate' };
    }
    if (!s) {
      await q.query("INSERT INTO face_scans (asset_id, face_count, status, attempts, claimed_at) VALUES ($1, 0, 'scanning', 1, NOW())", [assetId]);
      return { ok: true };
    }
    const attempts = Number(s.attempts);
    const status: string | null = s.status;
    let next: number | null = null; // attempts after this claim, or null to refuse
    if (status === null || status === 'scanned') return { ok: false, reason: 'already_scanned' };
    if (status === 'skipped') {
      if (s.reason !== 'hidden_duplicate') return { ok: false, reason: 'skipped' };
      next = 1; // it was hidden and is not any more
    } else if (status === 'scanning') {
      if (!s.stale) return { ok: false, reason: 'in_progress' };
      if (attempts >= MAX_ATTEMPTS) {
        await q.query("UPDATE face_scans SET status = 'failed', reason = 'lease_expired', claimed_at = NULL WHERE asset_id = $1", [assetId]);
        return { ok: false, reason: 'too_many_attempts' };
      }
      next = attempts + 1;
    } else if (status === 'failed') {
      if (attempts >= MAX_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' };
      next = attempts + 1;
    } else if (status === 'queued' && s.reason === 'deadline') {
      // A run that hit its deadline used a try: after MAX_ATTEMPTS the item is marked too long, not retried every night (review M-B).
      if (attempts >= MAX_ATTEMPTS) {
        await q.query("UPDATE face_scans SET status = 'failed', reason = 'too_long', claimed_at = NULL WHERE asset_id = $1", [assetId]);
        return { ok: false, reason: 'too_long' };
      }
      next = attempts + 1;
    } else {
      next = Math.max(attempts, 1); // queued (not by a deadline) or budget_paused: no try was used up
    }
    await q.query("UPDATE face_scans SET status = 'scanning', attempts = $2, claimed_at = NOW(), reason = NULL WHERE asset_id = $1", [assetId, next]);
    return { ok: true };
  });
}

/**
 * Finds the faces in one photo and gives each a face ID. Safe to run twice, at once, or after a crash:
 *  - a lease (face_scans.status 'scanning') keeps two runs apart; a dead lease is taken over and cleaned from the vector ledger;
 *  - every IndexFaces vector is written to face_vectors right after the call, before any search;
 *  - the worst case is reserved in the spend ledger first and settled on every exit; over the monthly cap nothing is called;
 *  - a failure keeps its face_scans row (status failed, attempts counted) and takes out what this run added.
 */
export async function scanPhoto(d: FaceDeps, asset: { id: string; storage_key: string }, opts: ScanOpts = {}): Promise<ScanResult> {
  const none = (status: ScanResult['status'], reason: string): ScanResult => ({ status, faces: 0, created: 0, calls: 0, reason });
  const collection = collectionOf(d);
  if (!(await scanEnabled(d.db))) return none('skipped', 'disabled');
  const claim = await claimScan(d, asset.id);
  if (!claim.ok) return none('skipped', claim.reason);

  const now = opts.now ?? Date.now;
  const deadline = opts.deadlineMs ? now() + opts.deadlineMs : Infinity;
  const month = monthOf();
  const reserved = { usd: WORST_CASE_PHOTO_USD, calls: WORST_CASE_PHOTO_CALLS };
  let calls = 0;
  let spendOpen = false;
  try {
    // Whatever an earlier, dead run left (vectors, detection rows) goes first. Cheap when there is nothing.
    await removeAssetFaces(d, asset.id, { keepNamed: true });
    if (!(await reserve(d.db, asset.id, reserved.usd, reserved.calls, { month, tag: opts.tag }))) {
      await d.db.query("UPDATE face_scans SET status = 'budget_paused', reason = 'monthly_cap', claimed_at = NULL, attempts = GREATEST(COALESCE(attempts, 1) - 1, 0) WHERE asset_id = $1", [asset.id]);
      return none('budget_paused', 'monthly_cap');
    }
    spendOpen = true;

    const src = await loadSource(d.s3, d.bucket, asset.storage_key);
    calls++; // counted before the call: a call that fails may still be billed
    const out = await d.rekognition.send(
      new IndexFacesCommand({
        CollectionId: collection,
        Image: { Bytes: await detectionCopy(src) },
        ExternalImageId: asset.id,
        MaxFaces: MAX_FACES_PER_PHOTO,
        QualityFilter: 'AUTO', // drops faces too small or blurry to match
        DetectionAttributes: [],
      })
    );
    const records = (out.FaceRecords ?? []).filter((r) => r.Face?.FaceId && r.Face.BoundingBox);
    // The ledger first: from here on a crash can always find and delete these vectors.
    if (records.length) {
      const vals = records.map((_, i) => `($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`).join(', ');
      await d.db.query(
        `INSERT INTO face_vectors (rek_face_id, asset_id, attempt) VALUES ${vals} ON CONFLICT (rek_face_id) DO NOTHING`,
        records.flatMap((r) => [r.Face!.FaceId!, asset.id, 1])
      );
    }

    let created = 0;
    for (const r of records) {
      if (now() > deadline) throw new DeadlineError();
      const rekId = r.Face!.FaceId!;
      const b = r.Face!.BoundingBox!;
      const bbox: Bbox = { left: b.Left ?? 0, top: b.Top ?? 0, width: b.Width ?? 0, height: b.Height ?? 0 };

      if ((await placeFace(d, { assetId: asset.id, rekId, bbox, src, sameFrameId: asset.id }, () => void calls++)).created) created++;
    }
    await d.db.query("UPDATE face_scans SET face_count = $2, status = 'scanned', calls = COALESCE(calls, 0) + $3, scanned_at = NOW(), claimed_at = NULL, last_error = NULL, reason = NULL WHERE asset_id = $1", [asset.id, records.length, calls]);
    spendOpen = false;
    await settle(d.db, asset.id, reserved, calls, { month, tag: opts.tag });
    return { status: 'scanned', faces: records.length, created, calls };
  } catch (err) {
    const late = err instanceof DeadlineError;
    // Take out what this run added: Rekognition vectors from the ledger, rows, crops. Then keep the row and say what happened.
    try {
      await removeAssetFaces(d, asset.id, { keepNamed: true });
    } catch (undoErr) {
      console.error('studio faces: cleanup failed, the next claim cleans from the vector ledger', { assetId: asset.id, err: errName(undoErr) });
    }
    try {
      await d.db.query(
        "UPDATE face_scans SET status = $2, reason = $3, last_error = $4, calls = COALESCE(calls, 0) + $5, claimed_at = NULL, face_count = 0 WHERE asset_id = $1",
        [asset.id, late ? 'queued' : 'failed', late ? 'deadline' : 'error', late ? null : errName(err), calls]
      );
    } catch (markErr) {
      console.error('studio faces: could not mark the scan, the lease will expire', { assetId: asset.id, err: errName(markErr) });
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
  }
}

export interface PlaceInput {
  assetId: string;
  /** The Rekognition vector of this face. */
  rekId: string;
  bbox: Bbox;
  /** The image the face is in (the photo, or one video frame): the new group's crop is cut from it. */
  src: Source;
  /** ExternalImageId of this image in the collection. Matches that carry it are the same image, so two faces there are two people. */
  sameFrameId: string;
  /** Video only: when in the video (ms) and how sharp the face is. */
  video?: { frame_ms: number; sharpness: number | null };
}

/**
 * Finds or makes the face group for one indexed face, and writes its detection row (the same rules for a photo and a video frame):
 * 95 and up joins the closest known group (a merge is followed to the live group); weaker matches may become one suggestion on a
 * NEW group; a face that joins a group with a person attached is pending until a person confirms it.
 * `onCall` runs BEFORE the Rekognition call, so a call that fails is still counted.
 */
export async function placeFace(d: FaceDeps, p: PlaceInput, onCall: () => void): Promise<{ created: boolean }> {
  onCall();
  const found = await d.rekognition.send(new SearchFacesCommand({ CollectionId: collectionOf(d), FaceId: p.rekId, MaxFaces: 25, FaceMatchThreshold: SUGGEST_THRESHOLD }));
  const others = (found.FaceMatches ?? []).filter((m) => m.Face?.FaceId && m.Face.FaceId !== p.rekId && m.Face.ExternalImageId !== p.sameFrameId);
  let faceId: string | undefined;
  let similarity: number | null = null;
  // Weaker matches (80 to under 95) never join a group. They may become a suggestion, for staff to accept or reject.
  const weak: { group: string; similarity: number }[] = [];
  if (others.length) {
    const { rows } = await d.db.query(`SELECT rek_face_id, face_id FROM face_detections WHERE rek_face_id IN (${inList(others.length)})`, others.map((m) => m.Face!.FaceId));
    // Matches come best first: the closest face that we know decides the ID.
    for (const m of others) {
      const hit = rows.find((x) => x.rek_face_id === m.Face!.FaceId);
      const live = hit && (await resolveLiveGroup(d.db, hit.face_id));
      if (!live) continue;
      const sim = m.Similarity ?? MATCH_THRESHOLD;
      if (sim >= MATCH_THRESHOLD) {
        faceId = live;
        similarity = sim;
        break;
      }
      weak.push({ group: live, similarity: sim });
    }
  }
  let created = false;
  if (!faceId) {
    faceId = randomUUID();
    const key = faceThumbKey(faceId);
    await putJpeg(d.s3, d.bucket, key, await renderFaceThumb(p.src, p.bbox), CROP_CACHE_CONTROL);
    await d.db.query('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [faceId, key]);
    created = true;
    await suggestFor(d, faceId, weak);
  }
  const { rows: named } = await d.db.query('SELECT 1 FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL LIMIT 1', [faceId]);
  await d.db.query(
    `INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox, review_state, match_similarity, assigned_by, assigned_at, media_type, frame_ms, sharpness)
     VALUES ($1, $2, $3, $4, $5, $6, 'scan', NOW(), $7, $8, $9)`,
    [faceId, p.assetId, p.rekId, JSON.stringify(p.bbox), named[0] ? 'pending' : null, similarity, p.video ? 'video' : null, p.video?.frame_ms ?? null, p.video?.sharpness ?? null]
  );
  return { created };
}

/**
 * "Looks like <person>": the best weak match whose group has a person attached becomes one open suggestion for the new
 * group. Computed once, when the group is made (a rejected suggestion stays rejected). Nothing is attached: a person confirms.
 */
async function suggestFor(d: FaceDeps, faceId: string, weak: { group: string; similarity: number }[]): Promise<void> {
  for (const w of weak) {
    const { rows } = await d.db.query('SELECT person_id FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL LIMIT 1', [w.group]);
    if (!rows[0]) continue;
    const personId = rows[0].person_id as string;
    await d.db.query('INSERT INTO face_group_suggestion (face_id, person_id, score) VALUES ($1, $2, $3)', [faceId, personId, w.similarity]);
    return;
  }
}

/** Same as scanPhoto, but never throws: a face scan must not fail the photo's other work. */
export async function tryScanPhoto(d: FaceDeps, asset: { id: string; storage_key: string }, opts?: ScanOpts): Promise<void> {
  try {
    await scanPhoto(d, asset, opts);
  } catch (err) {
    console.error('studio faces: scan failed', { assetId: asset.id, err: errName(err) });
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
