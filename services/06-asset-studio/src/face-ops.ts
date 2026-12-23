// Face group operations: merge, split, attach to a person, detach, and multi-level undo.
// Everything here is a database operation. Rekognition is never called (a face group is only our own grouping).
//
// Rules this file keeps (design v2, review B3 and S6):
//  - The op row (face_ops, status 'applying') is written BEFORE anything it changes, and nothing is deleted before it exists.
//  - Bulk writes go in chunks of 2,500 rows, one transaction per chunk (DSQL allows 3,000 rows per transaction).
//    Every chunk only moves rows still in the source group, so a chunk can run twice. A crash leaves 'applying';
//    recoverOps() rolls it forward.
//  - Merge, split, attach and detach bump faces.link_version of every group they touch, in sorted id order. Two staff
//    doing it at once both write the same row, so DSQL's write conflict makes the second one retry and see the first.
//  - Undo is its own op row. It is refused (CHANGED_SINCE) while a later op that is not undone touches any of the same
//    groups, so ops come back newest first. A merged-away group is kept 30 days (retire_after); after that, TOO_OLD.
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { faceThumbKey, renderFaceThumb, type Bbox } from './face-crop.js';
import { loadSource, putJpeg } from './render.js';
import type { Db, TxQuery } from './routes/variants.js';

function runInTransaction<T>(db: Db, fn: (tx: TxQuery) => Promise<T>): Promise<T> {
  if (!db.transaction) throw new Error('This database handle has no transaction support');
  return db.transaction(fn);
}

export const CHUNK = 2500;
/** shortcut: an op's detection ids sit in one JSONB column (1 MiB limit), so one op moves at most 20,000. Move them to an items table if a group gets bigger. */
export const MAX_OP_DETECTIONS = 20_000;
export const UNDO_WINDOW_DAYS = 30;

export type Who = { oid: string; name?: string };
export type OpFailure = {
  error:
    | 'NOT_FOUND' | 'SAME_FACE' | 'SAME_PHOTO' | 'ONLY_PHOTO' | 'NOT_SAME' | 'DIFFERENT_PEOPLE' | 'ALREADY_LINKED' | 'NOT_LINKED'
    | 'TOO_BIG' | 'BUSY' | 'NOTHING_TO_UNDO' | 'NOT_UNDOABLE' | 'CHANGED_SINCE' | 'TOO_OLD';
  message: string;
};
export type OpDeps = { db: Db; s3: S3Client; bucket: string };

const failure = (error: OpFailure['error'], message: string): OpFailure => ({ error, message });
/** Thrown inside a transaction to roll it back and turn into a plain failure result. */
class Refuse extends Error {
  constructor(readonly f: OpFailure) {
    super(f.error);
  }
}
const refuse = (error: OpFailure['error'], message: string): never => {
  throw new Refuse(failure(error, message));
};
async function guarded<T>(fn: () => Promise<T>): Promise<T | OpFailure> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Refuse) return e.f;
    throw e;
  }
}
export const isOpFailure = (r: unknown): r is OpFailure => typeof r === 'object' && r !== null && 'error' in r;

const ph = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(', ');
const chunks = <T>(a: T[], n = CHUNK): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
const sorted = (ids: string[]) => [...ids].sort();
const asList = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? JSON.parse(v) : []);

/** The lock: every group an op touches gets its link_version bumped, lowest id first. Live-only unless told otherwise. */
async function bump(tx: TxQuery, ids: string[], liveOnly = true): Promise<void> {
  for (const id of sorted(ids)) {
    const { rows } = await tx.query(
      `UPDATE faces SET link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1 ${liveOnly ? 'AND merged_into IS NULL' : ''} RETURNING face_id`,
      [id]
    );
    if (!rows[0]) refuse('NOT_FOUND', 'One of the faces is not there any more.');
  }
}

/**
 * Another merge, split, undo or erase that is still running on one of these groups. Its first transaction has committed, so the
 * link_version lock no longer protects it: a second op could move the same rows somewhere else (review B2). Refuse instead.
 */
async function refuseIfBusy(tx: TxQuery, faceIds: string[], exceptOp?: string): Promise<void> {
  const { rows } = await tx.query(
    `SELECT o.id FROM face_op_groups g JOIN face_ops o ON o.id = g.op_id
      WHERE g.face_id IN (${ph(faceIds.length, 2)}) AND o.status = 'applying' AND o.kind IN ('merge', 'split', 'undo', 'person_erase') AND o.id <> $1 LIMIT 1`,
    [exceptOp ?? '00000000-0000-0000-0000-000000000000', ...faceIds]
  );
  if (rows[0]) refuse('BUSY', 'Another change on this face is still running. Try again in a minute.');
}

interface NewOp {
  kind: string;
  status: 'applying' | 'applied';
  who: Who;
  groups: { face_id: string; role: string }[];
  detectionIds?: string[];
  before?: Record<string, unknown>;
  personId?: string | null;
  ofOp?: string | null;
}

async function insertOp(tx: TxQuery, o: NewOp): Promise<string> {
  const { rows } = await tx.query(
    `INSERT INTO face_ops (kind, status, person_id, detection_ids, before, of_op, actor_oid, actor_name, done_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, ${o.status === 'applied' ? 'NOW()' : 'NULL'}) RETURNING id`,
    [o.kind, o.status, o.personId ?? null, JSON.stringify(o.detectionIds ?? []), JSON.stringify(o.before ?? {}), o.ofOp ?? null, o.who.oid, o.who.name ?? null]
  );
  const id = rows[0].id as string;
  for (const g of o.groups) await tx.query('INSERT INTO face_op_groups (op_id, face_id, role) VALUES ($1, $2, $3)', [id, g.face_id, g.role]);
  return id;
}

interface OpRow {
  id: string;
  kind: string;
  status: string;
  person_id: string | null;
  detection_ids: string[];
  before: Record<string, any>;
  of_op: string | null;
  actor_oid: string;
  actor_name: string | null;
  final_at: unknown;
  groups: Record<string, string>;
}

async function loadOp(q: TxQuery, opId: string): Promise<OpRow | null> {
  const { rows } = await q.query('SELECT * FROM face_ops WHERE id = $1', [opId]);
  if (!rows[0]) return null;
  const { rows: g } = await q.query('SELECT face_id, role FROM face_op_groups WHERE op_id = $1', [opId]);
  return { ...rows[0], detection_ids: asList(rows[0].detection_ids), before: rows[0].before ?? {}, groups: Object.fromEntries(g.map((x) => [x.role, x.face_id])) };
}

/** Moves detections between groups, 2,500 per transaction. Only rows still in `from` move, so it is safe to run twice. */
async function moveChunks(db: Db, ids: string[], from: string, to: string, assignedBy: string): Promise<number> {
  let moved = 0;
  for (const part of chunks(ids)) {
    moved += await runInTransaction(db, async (tx) => {
      const r = await tx.query(
        `UPDATE face_detections SET face_id = $1, assigned_by = $2, assigned_at = NOW() WHERE face_id = $3 AND id IN (${ph(part.length, 4)})`,
        [to, assignedBy, from, ...part]
      );
      return r.rowCount ?? 0;
    });
  }
  return moved;
}

async function openLink(tx: TxQuery, faceId: string): Promise<{ id: string; person_id: string } | null> {
  const { rows } = await tx.query('SELECT id, person_id FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL LIMIT 1', [faceId]);
  return rows[0] ?? null;
}
const closeLink = (tx: TxQuery, id: string, who: string, reason: string) =>
  tx.query('UPDATE face_group_person SET valid_to = NOW(), ended_by = $2, end_reason = $3 WHERE id = $1 AND valid_to IS NULL', [id, who, reason]);
async function openNewLink(tx: TxQuery, faceId: string, personId: string, oid: string, name: string | null | undefined, opId: string): Promise<string> {
  const { rows } = await tx.query(
    'INSERT INTO face_group_person (face_id, person_id, linked_by, linked_by_name, op_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [faceId, personId, oid, name ?? null, opId]
  );
  return rows[0].id;
}

/** Follows merged_into to the live group (a merge may have moved the group a scan matched). Null when it is gone. */
export async function resolveLiveGroup(q: Pick<Db, 'query'>, faceId: string): Promise<string | null> {
  let id = faceId;
  for (let hop = 0; hop < 10; hop++) {
    const { rows } = await q.query('SELECT face_id, merged_into FROM faces WHERE face_id = $1', [id]);
    if (!rows[0]) return null;
    if (!rows[0].merged_into) return id;
    id = rows[0].merged_into;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ merge

export async function mergeGroups(d: OpDeps, keptId: string, fromId: string, who: Who, opts: { override?: boolean } = {}): Promise<{ op_id: string; moved: number } | OpFailure> {
  if (keptId === fromId) return failure('SAME_FACE', 'Pick a different face to merge.');
  const started = await guarded(() =>
    runInTransaction(d.db, async (tx) => {
      const { rows: both } = await tx.query(`SELECT face_id, merged_into FROM faces WHERE face_id IN (${ph(2)})`, [keptId, fromId]);
      if (both.length !== 2 || both.some((f) => f.merged_into)) refuse('NOT_FOUND', 'One of the faces is not there any more.');
      // Two faces in one photo are two people.
      const { rows: clash } = await tx.query(
        'SELECT a.asset_id FROM face_detections a JOIN face_detections b ON a.asset_id = b.asset_id WHERE a.face_id = $1 AND b.face_id = $2 LIMIT 1',
        [keptId, fromId]
      );
      if (clash[0]) refuse('SAME_PHOTO', 'These two faces are in the same photo, so they are different people.');
      const [a, b] = sorted([keptId, fromId]);
      const { rows: ns } = await tx.query('SELECT 1 FROM face_not_same WHERE face_a = $1 AND face_b = $2 LIMIT 1', [a, b]);
      if (ns[0] && !opts.override) refuse('NOT_SAME', 'Staff said these two are not the same person. Merge anyway to override.');
      const fromLink = await openLink(tx, fromId);
      const keptLink = await openLink(tx, keptId);
      if (fromLink && keptLink && fromLink.person_id !== keptLink.person_id) refuse('DIFFERENT_PEOPLE', 'These two are attached to different people. Detach one first.');
      const { rows: dets } = await tx.query('SELECT id FROM face_detections WHERE face_id = $1 ORDER BY id LIMIT $2', [fromId, MAX_OP_DETECTIONS + 1]);
      if (dets.length > MAX_OP_DETECTIONS) refuse('TOO_BIG', `This face has more than ${MAX_OP_DETECTIONS} photos. Split it first.`);
      await refuseIfBusy(tx, [keptId, fromId]);
      await bump(tx, [keptId, fromId]);
      const opId = await insertOp(tx, {
        kind: 'merge', status: 'applying', who, detectionIds: dets.map((r) => r.id),
        before: { from_link_id: fromLink?.id ?? null, kept_link_id: keptLink?.id ?? null },
        groups: [{ face_id: fromId, role: 'from' }, { face_id: keptId, role: 'into' }],
      });
      return opId;
    })
  );
  if (isOpFailure(started)) return started;
  return continueMerge(d, started);
}

/** The rest of a merge: move the detections, then one last transaction that hides the group and moves the person link. */
async function continueMerge(d: OpDeps, opId: string): Promise<{ op_id: string; moved: number }> {
  const op = (await loadOp(d.db, opId))!;
  const { from, into } = op.groups;
  if (op.status === 'applied') return { op_id: opId, moved: op.detection_ids.length };
  await moveChunks(d.db, op.detection_ids, from, into, 'merge');
  // Rows that reached the source group after the op row listed its ids (a scan that matched it): move them too and list them on the
  // op, so Undo gives them back. The group is hidden only when it is empty (review M4).
  let hidden = false;
  for (let round = 0; round < 5 && !hidden; round++) {
    const { rows: left } = await d.db.query('SELECT id FROM face_detections WHERE face_id = $1 ORDER BY id LIMIT $2', [from, CHUNK]);
    if (left.length) {
      const ids = left.map((r) => r.id as string);
      await d.db.query('UPDATE face_ops SET detection_ids = detection_ids || $2::jsonb WHERE id = $1', [opId, JSON.stringify(ids)]);
      op.detection_ids.push(...ids);
      await moveChunks(d.db, ids, from, into, 'merge');
    }
    hidden = await finishMerge(d, opId, op, from, into);
  }
  if (!hidden) throw new Error('merge: rows keep arriving in the source group, the op stays applying for the recovery sweep');
  return { op_id: opId, moved: op.detection_ids.length };
}

/** The last transaction of a merge. False (nothing written) when rows are still in the source group. */
async function finishMerge(d: OpDeps, opId: string, op: OpRow, from: string, into: string): Promise<boolean> {
  return runInTransaction(d.db, async (tx) => {
    const fresh = await loadOp(tx, opId);
    if (!fresh || fresh.status !== 'applying') return true;
    const { rows: left } = await tx.query('SELECT 1 FROM face_detections WHERE face_id = $1 LIMIT 1', [from]);
    if (left[0]) return false;
    await tx.query(`UPDATE faces SET merged_into = $2, retire_after = NOW() + INTERVAL '${UNDO_WINDOW_DAYS} days', link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1`, [from, into]);
    await tx.query('UPDATE faces SET link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1', [into]);
    const fromLink = await openLink(tx, from);
    const keptLink = await openLink(tx, into);
    let opened: string | null = null;
    if (fromLink) {
      await closeLink(tx, fromLink.id, op.actor_oid, 'merged_into_other_group');
      if (!keptLink) opened = await openNewLink(tx, into, fromLink.person_id, op.actor_oid, op.actor_name, opId);
    }
    const before = { ...op.before, from_link_id: fromLink?.id ?? null, kept_link_id: keptLink?.id ?? null, opened_link_id: opened };
    await tx.query("UPDATE face_ops SET status = 'applied', done_at = NOW(), before = $2::jsonb WHERE id = $1", [opId, JSON.stringify(before)]);
    return true;
  });
}

// ------------------------------------------------------------------------------------------------ split

/** Takes the given detections out of a group into a new group (with its own crop). The two groups are remembered as "not the same". */
export async function splitGroup(d: OpDeps, faceId: string, detectionIds: string[], who: Who): Promise<{ op_id: string; face_id: string; moved: number } | OpFailure> {
  const ids = [...new Set(detectionIds)];
  if (!ids.length) return failure('NOT_FOUND', 'Pick at least one photo to split off.');
  if (ids.length > MAX_OP_DETECTIONS) return failure('TOO_BIG', `Split at most ${MAX_OP_DETECTIONS} photos at a time.`);
  const newId = randomUUID();
  const started = await guarded(() =>
    runInTransaction(d.db, async (tx) => {
      const { rows: g } = await tx.query('SELECT face_id FROM faces WHERE face_id = $1 AND merged_into IS NULL', [faceId]);
      if (!g[0]) refuse('NOT_FOUND', 'That face is not there any more.');
      const found: string[] = [];
      for (const part of chunks(ids)) {
        const { rows } = await tx.query(`SELECT id FROM face_detections WHERE face_id = $1 AND id IN (${ph(part.length, 2)})`, [faceId, ...part]);
        found.push(...rows.map((r) => r.id));
      }
      if (found.length !== ids.length) refuse('NOT_FOUND', 'That photo does not have this face.');
      const { rows: left } = await tx.query('SELECT COUNT(*) AS n FROM face_detections WHERE face_id = $1', [faceId]);
      if (Number(left[0].n) <= ids.length) refuse('ONLY_PHOTO', 'This is the only photo with this face, so there is nothing to split off.');
      const { rows: crop } = await tx.query(
        `SELECT x.id FROM face_detections x JOIN media_assets a ON a.id = x.asset_id AND a.status = 'active' WHERE x.face_id = $1 AND x.id IN (${ph(Math.min(ids.length, CHUNK), 2)}) LIMIT 1`,
        [faceId, ...ids.slice(0, CHUNK)]
      );
      if (!crop[0]) refuse('NOT_FOUND', 'That photo is not in the Library.');
      await refuseIfBusy(tx, [faceId]);
      await bump(tx, [faceId]);
      return insertOp(tx, {
        kind: 'split', status: 'applying', who, detectionIds: ids, before: { crop_detection_id: crop[0].id },
        groups: [{ face_id: faceId, role: 'from' }, { face_id: newId, role: 'new' }],
      });
    })
  );
  if (isOpFailure(started)) return started;
  return continueSplit(d, started);
}

async function continueSplit(d: OpDeps, opId: string): Promise<{ op_id: string; face_id: string; moved: number }> {
  const op = (await loadOp(d.db, opId))!;
  const { from, new: newId } = op.groups;
  if (op.status === 'applied') return { op_id: opId, face_id: newId, moved: op.detection_ids.length };
  // The crop has a fixed key, so writing it twice is harmless. The row comes after the file.
  const { rows: src } = await d.db.query(
    `SELECT x.bbox, a.storage_key FROM face_detections x JOIN media_assets a ON a.id = x.asset_id WHERE x.id = $1`,
    [op.before.crop_detection_id]
  );
  const key = faceThumbKey(newId);
  // No source photo any more: stop here (the op stays applying, the group is NOT made without a picture; review m4).
  if (!src[0]) throw new Error('split: the source photo is gone');
  await putJpeg(d.s3, d.bucket, key, await renderFaceThumb(await loadSource(d.s3, d.bucket, src[0].storage_key), src[0].bbox as Bbox));
  await d.db.query('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2) ON CONFLICT (face_id) DO NOTHING', [newId, key]);
  await moveChunks(d.db, op.detection_ids, from, newId, 'split');
  await runInTransaction(d.db, async (tx) => {
    const fresh = await loadOp(tx, opId);
    if (!fresh || fresh.status !== 'applying') return;
    const [a, b] = sorted([from, newId]);
    await tx.query('INSERT INTO face_not_same (face_a, face_b, op_id) VALUES ($1, $2, $3)', [a, b, opId]);
    await tx.query('UPDATE faces SET link_version = COALESCE(link_version, 0) + 1 WHERE face_id IN ($1, $2)', [from, newId]);
    await tx.query("UPDATE face_ops SET status = 'applied', done_at = NOW() WHERE id = $1", [opId]);
  });
  return { op_id: opId, face_id: newId, moved: op.detection_ids.length };
}

// ------------------------------------------------------------------------------------------------ attach and detach

/** Attaches a person (Mail's people.id, checked by the caller) to a face group. A group has at most one open link. */
export async function attachPerson(d: OpDeps, faceId: string, personId: string, who: Who): Promise<{ op_id: string; link_id: string } | OpFailure> {
  return guarded(() =>
    runInTransaction(d.db, async (tx) => {
      await bump(tx, [faceId]); // the lock: a second attach to this group conflicts here and retries
      if (await openLink(tx, faceId)) refuse('ALREADY_LINKED', 'This face is already attached to a person. Detach it first.');
      const opId = await insertOp(tx, { kind: 'attach', status: 'applied', who, personId, groups: [{ face_id: faceId, role: 'group' }] });
      const linkId = await openNewLink(tx, faceId, personId, who.oid, who.name, opId);
      await tx.query('UPDATE face_ops SET before = $2::jsonb WHERE id = $1', [opId, JSON.stringify({ link_id: linkId })]);
      return { op_id: opId, link_id: linkId };
    })
  );
}

export async function detachPerson(d: OpDeps, faceId: string, who: Who): Promise<{ op_id: string } | OpFailure> {
  return guarded(() =>
    runInTransaction(d.db, async (tx) => {
      await bump(tx, [faceId]);
      const link = await openLink(tx, faceId);
      if (!link) refuse('NOT_LINKED', 'This face is not attached to a person.');
      const opId = await insertOp(tx, { kind: 'detach', status: 'applied', who, personId: link!.person_id, before: { link_id: link!.id }, groups: [{ face_id: faceId, role: 'group' }] });
      await closeLink(tx, link!.id, who.oid, 'detached');
      return { op_id: opId };
    })
  );
}

// ------------------------------------------------------------------------------------------------ undo

const UNDOABLE = new Set(['merge', 'split', 'attach', 'detach']);

/** A later op that is not undone and touches one of these groups makes this undo unsafe. */
async function laterOpTouching(tx: TxQuery, opId: string, faceIds: string[]): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT o.id FROM face_op_groups g JOIN face_ops o ON o.id = g.op_id
      WHERE g.face_id IN (${ph(faceIds.length, 2)}) AND o.id <> $1
        AND o.created_at > (SELECT created_at FROM face_ops WHERE id = $1)
        AND o.kind <> 'confirm' AND o.status IN ('applying', 'applied') AND (o.kind <> 'undo' OR o.status = 'applying') LIMIT 1`,
    [opId, ...faceIds]
  );
  return !!rows[0];
}

export async function undoOp(d: OpDeps, opId: string, who: Who): Promise<{ op_id: string; moved: number; skipped: number } | OpFailure> {
  const started = await guarded(() =>
    runInTransaction(d.db, async (tx) => {
      const op = await loadOp(tx, opId);
      if (!op) return refuse('NOT_FOUND', 'That change is not there.');
      if (op.status === 'undone') return refuse('NOTHING_TO_UNDO', 'This change was already undone.');
      if (op.status !== 'applied') return refuse('NOTHING_TO_UNDO', 'This change is still running.');
      if (!UNDOABLE.has(op.kind)) return refuse('NOT_UNDOABLE', 'This kind of change cannot be undone.');
      if (op.final_at) return refuse('TOO_OLD', 'Too old to undo.');
      const touched = Object.values(op.groups);
      if (op.kind === 'merge' || op.kind === 'split') {
        if (op.kind === 'merge') {
          const { rows: gone } = await tx.query('SELECT 1 FROM faces WHERE face_id = $1 AND merged_into = $2 AND retire_after > NOW()', [op.groups.from, op.groups.into]);
          if (!gone[0]) refuse('TOO_OLD', 'Too old to undo.');
        } else {
          const { rows: live } = await tx.query('SELECT 1 FROM faces WHERE face_id = $1 AND merged_into IS NULL', [op.groups.new]);
          if (!live[0]) refuse('TOO_OLD', 'Too old to undo.');
        }
      }
      await refuseIfBusy(tx, touched, opId);
      if (await laterOpTouching(tx, opId, touched)) refuse('CHANGED_SINCE', 'Something changed after this. Undo the newer change first.');
      await bump(tx, touched, false);
      if (op.kind === 'attach' || op.kind === 'detach') {
        const group = op.groups.group;
        if (op.kind === 'attach') {
          const r = await tx.query("UPDATE face_group_person SET valid_to = NOW(), ended_by = $2, end_reason = 'undone' WHERE id = $1 AND valid_to IS NULL", [op.before.link_id, who.oid]);
          if (!(r.rowCount ?? 0)) refuse('CHANGED_SINCE', 'The link changed after this.');
        } else {
          if (await openLink(tx, group)) refuse('CHANGED_SINCE', 'This face was attached to a person since.');
          await openNewLink(tx, group, op.person_id!, who.oid, who.name, opId);
        }
        const undoId = await insertOp(tx, { kind: 'undo', status: 'applied', who, ofOp: opId, groups: [{ face_id: group, role: 'group' }] });
        await tx.query("UPDATE face_ops SET status = 'undone', undone_at = NOW(), undone_by = $2 WHERE id = $1", [opId, who.oid]);
        return { undoId, finished: true as const };
      }
      const undoId = await insertOp(tx, { kind: 'undo', status: 'applying', who, ofOp: opId, groups: touched.map((f) => ({ face_id: f, role: 'group' })) });
      return { undoId, finished: false as const };
    })
  );
  if (isOpFailure(started)) return started;
  if (started.finished) return { op_id: started.undoId, moved: 0, skipped: 0 };
  return continueUndo(d, started.undoId);
}

async function continueUndo(d: OpDeps, undoId: string): Promise<{ op_id: string; moved: number; skipped: number }> {
  const undo = (await loadOp(d.db, undoId))!;
  const orig = (await loadOp(d.db, undo.of_op!))!;
  if (undo.status === 'applied') return { op_id: undoId, moved: 0, skipped: Number(orig.before.skipped ?? 0) };
  const isMerge = orig.kind === 'merge';
  const hidden = isMerge ? orig.groups.from : orig.groups.new;
  const kept = isMerge ? orig.groups.into : orig.groups.from;
  // Detections go back where they came from. The ones that are gone since (their photo was purged) are skipped.
  const moved = await moveChunks(d.db, orig.detection_ids, isMerge ? kept : hidden, isMerge ? hidden : kept, 'undo');
  const skipped = orig.detection_ids.length - moved;
  await runInTransaction(d.db, async (tx) => {
    const fresh = await loadOp(tx, undoId);
    if (!fresh || fresh.status !== 'applying') return;
    if (isMerge) {
      await tx.query('UPDATE faces SET merged_into = NULL, retire_after = NULL, link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1', [hidden]);
      await tx.query('UPDATE faces SET link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1', [kept]);
      if (orig.before.opened_link_id) await closeLink(tx, orig.before.opened_link_id, undo.actor_oid, 'undone');
      if (orig.before.from_link_id) {
        const { rows } = await tx.query('SELECT person_id FROM face_group_person WHERE id = $1', [orig.before.from_link_id]);
        if (rows[0] && !(await openLink(tx, hidden))) await openNewLink(tx, hidden, rows[0].person_id, undo.actor_oid, undo.actor_name, undoId);
      }
    } else {
      // The new group goes into the 30 day window like a merged-away one, and the "not the same" pair is forgotten.
      await tx.query(`UPDATE faces SET merged_into = $2, retire_after = NOW() + INTERVAL '${UNDO_WINDOW_DAYS} days', link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1`, [hidden, kept]);
      await tx.query('UPDATE faces SET link_version = COALESCE(link_version, 0) + 1 WHERE face_id = $1', [kept]);
      await tx.query('DELETE FROM face_not_same WHERE op_id = $1', [orig.id]);
    }
    await tx.query("UPDATE face_ops SET status = 'undone', undone_at = NOW(), undone_by = $2, skipped = $3 WHERE id = $1", [orig.id, undo.actor_oid, skipped]);
    await tx.query("UPDATE face_ops SET status = 'applied', done_at = NOW(), skipped = $2 WHERE id = $1", [undoId, skipped]);
  });
  return { op_id: undoId, moved, skipped };
}

// ------------------------------------------------------------------------------------------------ confirm

/** A person looked at the faces that joined a named group and says they are right: pending becomes confirmed. Logged; not undoable, and it never blocks the undo of another change. */
export async function confirmPending(d: OpDeps, faceId: string, who: Who): Promise<{ op_id: string | null; confirmed: number } | OpFailure> {
  const started = await guarded(() =>
    runInTransaction(d.db, async (tx) => {
      await bump(tx, [faceId]);
      const { rows } = await tx.query("SELECT id FROM face_detections WHERE face_id = $1 AND review_state = 'pending' ORDER BY id LIMIT $2", [faceId, MAX_OP_DETECTIONS + 1]);
      if (rows.length > MAX_OP_DETECTIONS) refuse('TOO_BIG', 'Too many to confirm at once.');
      if (!rows.length) return null; // nothing waits: no op row
      return insertOp(tx, { kind: 'confirm', status: 'applying', who, detectionIds: rows.map((r) => r.id), groups: [{ face_id: faceId, role: 'group' }] });
    })
  );
  if (isOpFailure(started)) return started;
  if (!started) return { op_id: null, confirmed: 0 };
  return continueConfirm(d, started);
}

async function continueConfirm(d: OpDeps, opId: string): Promise<{ op_id: string; confirmed: number }> {
  const op = (await loadOp(d.db, opId))!;
  if (op.status === 'applied') return { op_id: opId, confirmed: op.detection_ids.length };
  let confirmed = 0;
  for (const part of chunks(op.detection_ids)) {
    confirmed += await runInTransaction(d.db, async (tx) => {
      const r = await tx.query(
        `UPDATE face_detections SET review_state = 'confirmed', assigned_at = NOW() WHERE review_state = 'pending' AND face_id = $1 AND id IN (${ph(part.length, 2)})`,
        [op.groups.group, ...part]
      );
      return r.rowCount ?? 0;
    });
  }
  await d.db.query("UPDATE face_ops SET status = 'applied', done_at = NOW() WHERE id = $1 AND status = 'applying'", [opId]);
  return { op_id: opId, confirmed };
}

// ------------------------------------------------------------------------------------------------ recovery and retention

/** Finishes ops that a crash left 'applying' (merge, split, undo). Returns how many it finished. Safe to run often. */
export async function recoverOps(d: OpDeps, olderThanMinutes = 10): Promise<number> {
  const { rows } = await d.db.query(`SELECT id, kind FROM face_ops WHERE status = 'applying' AND created_at < NOW() - ($1::int * INTERVAL '1 minute') ORDER BY created_at LIMIT 50`, [olderThanMinutes]);
  for (const r of rows) {
    if (r.kind === 'merge') await continueMerge(d, r.id);
    else if (r.kind === 'split') await continueSplit(d, r.id);
    else if (r.kind === 'undo') await continueUndo(d, r.id);
    else if (r.kind === 'confirm') await continueConfirm(d, r.id);
  }
  return rows.length;
}

/**
 * Ends the undo window for groups past retire_after: the ops that refer to them are marked final FIRST, then the crop goes,
 * then the row. Nothing is deleted while an op that is still undoable points at it. Returns how many groups it removed.
 */
export async function retireExpired(d: OpDeps, limit = 100): Promise<number> {
  // A group that still has a detection is not deleted (a scan or the race of review B2 put one there): it is left for a person to look at.
  const { rows } = await d.db.query(
    `SELECT f.face_id FROM faces f WHERE f.merged_into IS NOT NULL AND f.retire_after IS NOT NULL AND f.retire_after < NOW()
        AND NOT EXISTS (SELECT 1 FROM face_detections x WHERE x.face_id = f.face_id) ORDER BY f.retire_after LIMIT $1`,
    [limit]
  );
  for (const f of rows) {
    await d.db.query(
      `UPDATE face_ops SET final_at = NOW() WHERE final_at IS NULL AND kind IN ('merge', 'split') AND id IN (SELECT op_id FROM face_op_groups WHERE face_id = $1)`,
      [f.face_id]
    );
    await d.s3.send(new DeleteObjectCommand({ Bucket: d.bucket, Key: faceThumbKey(f.face_id) }));
    await d.db.query('DELETE FROM face_group_suggestion WHERE face_id = $1', [f.face_id]);
    await d.db.query('DELETE FROM face_not_same WHERE face_a = $1 OR face_b = $1', [f.face_id]);
    await d.db.query('DELETE FROM faces WHERE face_id = $1', [f.face_id]);
  }
  return rows.length;
}

/** The newest merge into this group that Undo could still reverse (used by the existing "undo last merge" button). */
export async function lastMergeInto(db: Pick<Db, 'query'>, keptId: string): Promise<{ id: string; merged_from: string; merged_by_name: string | null; merged_at: string; moved: number } | null> {
  const { rows } = await db.query(
    `SELECT o.id, o.actor_name, o.created_at, o.detection_ids, gf.face_id AS merged_from
       FROM face_ops o
       JOIN face_op_groups gi ON gi.op_id = o.id AND gi.role = 'into' AND gi.face_id = $1
       JOIN face_op_groups gf ON gf.op_id = o.id AND gf.role = 'from'
       JOIN faces f ON f.face_id = gf.face_id AND f.merged_into = $1 AND f.retire_after > NOW()
      WHERE o.kind = 'merge' AND o.status = 'applied' AND o.final_at IS NULL
      ORDER BY o.created_at DESC LIMIT 1`,
    [keptId]
  );
  const r = rows[0];
  return r ? { id: r.id, merged_from: r.merged_from, merged_by_name: r.actor_name, merged_at: r.created_at, moved: asList(r.detection_ids).length } : null;
}
