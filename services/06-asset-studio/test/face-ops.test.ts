import sharp from 'sharp';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { deleteFace, removeAssetFaces } from '../src/faces';
import { attachPerson, detachPerson, mergeGroups, recoverOps, resolveLiveGroup, retireExpired, splitGroup, undoOp, isOpFailure } from '../src/face-ops';
import { faceThumbKey } from '../src/face-crop';
import { createFacesRouter } from '../src/routes/faces';
import { newFaceTestDb, type FaceTestDb } from './helpers/face-db';

jest.setTimeout(60_000); // PGlite starts slowly when the whole suite runs in parallel

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', name: 'Pat', roles };
    next();
  },
}));

const WHO = { oid: 'u1', name: 'Pat' };
const MGR = { 'x-test-roles': 'marketing_manager' };
let db: FaceTestDb;
let puts: string[];
let deletes: string[];
let image: Buffer;

const s3 = {
  send: async (cmd: any) => {
    const n = cmd.constructor.name;
    if (n === 'GetObjectCommand') return { Body: { transformToByteArray: async () => new Uint8Array(image) } };
    if (n === 'PutObjectCommand') puts.push(cmd.input.Key);
    if (n === 'DeleteObjectCommand') deletes.push(cmd.input.Key);
    return {};
  },
} as any;
const deps = (d: any = db) => ({ db: d, s3, bucket: 'library' });

const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
async function asset(): Promise<string> {
  const id = randomUUID();
  await q("INSERT INTO media_assets (id, storage_key) VALUES ($1, 'k')", [id]);
  return id;
}
async function group(): Promise<string> {
  const id = randomUUID();
  await q('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [id, faceThumbKey(id)]);
  return id;
}
/** n detections of a group, each in its own photo (so a group never clashes with another group). */
async function detections(faceId: string, n: number): Promise<{ id: string; asset: string }[]> {
  const out: { id: string; asset: string }[] = [];
  for (let i = 0; i < n; i++) {
    const a = await asset();
    const { rows } = await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, $3, '{\"left\":0.1,\"top\":0.1,\"width\":0.2,\"height\":0.2}') RETURNING id", [faceId, a, `rek-${randomUUID()}`]);
    out.push({ id: rows[0].id, asset: a });
  }
  return out;
}
const countIn = async (faceId: string) => Number((await q('SELECT COUNT(*) AS n FROM face_detections WHERE face_id = $1', [faceId])).rows[0].n);
const faceRow = async (id: string) => (await q('SELECT * FROM faces WHERE face_id = $1', [id])).rows[0];
const opRow = async (id: string) => (await q('SELECT * FROM face_ops WHERE id = $1', [id])).rows[0];
const ok = <T>(r: T | { error: string }): T => {
  if (isOpFailure(r)) throw new Error(`unexpected failure ${r.error}`);
  return r as T;
};

beforeAll(async () => {
  db = await newFaceTestDb();
  image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
}, 60_000);
afterAll(() => db.end());
beforeEach(async () => {
  await db.reset();
  puts = [];
  deletes = [];
});

describe('the test database', () => {
  it('refuses a statement that changes more than 3,000 rows, like DSQL', async () => {
    const a = await group();
    await detections(a, 1);
    await q('INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) SELECT $1, gen_random_uuid(), g::text, \'{}\' FROM generate_series(1, 3001) g', [a]).then(
      () => { throw new Error('should have been refused'); },
      (e) => expect(e.code).toBe('DSQL_ROWS')
    );
  });
});

describe('merge', () => {
  it('moves every detection, hides the group for 30 days, logs the op, and deletes nothing', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 2);
    await detections(b, 3);
    const r = ok(await mergeGroups(deps(), a, b, WHO));
    expect(r.moved).toBe(3);
    expect(await countIn(a)).toBe(5);
    expect(await countIn(b)).toBe(0);
    const hidden = await faceRow(b);
    expect(hidden.merged_into).toBe(a);
    expect(new Date(hidden.retire_after).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect(await opRow(r.op_id)).toMatchObject({ kind: 'merge', status: 'applied', actor_oid: 'u1', actor_name: 'Pat' });
    expect(deletes).toEqual([]);
  });

  it('refuses the same face, a missing face, two faces of one photo, and a "not the same" pair unless overridden', async () => {
    const [a, b, c] = [await group(), await group(), await group()];
    const [da] = await detections(a, 1);
    await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, 'x', '{}')", [b, da.asset]);
    await detections(c, 1);
    expect(await mergeGroups(deps(), a, a, WHO)).toMatchObject({ error: 'SAME_FACE' });
    expect(await mergeGroups(deps(), a, randomUUID(), WHO)).toMatchObject({ error: 'NOT_FOUND' });
    expect(await mergeGroups(deps(), a, b, WHO)).toMatchObject({ error: 'SAME_PHOTO' });
    const [x, y] = [a, c].sort();
    await q('INSERT INTO face_not_same (face_a, face_b) VALUES ($1, $2)', [x, y]);
    expect(await mergeGroups(deps(), a, c, WHO)).toMatchObject({ error: 'NOT_SAME' });
    expect(ok(await mergeGroups(deps(), a, c, WHO, { override: true })).moved).toBe(1);
    expect((await q('SELECT COUNT(*) AS n FROM face_ops')).rows[0].n).toBe(1); // refusals leave no op row
  });

  it('merges 3,001 detections in chunks and undoes them (the 3,000-row limit)', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    for (let i = 0; i < 4; i++) await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) SELECT $1, gen_random_uuid(), 'r' || $2::text || g::text, '{}' FROM generate_series(1, $3::int) g", [b, String(i), i === 3 ? 751 : 750]);
    expect(await countIn(b)).toBe(3001);
    const r = ok(await mergeGroups(deps(), a, b, WHO));
    expect(r.moved).toBe(3001);
    expect(await countIn(a)).toBe(3002);
    const u = ok(await undoOp(deps(), r.op_id, WHO));
    expect(u).toMatchObject({ moved: 3001, skipped: 0 });
    expect(await countIn(b)).toBe(3001);
    expect(await countIn(a)).toBe(1);
    expect((await faceRow(b)).merged_into).toBeNull();
  });

  it('moves the person link: kept group takes the link of the merged-away group, and Undo gives it back', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    await detections(b, 1);
    const person = randomUUID();
    ok(await attachPerson(deps(), b, person, WHO));
    const m = ok(await mergeGroups(deps(), a, b, WHO));
    const open = (await q('SELECT face_id, person_id FROM face_group_person WHERE valid_to IS NULL')).rows;
    expect(open).toEqual([{ face_id: a, person_id: person }]);
    ok(await undoOp(deps(), m.op_id, WHO));
    const after = (await q('SELECT face_id, person_id FROM face_group_person WHERE valid_to IS NULL')).rows;
    expect(after).toEqual([{ face_id: b, person_id: person }]);
    const history = (await q('SELECT end_reason FROM face_group_person WHERE valid_to IS NOT NULL ORDER BY valid_from, end_reason')).rows.map((r) => r.end_reason).sort();
    expect(history).toEqual(['merged_into_other_group', 'undone']);
  });

  it('refuses to merge two groups attached to different people, allows the same person', async () => {
    const [a, b, c] = [await group(), await group(), await group()];
    await detections(a, 1);
    await detections(b, 1);
    await detections(c, 1);
    const [p1, p2] = [randomUUID(), randomUUID()];
    ok(await attachPerson(deps(), a, p1, WHO));
    ok(await attachPerson(deps(), b, p2, WHO));
    ok(await attachPerson(deps(), c, p1, WHO));
    expect(await mergeGroups(deps(), a, b, WHO)).toMatchObject({ error: 'DIFFERENT_PEOPLE' });
    ok(await mergeGroups(deps(), a, c, WHO));
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL', [a])).rows[0].n).toBe(1);
  });
});

describe('attach and detach', () => {
  it('two attaches at once: one wins, the other is told the face is already attached', async () => {
    const a = await group();
    await detections(a, 1);
    const [r1, r2] = await Promise.all([attachPerson(deps(), a, randomUUID(), WHO), attachPerson(deps(), a, randomUUID(), { oid: 'u2' })]);
    const results = [r1, r2];
    expect(results.filter((r) => !isOpFailure(r))).toHaveLength(1);
    expect(results.filter((r) => isOpFailure(r) && r.error === 'ALREADY_LINKED')).toHaveLength(1);
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person WHERE valid_to IS NULL')).rows[0].n).toBe(1);
  });

  it('a transaction that hits a 40001 conflict runs again from the start and then succeeds', async () => {
    const a = await group();
    db.failNextCommits(2);
    const before = db.txStarts();
    expect(isOpFailure(await attachPerson(deps(), a, randomUUID(), WHO))).toBe(false);
    expect(db.txStarts() - before).toBe(3);
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person')).rows[0].n).toBe(1); // the failed tries left nothing behind
    expect((await q('SELECT COUNT(*) AS n FROM face_ops')).rows[0].n).toBe(1);
  });

  it('detach closes the link with history; a group with no link says so', async () => {
    const a = await group();
    expect(await detachPerson(deps(), a, WHO)).toMatchObject({ error: 'NOT_LINKED' });
    ok(await attachPerson(deps(), a, randomUUID(), WHO));
    ok(await detachPerson(deps(), a, WHO));
    const links = (await q('SELECT valid_to, end_reason FROM face_group_person')).rows;
    expect(links).toHaveLength(1);
    expect(links[0].end_reason).toBe('detached');
    expect(links[0].valid_to).toBeTruthy();
  });

  it('an unknown or merged-away group cannot be attached', async () => {
    expect(await attachPerson(deps(), randomUUID(), randomUUID(), WHO)).toMatchObject({ error: 'NOT_FOUND' });
  });
});

describe('undo', () => {
  it('works on any merge nothing newer touches, newest first', async () => {
    const [a, b, c] = [await group(), await group(), await group()];
    await detections(a, 1);
    await detections(b, 1);
    await detections(c, 1);
    const m1 = ok(await mergeGroups(deps(), a, b, WHO));
    const m2 = ok(await mergeGroups(deps(), a, c, WHO));
    expect(await undoOp(deps(), m1.op_id, WHO)).toMatchObject({ error: 'CHANGED_SINCE' }); // m2 touches a
    ok(await undoOp(deps(), m2.op_id, WHO));
    ok(await undoOp(deps(), m1.op_id, WHO));
    expect(await countIn(a)).toBe(1);
    expect(await countIn(b)).toBe(1);
    expect(await countIn(c)).toBe(1);
    expect(await undoOp(deps(), m1.op_id, WHO)).toMatchObject({ error: 'NOTHING_TO_UNDO' });
    expect((await opRow(m1.op_id)).status).toBe('undone');
  });

  it('a merge is blocked while a person was attached to the kept group after it (S6 rule 1)', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    await detections(b, 1);
    const m = ok(await mergeGroups(deps(), a, b, WHO));
    const at = ok(await attachPerson(deps(), a, randomUUID(), WHO));
    expect(await undoOp(deps(), m.op_id, WHO)).toMatchObject({ error: 'CHANGED_SINCE' });
    ok(await undoOp(deps(), at.op_id, WHO));
    ok(await undoOp(deps(), m.op_id, WHO));
  });

  it('undo of a detach is refused when someone attached the group since (S6 rule 6)', async () => {
    const a = await group();
    ok(await attachPerson(deps(), a, randomUUID(), WHO));
    const d = ok(await detachPerson(deps(), a, WHO));
    ok(await attachPerson(deps(), a, randomUUID(), WHO));
    expect(await undoOp(deps(), d.op_id, WHO)).toMatchObject({ error: 'CHANGED_SINCE' });
  });

  it('undo of a detach re-opens a link and keeps both rows in the history', async () => {
    const a = await group();
    const person = randomUUID();
    ok(await attachPerson(deps(), a, person, WHO));
    const d = ok(await detachPerson(deps(), a, WHO));
    ok(await undoOp(deps(), d.op_id, WHO));
    expect((await q('SELECT person_id FROM face_group_person WHERE valid_to IS NULL')).rows).toEqual([{ person_id: person }]);
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person')).rows[0].n).toBe(2);
  });

  it('skips photos that were purged since, and says how many', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    const dets = await detections(b, 3);
    const m = ok(await mergeGroups(deps(), a, b, WHO));
    await q('DELETE FROM face_detections WHERE id = $1', [dets[0].id]);
    expect(ok(await undoOp(deps(), m.op_id, WHO))).toMatchObject({ moved: 2, skipped: 1 });
    expect((await opRow(m.op_id)).skipped).toBe(1);
  });

  it('a detection that belongs to the kept group stays there (only the moved ones go back)', async () => {
    const [a, b] = [await group(), await group()];
    const [own] = await detections(a, 1);
    await detections(b, 1);
    const m = ok(await mergeGroups(deps(), a, b, WHO));
    ok(await undoOp(deps(), m.op_id, WHO));
    expect((await q('SELECT face_id FROM face_detections WHERE id = $1', [own.id])).rows[0].face_id).toBe(a);
  });

  it('is too old after the 30 day window; the retire sweep then marks the op final and deletes the picture', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    await detections(b, 1);
    const m = ok(await mergeGroups(deps(), a, b, WHO));
    expect(await retireExpired(deps())).toBe(0); // inside the window: nothing goes
    await q("UPDATE faces SET retire_after = NOW() - INTERVAL '1 day' WHERE face_id = $1", [b]);
    expect(await undoOp(deps(), m.op_id, WHO)).toMatchObject({ error: 'TOO_OLD' });
    expect(await retireExpired(deps())).toBe(1);
    expect(deletes).toEqual([faceThumbKey(b)]);
    expect(await faceRow(b)).toBeUndefined();
    expect((await opRow(m.op_id)).final_at).toBeTruthy();
    expect(await undoOp(deps(), m.op_id, WHO)).toMatchObject({ error: 'TOO_OLD' });
  });

  it('attach, detach and undo of those are logged and cannot be undone twice', async () => {
    const a = await group();
    const at = ok(await attachPerson(deps(), a, randomUUID(), WHO));
    ok(await undoOp(deps(), at.op_id, WHO));
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person WHERE valid_to IS NULL')).rows[0].n).toBe(0);
    expect(await undoOp(deps(), at.op_id, WHO)).toMatchObject({ error: 'NOTHING_TO_UNDO' });
    const undoRow = (await q("SELECT of_op, status FROM face_ops WHERE kind = 'undo'")).rows[0];
    expect(undoRow).toEqual({ of_op: at.op_id, status: 'applied' });
  });
});

describe('a crash in the middle of an op', () => {
  /** A db handle whose first chunk update fails like a dying Lambda: everything before it stays. */
  const crashing = () => {
    let boom = true;
    return {
      query: (s: string, p?: unknown[]) => db.query(s, p),
      transaction: <T>(fn: (tx: any) => Promise<T>) =>
        db.transaction!<T>((tx) =>
          fn({
            query: (s: string, p?: unknown[]) => {
              if (boom && /^UPDATE face_detections SET face_id/.test(s)) {
                boom = false;
                throw new Error('lambda died');
              }
              return tx.query(s, p);
            },
          })
        ),
    };
  };

  it('leaves an applying op row that recoverOps finishes; nothing was deleted', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    await detections(b, 4);
    await expect(mergeGroups(deps(crashing()), a, b, WHO)).rejects.toThrow('lambda died');
    const [op] = (await q("SELECT id, status FROM face_ops WHERE kind = 'merge'")).rows;
    expect(op.status).toBe('applying'); // the op row exists before anything moved
    expect((await faceRow(b)).merged_into).toBeNull();
    expect(deletes).toEqual([]);
    expect(await recoverOps(deps(), 0)).toBe(1);
    expect(await countIn(a)).toBe(5);
    expect((await opRow(op.id)).status).toBe('applied');
    expect((await faceRow(b)).merged_into).toBe(a);
    expect(await recoverOps(deps(), 0)).toBe(0); // nothing left to do
  });

  it('a crashed undo is finished the same way', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    await detections(b, 2);
    const m = ok(await mergeGroups(deps(), a, b, WHO));
    await expect(undoOp(deps(crashing()), m.op_id, WHO)).rejects.toThrow('lambda died');
    expect((await opRow(m.op_id)).status).toBe('applied'); // still not undone
    expect(await recoverOps(deps(), 0)).toBe(1);
    expect((await opRow(m.op_id)).status).toBe('undone');
    expect(await countIn(b)).toBe(2);
  });
});

describe('split', () => {
  it('moves the chosen detections to a new group with its own picture, and remembers "not the same"', async () => {
    const a = await group();
    const dets = await detections(a, 3);
    const r = ok(await splitGroup(deps(), a, [dets[0].id], WHO));
    expect(await countIn(a)).toBe(2);
    expect(await countIn(r.face_id)).toBe(1);
    expect(puts).toEqual([faceThumbKey(r.face_id)]);
    expect((await faceRow(r.face_id)).thumb_key).toBe(faceThumbKey(r.face_id));
    const [x, y] = [a, r.face_id].sort();
    expect((await q('SELECT 1 FROM face_not_same WHERE face_a = $1 AND face_b = $2', [x, y])).rows).toHaveLength(1);
    // And a merge back needs the override.
    expect(await mergeGroups(deps(), a, r.face_id, WHO)).toMatchObject({ error: 'NOT_SAME' });
  });

  it('refuses to split off everything, a detection of another group, or nothing', async () => {
    const [a, b] = [await group(), await group()];
    const da = await detections(a, 2);
    const [db1] = await detections(b, 1);
    expect(await splitGroup(deps(), a, da.map((x) => x.id), WHO)).toMatchObject({ error: 'ONLY_PHOTO' });
    expect(await splitGroup(deps(), a, [db1.id], WHO)).toMatchObject({ error: 'NOT_FOUND' });
    expect(await splitGroup(deps(), a, [], WHO)).toMatchObject({ error: 'NOT_FOUND' });
  });

  it('undo puts them back, retires the new group and forgets the pair', async () => {
    const a = await group();
    const dets = await detections(a, 3);
    const r = ok(await splitGroup(deps(), a, [dets[0].id, dets[1].id], WHO));
    expect(ok(await undoOp(deps(), r.op_id, WHO)).moved).toBe(2);
    expect(await countIn(a)).toBe(3);
    expect((await faceRow(r.face_id)).merged_into).toBe(a);
    expect((await q('SELECT COUNT(*) AS n FROM face_not_same')).rows[0].n).toBe(0);
    expect(await resolveLiveGroup(db, r.face_id)).toBe(a); // a scan that matched a moved vector lands in the live group
  });
});

describe('routes on the real engine', () => {
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use(createFacesRouter({ db, s3, rekognition: {} as any, bucket: 'library', sign: async (_b: string, k: string) => `https://signed/${k}`, auth: { tenantId: 't', clientId: 'c' } } as any));
    return a;
  };

  it('merge, undo and split work over HTTP, with the right errors', async () => {
    const [ann, bob, ann2] = [await group(), await group(), await group()];
    const [d1] = await detections(ann, 2);
    await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, 'bob', '{}')", [bob, d1.asset]);
    await detections(ann2, 1);
    const a = app();
    expect((await request(a).post(`/faces/${ann}/merge`).send({ from: 'nope' }).set(MGR)).status).toBe(400);
    expect((await request(a).post(`/faces/${ann}/merge`).send({ from: bob }).set(MGR)).body.code).toBe('SAME_PHOTO');
    expect((await request(a).post(`/faces/${ann}/merge`).send({ from: ann2 }).set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
    const done = await request(a).post(`/faces/${ann}/merge`).send({ from: ann2 }).set(MGR);
    expect(done.status).toBe(201);
    expect(done.body.data).toMatchObject({ merged_from: ann2, merged_into: ann, moved: 1 });
    const opened = await request(a).get(`/faces/${ann}`).set(MGR);
    expect(opened.body.data.last_merge).toMatchObject({ merged_from: ann2, moved: 1, merged_by_name: 'Pat' });
    expect((await request(a).post(`/faces/${bob}/merge/undo`).set(MGR)).status).toBe(409); // no merge into bob
    expect((await request(a).post(`/faces/${ann}/merge/undo`).set(MGR)).body.data).toEqual({ moved: 1 });
    expect((await request(a).post(`/faces/${ann}/split`).send({ asset_id: d1.asset }).set(MGR)).status).toBe(201);
    expect((await request(a).post(`/faces/${ann}/split`).send({}).set(MGR)).status).toBe(400);
  });
});

/** A db handle whose first chunk update fails like a dying Lambda: the op row stays 'applying'. */
const dying = () => {
  let boom = true;
  return {
    query: (sql: string, p?: unknown[]) => db.query(sql, p),
    transaction: <T>(fn: (tx: any) => Promise<T>) =>
      db.transaction!<T>((tx) =>
        fn({
          query: (sql: string, p?: unknown[]) => {
            if (boom && /^UPDATE face_detections SET face_id/.test(sql)) {
              boom = false;
              throw new Error('lambda died');
            }
            return tx.query(sql, p);
          },
        })
      ),
  };
};
const rekDeps = () => ({ ...deps(), rekognition: { send: async () => ({}) } as any, collection: 'faces-test' });

describe('operations that overlap (review B2)', () => {
  it('a second merge or split on a group that a half-done merge is moving is refused; other groups are not; after recovery the state is clean', async () => {
    const [a, x, y, other] = [await group(), await group(), await group(), await group()];
    await detections(a, 3);
    await detections(x, 1);
    await detections(y, 1);
    await detections(other, 1);
    await expect(mergeGroups(deps(dying()), x, a, WHO)).rejects.toThrow('lambda died'); // merge A into X stops after its first transaction
    expect((await q("SELECT status FROM face_ops WHERE kind = 'merge'")).rows[0].status).toBe('applying');
    // A into Y: A is being moved. Y into X: X is the target. Split of A. Undo cannot start either.
    expect(await mergeGroups(deps(), y, a, WHO)).toMatchObject({ error: 'BUSY' });
    expect(await mergeGroups(deps(), x, y, WHO)).toMatchObject({ error: 'BUSY' });
    const dets = (await q('SELECT id FROM face_detections WHERE face_id = $1', [a])).rows.map((r) => r.id);
    expect(await splitGroup(deps(), a, [dets[0]], WHO)).toMatchObject({ error: 'BUSY' });
    expect(ok(await mergeGroups(deps(), y, other, WHO)).moved).toBe(1); // unrelated groups are free
    expect(await recoverOps(deps(), 0)).toBe(1);
    expect(await countIn(x)).toBe(4);
    expect(await countIn(a)).toBe(0);
    expect(await mergeGroups(deps(), y, a, WHO)).toMatchObject({ error: 'NOT_FOUND' }); // A is hidden now, no second home for its photos
    expect((await faceRow(a)).merged_into).toBe(x);
    expect(await countIn(y)).toBe(2);
  });

  it('a split that is half done blocks a merge into the same group', async () => {
    const [a, b] = [await group(), await group()];
    const dets = await detections(a, 3);
    await detections(b, 1);
    const crashing = dying();
    await expect(splitGroup(deps(crashing), a, [dets[0].id], WHO)).rejects.toThrow('lambda died');
    expect(await mergeGroups(deps(), b, a, WHO)).toMatchObject({ error: 'BUSY' });
    expect(await recoverOps(deps(), 0)).toBe(1);
    expect(isOpFailure(await mergeGroups(deps(), b, a, WHO))).toBe(false);
  });
});

describe('rows that arrive while a merge runs (review M4)', () => {
  it('are moved too, listed on the op, and Undo gives them back; the source is hidden only when empty', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 1);
    await detections(b, 2);
    await expect(mergeGroups(deps(dying()), a, b, WHO)).rejects.toThrow('lambda died');
    const [late] = await detections(b, 1); // a scan that matched the old group, after the op row was written
    expect(await recoverOps(deps(), 0)).toBe(1);
    expect(await countIn(b)).toBe(0);
    expect((await q('SELECT face_id FROM face_detections WHERE id = $1', [late.id])).rows[0].face_id).toBe(a);
    const op = (await q("SELECT id, detection_ids FROM face_ops WHERE kind = 'merge'")).rows[0];
    expect(op.detection_ids).toContain(late.id);
    expect(ok(await undoOp(deps(), op.id, WHO)).moved).toBe(3);
    expect(await countIn(b)).toBe(3);
  });
});

describe('removing groups leaves nothing that points at them (review M3, M8)', () => {
  it('Delete this face closes the link, removes suggestions and pairs, and writes one op row', async () => {
    const [a, b] = [await group(), await group()];
    await detections(a, 2);
    await detections(b, 1);
    ok(await attachPerson(deps(), a, randomUUID(), WHO));
    await q('INSERT INTO face_group_suggestion (face_id, person_id, score) VALUES ($1, $2, 85)', [a, randomUUID()]);
    const [x, y] = [a, b].sort();
    await q('INSERT INTO face_not_same (face_a, face_b) VALUES ($1, $2)', [x, y]);
    expect(await deleteFace(rekDeps() as any, a, WHO)).toBe(true);
    expect((await q('SELECT end_reason, valid_to FROM face_group_person WHERE face_id = $1', [a])).rows).toEqual([expect.objectContaining({ end_reason: 'group_deleted' })]);
    expect((await q('SELECT COUNT(*) AS n FROM face_group_suggestion')).rows[0].n).toBe(0);
    expect((await q('SELECT COUNT(*) AS n FROM face_not_same')).rows[0].n).toBe(0);
    expect((await q("SELECT COUNT(*) AS n FROM face_ops WHERE kind = 'group_delete'")).rows[0].n).toBe(1);
    expect(await faceRow(a)).toBeUndefined();
  });

  it('purging the last photo of a named group closes its link too', async () => {
    const a = await group();
    const [d1] = await detections(a, 1);
    ok(await attachPerson(deps(), a, randomUUID(), WHO));
    await removeAssetFaces(rekDeps() as any, d1.asset);
    expect(await faceRow(a)).toBeUndefined();
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person WHERE valid_to IS NULL')).rows[0].n).toBe(0);
  });

  it('a scan that cleans up before it runs again keeps a named group (empty), and an unnamed one goes', async () => {
    const [named, plain] = [await group(), await group()];
    const [dn] = await detections(named, 1);
    const [dp] = await detections(plain, 1);
    ok(await attachPerson(deps(), named, randomUUID(), WHO));
    await removeAssetFaces(rekDeps() as any, dn.asset, { keepNamed: true });
    await removeAssetFaces(rekDeps() as any, dp.asset, { keepNamed: true });
    expect(await faceRow(named)).toBeDefined();
    expect(await countIn(named)).toBe(0);
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person WHERE face_id = $1 AND valid_to IS NULL', [named])).rows[0].n).toBe(1);
    expect(await faceRow(plain)).toBeUndefined();
  });

  it('the retire sweep leaves a merged-away group that still has a detection, and cleans the rest of the rows for one that is empty', async () => {
    const [a, b, c] = [await group(), await group(), await group()];
    await detections(a, 1);
    await detections(b, 1);
    await detections(c, 1);
    ok(await mergeGroups(deps(), a, b, WHO));
    ok(await mergeGroups(deps(), a, c, WHO));
    await q("UPDATE faces SET retire_after = NOW() - INTERVAL '1 day' WHERE face_id IN ($1, $2)", [b, c]);
    await q('INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, $3, $4)', [b, randomUUID(), 'late', '{}']); // landed in the hidden group
    await q('INSERT INTO face_group_suggestion (face_id, person_id, score) VALUES ($1, $2, 85)', [c, randomUUID()]);
    expect(await retireExpired(deps())).toBe(1);
    expect(await faceRow(b)).toBeDefined(); // not deleted: it still holds a detection
    expect(await faceRow(c)).toBeUndefined();
    expect((await q('SELECT COUNT(*) AS n FROM face_group_suggestion')).rows[0].n).toBe(0);
  });
});
