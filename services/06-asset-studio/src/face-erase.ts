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
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { DeleteFacesCommand } from '@aws-sdk/client-rekognition';
import { faceThumbKey } from './face-crop.js';
import type { OpDeps, OpFailure, Who } from './face-ops.js';
import { collectionOf, type FaceDeps } from './faces.js';

const CHUNK = 2500;
const REK_CHUNK = 100;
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
  let mixed = 0;
  for (const part of chunks(groups, 500)) {
    const { rows } = await db.query(`SELECT asset_id, rek_face_id FROM face_detections WHERE face_id IN (${ph(part.length)})`, part);
    for (const r of rows) {
      assets.add(r.asset_id);
      if (r.rek_face_id) rek++;
    }
    const { rows: m } = await db.query(
      `SELECT COUNT(DISTINCT face_id) AS n FROM face_group_person WHERE face_id IN (${ph(part.length)}) AND person_id NOT IN (${ph(personIds.length, part.length + 1)})`,
      [...part, ...personIds]
    );
    mixed += Number(m[0].n);
  }
  photos = assets.size;
  return { groups: groups.length, photos, videos: 0, rek_faces: rek, mixed_groups: mixed };
}

export async function erasePerson(
  d: FaceDeps & OpDeps,
  personIds: string[],
  expectGroups: number,
  who: Who
): Promise<{ groups: number; detections: number; rek_faces: number } | (OpFailure & { preview?: ErasePreview })> {
  const pv = await previewErase(d.db, personIds);
  if (pv.mixed_groups > 0) return { error: 'NOT_UNDOABLE', message: 'Some of these groups were also attached to another person. Split those out first.', preview: pv } as OpFailure & { preview: ErasePreview };
  if (pv.groups !== expectGroups) return { error: 'CHANGED_SINCE', message: 'The groups changed. Look at the numbers again, then confirm.', preview: pv } as OpFailure & { preview: ErasePreview };
  if (!pv.groups) return { error: 'NOT_FOUND', message: 'This person has no face data.' };
  const groups = await groupsOf(d.db, personIds);
  if (groups.length > 2000) return { error: 'TOO_BIG', message: 'Too many groups at once. Ask for help.' };

  // 1. the op row first
  const opId = await d.db.transaction!(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO face_ops (kind, status, person_id, detection_ids, before, actor_oid, actor_name) VALUES ('person_erase', 'applying', $1, '[]'::jsonb, $2::jsonb, $3, $4) RETURNING id`,
      [personIds[0], JSON.stringify({ face_ids: groups, person_ids: personIds }), who.oid, who.name ?? null]
    );
    for (const g of groups) await tx.query("INSERT INTO face_op_groups (op_id, face_id, role) VALUES ($1, $2, 'erased')", [rows[0].id, g]);
    return rows[0].id as string;
  });
  return finishErase(d, opId);
}

/** Runs (or re-runs) the steps of an erase. Safe to repeat. */
export async function finishErase(d: FaceDeps & OpDeps, opId: string): Promise<{ groups: number; detections: number; rek_faces: number }> {
  const { rows: o } = await d.db.query('SELECT before, status, actor_oid, actor_name, person_id FROM face_ops WHERE id = $1', [opId]);
  const op = o[0];
  const faceIds: string[] = op.before.face_ids ?? [];
  const personIds: string[] = op.before.person_ids ?? [];
  if (!faceIds.length || op.status !== 'applying') return { groups: 0, detections: 0, rek_faces: 0 };

  // 2. Rekognition first (vectors of the detections and of the ledger for the same photos)
  let detections = 0;
  const rek = new Set<string>();
  const assets = new Set<string>();
  for (const part of chunks(faceIds, 500)) {
    const { rows } = await d.db.query(`SELECT asset_id, rek_face_id FROM face_detections WHERE face_id IN (${ph(part.length)})`, part);
    detections += rows.length;
    for (const r of rows) (rek.add(r.rek_face_id), assets.add(r.asset_id));
  }
  const rekIds = [...rek].filter(Boolean);
  for (let i = 0; i < rekIds.length; i += REK_CHUNK) {
    await d.rekognition.send(new DeleteFacesCommand({ CollectionId: collectionOf(d), FaceIds: rekIds.slice(i, i + REK_CHUNK) }));
  }
  for (const part of chunks(rekIds, 500)) await d.db.query(`UPDATE face_vectors SET state = 'deleted', deleted_at = NOW() WHERE rek_face_id IN (${ph(part.length)})`, part);

  // 3. crops, 4. rows
  for (const id of faceIds) await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: faceThumbKey(id) }));
  for (const id of faceIds) {
    for (;;) {
      const { rows } = await d.db.query('SELECT id FROM face_detections WHERE face_id = $1 LIMIT $2', [id, CHUNK]);
      if (!rows.length) break;
      await d.db.query(`DELETE FROM face_detections WHERE id IN (${ph(rows.length)})`, rows.map((r) => r.id));
    }
  }
  for (const part of chunks(faceIds, 500)) {
    await d.db.query(`DELETE FROM face_not_same WHERE face_a IN (${ph(part.length)}) OR face_b IN (${ph(part.length)})`, part);
    await d.db.query(`DELETE FROM face_group_suggestion WHERE face_id IN (${ph(part.length)})`, part);
    await d.db.query(`DELETE FROM faces WHERE face_id IN (${ph(part.length)})`, part);
  }
  // 5. every link of the person, history included; suggestions that name the person
  await d.db.query(`DELETE FROM face_group_person WHERE person_id IN (${ph(personIds.length)})`, personIds);
  await d.db.query(`DELETE FROM face_group_suggestion WHERE person_id IN (${ph(personIds.length)})`, personIds);
  // 6. ops that touched these groups keep their shell only
  for (const part of chunks(faceIds, 500)) {
    await d.db.query(
      `UPDATE face_ops SET person_id = NULL, detection_ids = '[]'::jsonb, before = '{}'::jsonb, final_at = COALESCE(final_at, NOW())
        WHERE id <> $${part.length + 1} AND id IN (SELECT op_id FROM face_op_groups WHERE face_id IN (${ph(part.length)}))`,
      [...part, opId]
    );
  }
  await d.db.query(`UPDATE face_ops SET person_id = NULL, final_at = COALESCE(final_at, NOW()) WHERE id <> $${personIds.length + 1} AND person_id IN (${ph(personIds.length)})`, [...personIds, opId]);
  // 7. the counts row, then the op row (shell only)
  await d.db.query('INSERT INTO face_erasures (person_id, groups, detections, rek_faces, requested_by, requested_by_name) VALUES ($1, $2, $3, $4, $5, $6)', [personIds[0], faceIds.length, detections, rekIds.length, op.actor_oid, op.actor_name]);
  await d.db.query(
    `UPDATE face_ops SET status = 'applied', done_at = NOW(), person_id = NULL, before = '{}'::jsonb, detection_ids = '[]'::jsonb, final_at = NOW() WHERE id = $1`,
    [opId]
  );
  return { groups: faceIds.length, detections, rek_faces: rekIds.length };
}
