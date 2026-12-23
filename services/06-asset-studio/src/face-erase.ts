// "Delete this person's face data": the one real delete. Everything else in face-ops.ts can be undone; this cannot.
//
// What goes, in this order (Rekognition first, rows after, so a crash can be run again):
//   1. an op row 'person_erase' (status applying), with the groups it will remove;
//   2. every Rekognition vector of every detection of those groups (and the vector ledger rows of those photos);
//   3. the crops (faces/<id>.jpg);
//   4. detection rows (2,500 at a time), "not the same" pairs, suggestions, group rows;
//   5. EVERY face_group_person row of the person (history included);
//   6. the op rows that touched those groups keep their shell (kind, time, actor) and lose person_id, detection ids and before;
//   7. one counts-only row in face_erasures; the op row becomes applied.
// The photos stay in the Library and stay marked scanned, so a later scan does not bring the faces back. A NEW photo of the
// same person makes a new unnamed group (we no longer hold the vector to recognise them).
// "Groups of the person": groups linked to the person (now or before), plus groups merged into those (still inside the undo window).
// Not known here: DSQL restore points taken earlier still hold the rows until they expire.
import { deleteCropEverywhere, faceThumbKey } from './face-crop.js';
import { VIDEO_LEASE_MINUTES } from './face-config.js';
import type { OpDeps, OpFailure, Who } from './face-ops.js';
import { deleteVectors, vectorsOf, type FaceDeps } from './faces.js';

const CHUNK = 2500;
/** One erase handles at most this many groups (the op row lists them in a 1 MiB JSON column). Bigger people are deleted in steps. */
export const MAX_ERASE_GROUPS = 2000;
const ph = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');
const chunks = <T>(a: T[], n = CHUNK): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

export interface ErasePreview {
  groups: number;
  photos: number;
  videos: number;
  /** Stored Rekognition face records that would be deleted. */
  rek_faces: number;
  /** Groups that were also attached to someone else at some time: deleting them deletes that person's faces too. Split first. */
  mixed_groups: number;
}

type Db = OpDeps['db'];

/** The groups that belong to these people, merged-away ones included. Pure reads. */
export async function groupsOf(db: Db, personIds: string[]): Promise<string[]> {
  if (!personIds.length) return [];
  const { rows } = await db.query(`SELECT DISTINCT face_id FROM face_group_person WHERE person_id IN (${ph(personIds.length)})`, personIds);
  const all = new Set<string>(rows.map((r) => r.face_id as string));
  let frontier = [...all];
  for (let hop = 0; hop < 5 && frontier.length; hop++) {
    const next: string[] = [];
    for (const part of chunks(frontier, 500)) {
      const { rows: m } = await db.query(`SELECT face_id FROM faces WHERE merged_into IN (${ph(part.length)})`, part);
      for (const r of m) if (!all.has(r.face_id)) (all.add(r.face_id), next.push(r.face_id));
    }
    frontier = next;
  }
  return [...all];
}

export async function previewErase(db: Db, personIds: string[]): Promise<ErasePreview> {
  const groups = await groupsOf(db, personIds);
  let photos = 0;
  let rek = 0;
  const assets = new Set<string>();
  const videoAssets = new Set<string>();
  let mixed = 0;
  for (const part of chunks(groups, 500)) {
    const { rows } = await db.query(
      `SELECT x.asset_id, x.rek_face_id, x.rek_extra, a.media_type FROM face_detections x LEFT JOIN media_assets a ON a.id = x.asset_id WHERE x.face_id IN (${ph(part.length)})`,
      part
    );
    for (const r of rows) {
      assets.add(r.asset_id);
      if (r.media_type === 'video') videoAssets.add(r.asset_id);
    }
    rek += vectorsOf(rows).length;
    const { rows: m } = await db.query(
      `SELECT COUNT(DISTINCT face_id) AS n FROM face_group_person WHERE face_id IN (${ph(part.length)}) AND person_id NOT IN (${ph(personIds.length, part.length + 1)})`,
      [...part, ...personIds]
    );
    mixed += Number(m[0].n);
  }
  photos = assets.size - videoAssets.size;
  return { groups: groups.length, photos, videos: videoAssets.size, rek_faces: rek, mixed_groups: mixed };
}

type Counts = { groups: number; detections: number; rek_faces: number };
type Refused = OpFailure & { preview?: ErasePreview };

/** True while a scan holds the lease on a photo that has a face in these groups: it could add a face to a group that is being erased. */
export async function scanRunningOn(db: Db, faceIds: string[]): Promise<boolean> {
  for (const part of chunks(faceIds, 500)) {
    const { rows } = await db.query(
      `SELECT 1 FROM face_scans s WHERE s.status = 'scanning' AND s.claimed_at > NOW() - ($${part.length + 1}::int * INTERVAL '1 minute')
          AND s.asset_id IN (SELECT asset_id FROM face_detections WHERE face_id IN (${ph(part.length)})) LIMIT 1`,
      [...part, VIDEO_LEASE_MINUTES] // the longest lease: a video scan may still be adding faces
    );
    if (rows[0]) return true;
  }
  return false;
}

/**
 * Checks everything and writes the op row (status applying). Nothing is deleted. Returns the op id, or why not.
 * `personIds` is the person and every id the person was known by (People merges, followed to the end by the screen).
 */
export async function startErase(d: FaceDeps & OpDeps, personIds: string[], expectGroups: number, who: Who): Promise<{ op_id: string; groups: number } | Refused> {
  const pv = await previewErase(d.db, personIds);
  if (pv.mixed_groups > 0) return { error: 'NOT_UNDOABLE', message: 'Some of these groups were also attached to another person. Split those out first.', preview: pv };
  if (pv.groups !== expectGroups) return { error: 'CHANGED_SINCE', message: 'The groups changed. Look at the numbers again, then confirm.', preview: pv };
  if (!pv.groups) return { error: 'NOT_FOUND', message: 'This person has no face data.' };
  const groups = await groupsOf(d.db, personIds);
  if (groups.length > MAX_ERASE_GROUPS) return { error: 'TOO_BIG', message: `This is ${groups.length} face groups. Delete one person at a time, or delete the biggest groups first, until each delete is under ${MAX_ERASE_GROUPS}.` };
  if (await scanRunningOn(d.db, groups)) return { error: 'BUSY', message: 'A scan is running on some of these photos. Try again in a few minutes.' };
  // 1. the op row first
  const opId = await d.db.transaction!(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO face_ops (kind, status, person_id, detection_ids, before, actor_oid, actor_name) VALUES ('person_erase', 'applying', $1, '[]'::jsonb, $2::jsonb, $3, $4) RETURNING id`,
      [personIds[0], JSON.stringify({ face_ids: groups, person_ids: personIds }), who.oid, who.name ?? null]
    );
    for (const g of groups) await tx.query("INSERT INTO face_op_groups (op_id, face_id, role) VALUES ($1, $2, 'erased')", [rows[0].id, g]);
    return rows[0].id as string;
  });
  return { op_id: opId, groups: groups.length };
}

/** Start and finish in one go (small erases, tests, and hosts without the queue). */
export async function erasePerson(d: FaceDeps & OpDeps, personIds: string[], expectGroups: number, who: Who): Promise<Counts | Refused> {
  const started = await startErase(d, personIds, expectGroups, who);
  if ('error' in started) return started;
  return finishErase(d, started.op_id);
}

/** Deletes up to `CHUNK` ids at a time: a statement must not change more than 3,000 rows (review M7). */
async function sliced(pick: () => Promise<string[]>, run: (ids: string[]) => Promise<unknown>): Promise<void> {
  for (;;) {
    const ids = await pick();
    if (!ids.length) return;
    await run(ids);
  }
}

/**
 * Steps 2 to 4 for the groups: vectors out of Rekognition (the answer is read), then exactly those detection rows, crops, pairs,
 * suggestions, group rows. A row is deleted only after ITS vector is gone, so a face that a scan adds meanwhile is not forgotten.
 */
async function erasePass(d: FaceDeps & OpDeps, faceIds: string[], first: boolean): Promise<{ detections: number; vectors: Set<string> }> {
  let detections = 0;
  const vectors = new Set<string>();
  for (const part of chunks(faceIds, 500)) {
    for (;;) {
      const { rows } = await d.db.query(`SELECT id, rek_face_id, rek_extra FROM face_detections WHERE face_id IN (${ph(part.length)}) LIMIT ${CHUNK}`, part);
      if (!rows.length) break;
      const vecs = vectorsOf(rows);
      await deleteVectors(d, vecs); // throws when Rekognition says a vector could not be deleted: no row is forgotten, the op stays applying
      vecs.forEach((v) => vectors.add(v));
      for (const batch of chunks(vecs, 500)) await d.db.query(`UPDATE face_vectors SET state = 'deleted', deleted_at = NOW() WHERE rek_face_id IN (${ph(batch.length)})`, batch);
      await d.db.query(`DELETE FROM face_detections WHERE id IN (${ph(rows.length)})`, rows.map((r) => r.id));
      detections += rows.length;
    }
  }
  if (first) for (const id of faceIds) await deleteCropEverywhere(d.s3, d.bucket, faceThumbKey(id));
  for (const part of chunks(faceIds, 500)) {
    await sliced(
      async () => (await d.db.query(`SELECT id FROM face_not_same WHERE face_a IN (${ph(part.length)}) OR face_b IN (${ph(part.length)}) LIMIT ${CHUNK}`, part)).rows.map((r) => r.id as string),
      (ids) => d.db.query(`DELETE FROM face_not_same WHERE id IN (${ph(ids.length)})`, ids)
    );
    await sliced(
      async () => (await d.db.query(`SELECT id FROM face_group_suggestion WHERE face_id IN (${ph(part.length)}) LIMIT ${CHUNK}`, part)).rows.map((r) => r.id as string),
      (ids) => d.db.query(`DELETE FROM face_group_suggestion WHERE id IN (${ph(ids.length)})`, ids)
    );
    await d.db.query(`DELETE FROM faces WHERE face_id IN (${ph(part.length)})`, part); // at most 500 rows
  }
  return { detections, vectors };
}
/**
 * Runs (or re-runs) the steps of an erase. Safe to repeat. Returns zeros (and leaves the op applying) when it cannot go on:
 * a scan is running on one of the photos, or Rekognition refused to delete a vector (then it throws).
 */
export async function finishErase(d: FaceDeps & OpDeps, opId: string): Promise<Counts> {
  const { rows: o } = await d.db.query('SELECT before, status, actor_oid, actor_name FROM face_ops WHERE id = $1', [opId]);
  const op = o[0];
  const none = { groups: 0, detections: 0, rek_faces: 0 };
  if (!op) return none;
  const faceIds: string[] = op.before.face_ids ?? [];
  const personIds: string[] = op.before.person_ids ?? [];
  if (!faceIds.length || op.status !== 'applying') return none;
  if (await scanRunningOn(d.db, faceIds)) return none;

  // 2 to 4, twice: a scan that started before the lease check can still add a face to a group while the first pass runs.
  let detections = 0;
  const vectors = new Set<string>();
  for (let pass = 0; pass < 2; pass++) {
    const got = await erasePass(d, faceIds, pass === 0);
    detections += got.detections;
    got.vectors.forEach((v) => vectors.add(v));
  }
  // 5. every link of the person, history included; suggestions that name the person
  await sliced(
    async () => (await d.db.query(`SELECT id FROM face_group_person WHERE person_id IN (${ph(personIds.length)}) LIMIT ${CHUNK}`, personIds)).rows.map((r) => r.id as string),
    (ids) => d.db.query(`DELETE FROM face_group_person WHERE id IN (${ph(ids.length)})`, ids)
  );
  await sliced(
    async () => (await d.db.query(`SELECT id FROM face_group_suggestion WHERE person_id IN (${ph(personIds.length)}) LIMIT ${CHUNK}`, personIds)).rows.map((r) => r.id as string),
    (ids) => d.db.query(`DELETE FROM face_group_suggestion WHERE id IN (${ph(ids.length)})`, ids)
  );
  // 6. ops that touched these groups, or name this person, keep their shell only
  const shell = `person_id = NULL, detection_ids = '[]'::jsonb, before = '{}'::jsonb, final_at = COALESCE(final_at, NOW())`;
  const notShell = `(person_id IS NOT NULL OR final_at IS NULL OR before <> '{}'::jsonb OR detection_ids <> '[]'::jsonb)`;
  for (const part of chunks(faceIds, 500)) {
    await sliced(
      async () => (await d.db.query(`SELECT id FROM face_ops WHERE id <> $1 AND ${notShell} AND id IN (SELECT op_id FROM face_op_groups WHERE face_id IN (${ph(part.length, 2)})) LIMIT ${CHUNK}`, [opId, ...part])).rows.map((r) => r.id as string),
      (ids) => d.db.query(`UPDATE face_ops SET ${shell} WHERE id IN (${ph(ids.length)})`, ids)
    );
  }
  await sliced(
    async () => (await d.db.query(`SELECT id FROM face_ops WHERE id <> $1 AND person_id IN (${ph(personIds.length, 2)}) LIMIT ${CHUNK}`, [opId, ...personIds])).rows.map((r) => r.id as string),
    (ids) => d.db.query(`UPDATE face_ops SET ${shell} WHERE id IN (${ph(ids.length)})`, ids)
  );
  // 7. the counts row, then the op row (shell only)
  await d.db.query('INSERT INTO face_erasures (person_id, groups, detections, rek_faces, requested_by, requested_by_name) VALUES ($1, $2, $3, $4, $5, $6)', [personIds[0], faceIds.length, detections, vectors.size, op.actor_oid, op.actor_name]);
  await d.db.query(
    `UPDATE face_ops SET status = 'applied', done_at = NOW(), person_id = NULL, before = '{}'::jsonb, detection_ids = '[]'::jsonb, final_at = NOW() WHERE id = $1`,
    [opId]
  );
  return { groups: faceIds.length, detections, rek_faces: vectors.size };
}
