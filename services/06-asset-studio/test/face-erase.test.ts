// "Delete this person's face data" on a real in-memory database. Invented ids and fake Rekognition only.
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFaceGroupsRouter } from '../src/routes/face-groups';
import { attachPerson, mergeGroups, splitGroup } from '../src/face-ops';
import { erasePerson, finishErase, previewErase, startErase } from '../src/face-erase';
import { scanPhoto, faceThumbKey } from '../src/faces';
import { newFaceTestDb, type FaceTestDb } from './helpers/face-db';

jest.setTimeout(60_000);
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', name: 'Pat', roles };
    next();
  },
}));

const MGR = { 'x-test-roles': 'marketing_manager' };
const WHO = { oid: 'u1', name: 'Pat' };
const P1 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
const P2 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e62';
let db: FaceTestDb;
let rekDeleted: string[];
let s3Deleted: string[];
let failRek = false;
let unsuccessful: { FaceId: string; Reasons: string[] }[] = [];
let onDelete: (() => Promise<void>) | null = null;
const rekognition = {
  send: async (cmd: any) => {
    if (failRek) throw new Error('rek down');
    if (cmd.constructor.name === 'DeleteFacesCommand') {
      if (onDelete) {
        const f = onDelete;
        onDelete = null;
        await f();
      }
      const bad = unsuccessful.filter((u) => cmd.input.FaceIds.includes(u.FaceId));
      rekDeleted.push(...cmd.input.FaceIds.filter((id: string) => !bad.some((u) => u.FaceId === id)));
      return { UnsuccessfulFaceDeletions: bad };
    }
    return {};
  },
} as any;
let s3Versions: { Key: string; VersionId: string }[] = [];
let s3VersionDenied = false;
const s3 = { send: async (cmd: any) => (cmd.constructor.name === 'ListObjectVersionsCommand' ? (s3VersionDenied ? Promise.reject(Object.assign(new Error('no'), { name: 'AccessDenied' })) : { Versions: s3Versions.filter((v) => v.Key === cmd.input.Prefix) }) : cmd.constructor.name === 'DeleteObjectCommand' ? (cmd.input.VersionId ? void s3Deleted.push(`${cmd.input.Key}@${cmd.input.VersionId}`) : void s3Deleted.push(cmd.input.Key)) ?? {} : cmd.constructor.name === 'GetObjectCommand' ? { Body: { transformToByteArray: async () => new Uint8Array(await png()) } } : {}) } as any;
let pngBuf: Buffer | undefined;
const png = async () => (pngBuf ??= await (await import('sharp')).default({ create: { width: 400, height: 300, channels: 3, background: '#2a7' } }).jpeg().toBuffer());
const deps = () => ({ db, s3, rekognition, bucket: 'library', collection: 'faces-test' });
const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
const count = async (t: string) => Number((await q(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n);

async function group(photos: number): Promise<string> {
  const id = randomUUID();
  await q('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [id, faceThumbKey(id)]);
  for (let i = 0; i < photos; i++) {
    const a = randomUUID();
    await q("INSERT INTO media_assets (id, storage_key) VALUES ($1, 'k')", [a]);
    await q(`INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, $2, $3, '{"left":0.1,"top":0.1,"width":0.3,"height":0.3}')`, [id, a, `rek-${id.slice(0, 4)}-${i}`]);
    await q('INSERT INTO face_scans (asset_id, face_count, status) VALUES ($1, 1, $2)', [a, 'scanned']);
  }
  return id;
}
const app = () => {
  const a = express();
  a.use(express.json());
  a.use(createFaceGroupsRouter({ db, s3, rekognition, bucket: 'library', sign: async () => 'x', auth: { tenantId: 't', clientId: 'c' } } as any));
  return a;
};

beforeAll(async () => { db = await newFaceTestDb(); }, 60_000);
afterAll(() => db.end());
beforeEach(async () => {
  await db.reset();
  rekDeleted = [];
  s3Deleted = [];
  failRek = false;
  unsuccessful = [];
  onDelete = null;
  s3Versions = [];
});

describe('erase one person', () => {
  it('removes vectors, crops, detections, groups, every link of the person, suggestions that name them; keeps the photos, the scan marks, and other people', async () => {
    const [a, b, other] = [await group(2), await group(1), await group(2)];
    await attachPerson(deps(), a, P1, WHO);
    await attachPerson(deps(), b, P1, WHO);
    await attachPerson(deps(), other, P2, WHO);
    await q('INSERT INTO face_group_suggestion (face_id, person_id, score) VALUES ($1, $2, 88)', [other, P1]);
    const pv = await previewErase(db, [P1]);
    expect(pv).toEqual({ groups: 2, photos: 3, videos: 0, rek_faces: 3, mixed_groups: 0 });
    const r = await erasePerson(deps() as any, [P1], 2, WHO);
    expect(r).toEqual({ groups: 2, detections: 3, rek_faces: 3 });
    expect(rekDeleted).toHaveLength(3);
    expect(s3Deleted.sort()).toEqual([faceThumbKey(a), faceThumbKey(b)].sort());
    expect(await count('faces')).toBe(1);
    expect(await count('face_detections')).toBe(2);
    expect((await q('SELECT person_id FROM face_group_person')).rows).toEqual([{ person_id: P2 }]);
    expect(await count('face_group_suggestion')).toBe(0);
    expect(await count('face_scans')).toBe(5); // photos stay marked scanned: the faces do not come back
    expect(await count('media_assets')).toBe(5);
    expect((await q('SELECT groups, detections, rek_faces, requested_by FROM face_erasures')).rows).toEqual([{ groups: 2, detections: 3, rek_faces: 3, requested_by: 'u1' }]);
  });

  it('keeps only the shell of the log: no person, no detection ids, no before; the erase op itself is applied and empty', async () => {
    const a = await group(2);
    await attachPerson(deps(), a, P1, WHO);
    const other = await group(1);
    await mergeGroups(deps(), a, other, WHO);
    await erasePerson(deps() as any, [P1], 2, WHO);
    const rows = (await q('SELECT kind, status, person_id, detection_ids, before FROM face_ops ORDER BY created_at')).rows;
    expect(rows.map((r) => r.kind)).toEqual(['attach', 'merge', 'person_erase']);
    for (const r of rows) {
      expect(r.person_id).toBeNull();
      expect(r.detection_ids).toEqual([]);
      expect(r.before).toEqual({});
    }
    expect(rows[2].status).toBe('applied');
  });

  it('includes groups merged into the person\'s group (inside the undo window) and the person\'s merged-away ids', async () => {
    const [a, b] = [await group(1), await group(2)];
    await attachPerson(deps(), a, P1, WHO);
    await mergeGroups(deps(), a, b, WHO);
    const pv = await previewErase(db, [P1]);
    expect(pv.groups).toBe(2);
    expect(pv.photos).toBe(3);
    const c = await group(1);
    await attachPerson(deps(), c, P2, WHO); // P2 was merged into P1 in People: the screen passes both ids
    expect((await previewErase(db, [P1, P2])).groups).toBe(3);
  });

  it('refuses when a group was also attached to someone else (split first), and when the typed count is wrong', async () => {
    const a = await group(2);
    await attachPerson(deps(), a, P2, WHO);
    await q("UPDATE face_group_person SET valid_to = NOW(), end_reason = 'detached' WHERE face_id = $1", [a]);
    await attachPerson(deps(), a, P1, WHO);
    expect(await erasePerson(deps() as any, [P1], 1, WHO)).toMatchObject({ error: 'NOT_UNDOABLE' });
    const b = await group(1);
    await attachPerson(deps(), b, P1, WHO);
    expect(await erasePerson(deps() as any, [P1], 5, WHO)).toMatchObject({ error: 'NOT_UNDOABLE' }); // mixed wins
    expect(rekDeleted).toEqual([]);
    expect(await count('faces')).toBe(2);
  });

  it('refuses a wrong count with the real numbers, and a person with no face data', async () => {
    const a = await group(1);
    await attachPerson(deps(), a, P1, WHO);
    const wrong = await erasePerson(deps() as any, [P1], 9, WHO);
    expect(wrong).toMatchObject({ error: 'CHANGED_SINCE', preview: { groups: 1 } });
    expect(await erasePerson(deps() as any, [P2], 0, WHO)).toMatchObject({ error: 'NOT_FOUND' });
    expect(rekDeleted).toEqual([]);
  });

  it('a group of 3,001 detections goes (the 3,000-row limit)', async () => {
    const g = await group(1);
    await attachPerson(deps(), g, P1, WHO);
    for (let i = 0; i < 4; i++) await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) SELECT $1, gen_random_uuid(), 'big' || $2::text || n::text, '{}' FROM generate_series(1, $3::int) n", [g, String(i), i === 3 ? 751 : 750]);
    expect(await count('face_detections')).toBe(3002);
    const r: any = await erasePerson(deps() as any, [P1], 1, WHO);
    expect(r.detections).toBe(3002);
    expect(await count('face_detections')).toBe(0);
  });

  it('a crash after the op row is written (Rekognition down) leaves it applying with the data intact; running it again finishes', async () => {
    const a = await group(2);
    await attachPerson(deps(), a, P1, WHO);
    failRek = true;
    await expect(erasePerson(deps() as any, [P1], 1, WHO)).rejects.toThrow('rek down');
    const op = (await q("SELECT id, status FROM face_ops WHERE kind = 'person_erase'")).rows[0];
    expect(op.status).toBe('applying');
    expect(await count('face_detections')).toBe(2); // nothing deleted before Rekognition
    failRek = false;
    expect(await finishErase(deps() as any, op.id)).toMatchObject({ groups: 1, detections: 2 });
    expect(await count('faces')).toBe(0);
    expect(await finishErase(deps() as any, op.id)).toMatchObject({ groups: 0 }); // second run does nothing
    expect(await count('face_erasures')).toBe(1);
  });

  it('a later scan of an erased photo is left alone, so the faces do not come back', async () => {
    const a = await group(1);
    const asset = (await q('SELECT asset_id FROM face_detections WHERE face_id = $1', [a])).rows[0].asset_id;
    await attachPerson(deps(), a, P1, WHO);
    await erasePerson(deps() as any, [P1], 1, WHO);
    expect(await scanPhoto(deps() as any, { id: asset, storage_key: 'k' })).toMatchObject({ status: 'skipped', reason: 'already_scanned' });
  });
});

describe('what the review found (B1, M6, M7)', () => {
  it('a person two merges deep: with every id they were known by all groups go; with one hop the far group is left (so the screen follows the chain)', async () => {
    const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()]; // A merged into B, B merged into C
    const [ga, gb, gc] = [await group(1), await group(1), await group(1)];
    await attachPerson(deps(), ga, A, WHO);
    await attachPerson(deps(), gb, B, WHO);
    await attachPerson(deps(), gc, C, WHO);
    expect((await previewErase(db, [C, B])).groups).toBe(2); // one hop misses A's group
    expect((await previewErase(db, [C, B, A])).groups).toBe(3);
    expect(await erasePerson(deps() as any, [C, B, A], 3, WHO)).toMatchObject({ groups: 3 });
    expect(await count('faces')).toBe(0);
    expect(await count('face_group_person')).toBe(0);
  });

  it('DeleteFaces that reports an unsuccessful deletion stops the erase: rows and ledger stay, the op stays applying, and a retry finishes', async () => {
    const g = await group(2);
    await attachPerson(deps(), g, P1, WHO);
    const vec = (await q('SELECT rek_face_id FROM face_detections WHERE face_id = $1 ORDER BY rek_face_id', [g])).rows.map((r) => r.rek_face_id);
    for (const v of vec) await q('INSERT INTO face_vectors (rek_face_id, asset_id) VALUES ($1, gen_random_uuid())', [v]);
    unsuccessful = [{ FaceId: vec[0], Reasons: ['PROVISIONED_THROUGHPUT_EXCEEDED'] }];
    await expect(erasePerson(deps() as any, [P1], 1, WHO)).rejects.toThrow('could not delete');
    expect(await count('face_detections')).toBe(2); // nothing forgotten
    expect((await q("SELECT COUNT(*) AS n FROM face_vectors WHERE state = 'deleted'")).rows[0].n).toBe(0);
    const op = (await q("SELECT id, status FROM face_ops WHERE kind = 'person_erase'")).rows[0];
    expect(op.status).toBe('applying');
    unsuccessful = [{ FaceId: vec[0], Reasons: ['NOT_FOUND'] }]; // already gone is fine
    expect(await finishErase(deps() as any, op.id)).toMatchObject({ groups: 1, detections: 2 });
    expect(await count('face_detections')).toBe(0);
    expect((await q('SELECT status FROM face_ops WHERE id = $1', [op.id])).rows[0].status).toBe('applied');
  });

  it('is refused while a scan holds the lease on a photo in the groups, and an op that is already started waits', async () => {
    const g = await group(1);
    await attachPerson(deps(), g, P1, WHO);
    const asset = (await q('SELECT asset_id FROM face_detections WHERE face_id = $1', [g])).rows[0].asset_id;
    await q("UPDATE face_scans SET status = 'scanning', claimed_at = NOW() WHERE asset_id = $1", [asset]);
    expect(await erasePerson(deps() as any, [P1], 1, WHO)).toMatchObject({ error: 'BUSY' });
    expect(await count("face_ops WHERE kind = 'person_erase'")).toBe(0);
    await q("UPDATE face_scans SET status = 'scanned' WHERE asset_id = $1", [asset]);
    const s = await startErase(deps() as any, [P1], 1, WHO);
    await q("UPDATE face_scans SET status = 'scanning', claimed_at = NOW() WHERE asset_id = $1", [asset]);
    expect(await finishErase(deps() as any, (s as any).op_id)).toEqual({ groups: 0, detections: 0, rek_faces: 0 });
    expect(await count('face_detections')).toBe(1);
    await q("UPDATE face_scans SET status = 'scanned' WHERE asset_id = $1", [asset]);
    expect(await finishErase(deps() as any, (s as any).op_id)).toMatchObject({ groups: 1 });
  });

  it('a face that a scan adds to a group while the erase runs is removed too (second pass)', async () => {
    const g = await group(1);
    await attachPerson(deps(), g, P1, WHO);
    onDelete = async () => {
      await q("INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox) VALUES ($1, gen_random_uuid(), 'late-vector', '{}')", [g]);
    };
    expect(await erasePerson(deps() as any, [P1], 1, WHO)).toMatchObject({ groups: 1 });
    expect(await count('face_detections')).toBe(0);
    expect(rekDeleted).toContain('late-vector');
  });

  it('a person with more than 3,000 pairs and log rows on their groups is erased (statements stay under the row limit)', async () => {
    const g = await group(1);
    await attachPerson(deps(), g, P1, WHO);
    for (let i = 0; i < 2; i++) {
      await q("INSERT INTO face_not_same (face_a, face_b) SELECT $1, gen_random_uuid() FROM generate_series(1, 1600)", [g]);
      await q("WITH o AS (INSERT INTO face_ops (kind, status, actor_oid) SELECT 'attach', 'applied', 'x' FROM generate_series(1, 1500) RETURNING id) INSERT INTO face_op_groups (op_id, face_id, role) SELECT id, $1, 'group' FROM o", [g]);
    }
    expect(await count('face_not_same')).toBe(3200);
    expect(await erasePerson(deps() as any, [P1], 1, WHO)).toMatchObject({ groups: 1 });
    expect(await count('face_not_same')).toBe(0);
    expect((await q("SELECT COUNT(*) AS n FROM face_ops WHERE before <> '{}'::jsonb OR person_id IS NOT NULL")).rows[0].n).toBe(0);
  });

  it('removes every stored version of a crop, and carries on when the role may not list versions yet', async () => {
    const g = await group(1);
    await attachPerson(deps(), g, P1, WHO);
    s3Versions = [{ Key: faceThumbKey(g), VersionId: 'v1' }, { Key: faceThumbKey(g), VersionId: 'v2' }];
    await erasePerson(deps() as any, [P1], 1, WHO);
    expect(s3Deleted).toEqual(expect.arrayContaining([faceThumbKey(g), `${faceThumbKey(g)}@v1`, `${faceThumbKey(g)}@v2`]));
    s3Deleted = [];
    s3VersionDenied = true;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const h = await group(1);
    await attachPerson(deps(), h, P1, WHO);
    expect(await erasePerson(deps() as any, [P1], 1, WHO)).toMatchObject({ groups: 1 });
    expect(s3Deleted).toContain(faceThumbKey(h));
    s3VersionDenied = false;
  });

  it('a big erase is queued: 202 with the op id, the screen polls, and the queue worker finishes it', async () => {
    process.env.REKOGNITION_FACE_COLLECTION = 'faces-test';
    process.env.FACE_SCAN_QUEUE_URL = 'https://sqs/q';
    const g = await group(2);
    await attachPerson(deps(), g, P1, WHO);
    const sent: any[] = [];
    const a = express();
    a.use(express.json());
    a.use(createFaceGroupsRouter({ db, s3, rekognition, bucket: 'library', sqs: { send: async (c: any) => void sent.push(JSON.parse(c.input.MessageBody)) }, sign: async () => 'x', auth: { tenantId: 't', clientId: 'c' } } as any));
    const r = await request(a).post(`/face-people/${P1}/erase`).send({ confirm_groups: 1 }).set(MGR);
    expect(r.status).toBe(202);
    expect(r.body.data).toMatchObject({ status: 'applying', groups: 1 });
    expect(await count('face_detections')).toBe(2); // nothing deleted in the API request
    expect((await request(a).get(`/face-ops/${r.body.data.op_id}`).set(MGR)).body.data.status).toBe('applying');
    expect(sent).toEqual([{ erase_op: r.body.data.op_id }]);
    const { handleScanMessages } = await import('../src/face-scan-lambda');
    expect((await handleScanMessages(deps() as any, { Records: [{ messageId: 'm1', body: JSON.stringify(sent[0]) }] })).batchItemFailures).toEqual([]);
    expect((await request(a).get(`/face-ops/${r.body.data.op_id}`).set(MGR)).body.data.status).toBe('applied');
    expect(await count('face_detections')).toBe(0);
    delete process.env.FACE_SCAN_QUEUE_URL;
    delete process.env.REKOGNITION_FACE_COLLECTION;
  });
});

describe('video detections', () => {
  it('erase deletes the extra kept vectors of a video too, counts them, and Delete this face does the same', async () => {
    for (const mode of ['erase', 'deleteFace']) {
      await db.reset();
      rekDeleted = [];
      const g = await group(1);
      const asset = (await q('SELECT asset_id FROM face_detections WHERE face_id = $1', [g])).rows[0].asset_id;
      await q("UPDATE media_assets SET media_type = 'video' WHERE id = $1", [asset]);
      await q("UPDATE face_detections SET media_type = 'video', frame_ms = 3000, first_ms = 0, last_ms = 9000, frames_seen = 4, rek_extra = $2::jsonb WHERE face_id = $1", [g, JSON.stringify(['extra-1', 'extra-2'])]);
      await attachPerson(deps(), g, P1, WHO);
      if (mode === 'erase') {
        expect(await previewErase(db, [P1])).toMatchObject({ rek_faces: 3, videos: 1, photos: 0 });
        expect(await erasePerson(deps() as any, [P1], 1, WHO)).toMatchObject({ rek_faces: 3 });
      } else {
        const { deleteFace } = await import('../src/faces');
        expect(await deleteFace(deps() as any, g)).toBe(true);
      }
      expect(rekDeleted).toHaveLength(3);
      expect(rekDeleted).toEqual(expect.arrayContaining(['extra-1', 'extra-2']));
    }
  });
});

describe('the server follows People merges itself (review M-C)', () => {
  const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()];
  const idOf = (n: number) => `7a2b8c1e-5d4a-4e9b-9c7a-${String(n).padStart(12, '0')}`;
  const mail = (tree: Record<string, string[]>, calls: string[] = []) => async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    const all = tree[u.searchParams.get('merged_into')!] ?? [];
    const off = Number(u.searchParams.get('offset'));
    const lim = Number(u.searchParams.get('limit'));
    return { ok: true, status: 200, json: async () => ({ data: all.slice(off, off + lim).map((id) => ({ id })) }) };
  };
  const appWith = (fetchImpl: any) => {
    const a = express();
    a.use(express.json());
    a.use(createFaceGroupsRouter({ db, s3, rekognition, bucket: 'library', fetchImpl, sign: async () => 'x', auth: { tenantId: 't', clientId: 'c' } } as any));
    return a;
  };
  beforeEach(() => {
    process.env.MAIL_API_URL = 'https://api.test/mail/v1';
    process.env.REKOGNITION_FACE_COLLECTION = 'faces-test';
  });
  afterEach(() => {
    delete process.env.MAIL_API_URL;
    delete process.env.REKOGNITION_FACE_COLLECTION;
  });

  it('a caller that sends NO `also` still erases the whole chain: A into B into C', async () => {
    const [ga, gb, gc] = [await group(1), await group(1), await group(1)];
    await attachPerson(deps(), ga, A, WHO);
    await attachPerson(deps(), gb, B, WHO);
    await attachPerson(deps(), gc, C, WHO);
    const calls: string[] = [];
    const a = appWith(mail({ [C]: [B], [B]: [A] }, calls));
    expect((await request(a).get(`/face-people/${C}/erase-preview`).set(MGR)).body.data.groups).toBe(3);
    expect((await request(a).post(`/face-people/${C}/erase`).send({ confirm_groups: 2 }).set(MGR)).status).toBe(409); // the number the screen would show without the chain
    const done = await request(a).post(`/face-people/${C}/erase`).send({ confirm_groups: 3 }).set(MGR);
    expect(done.status).toBe(200);
    expect(await count('faces')).toBe(0);
    expect(await count('face_group_person')).toBe(0);
    expect(calls.some((u) => u.includes(`merged_into=${A}`))).toBe(true); // it followed B to A
  });

  it('a full page of 200 is never taken for the whole list: the next page is asked for', async () => {
    const kids = Array.from({ length: 201 }, (_, i) => idOf(1000 + i));
    const g = await group(1);
    await attachPerson(deps(), g, kids[200], WHO); // the 201st record, on page 2
    const calls: string[] = [];
    const a = appWith(mail({ [C]: kids }, calls));
    expect((await request(a).get(`/face-people/${C}/erase-preview`).set(MGR)).body.data.groups).toBe(1);
    expect(calls.filter((u) => u.includes(`merged_into=${C}`)).map((u) => new URL(u).searchParams.get('offset'))).toEqual(['0', '200']);
  });

  it('when People cannot be asked nothing is deleted; more than 500 merged ids is refused, not cut', async () => {
    const g = await group(1);
    await attachPerson(deps(), g, C, WHO);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const down = appWith(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    expect((await request(down).post(`/face-people/${C}/erase`).send({ confirm_groups: 1 }).set(MGR)).status).toBe(502);
    expect((await request(down).get(`/face-people/${C}/erase-preview`).set(MGR)).status).toBe(502);
    expect(await count('face_detections')).toBe(1);
    const many = Array.from({ length: 501 }, (_, i) => idOf(2000 + i));
    const big = appWith(mail({ [C]: many }));
    const r = await request(big).get(`/face-people/${C}/erase-preview`).set(MGR);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('TOO_BIG');
  });

  it('without MAIL_API_URL it uses what the screen sent (the check is off, as for attach)', async () => {
    delete process.env.MAIL_API_URL;
    const [gb, gc] = [await group(1), await group(1)];
    await attachPerson(deps(), gb, B, WHO);
    await attachPerson(deps(), gc, C, WHO);
    const a = appWith(async () => { throw new Error('must not call People'); });
    expect((await request(a).get(`/face-people/${C}/erase-preview?also=${B}`).set(MGR)).body.data.groups).toBe(2);
    expect((await request(a).get(`/face-people/${C}/erase-preview`).set(MGR)).body.data.groups).toBe(1);
  });
});

describe('erase routes', () => {
  it('preview, wrong count, then the delete; the log carries counts only', async () => {
    const a = await group(2);
    await attachPerson(deps(), a, P1, WHO);
    process.env.REKOGNITION_FACE_COLLECTION = 'faces-test';
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const pv = await request(app()).get(`/face-people/${P1}/erase-preview`).set(MGR);
    expect(pv.body.data).toMatchObject({ groups: 1, photos: 2, mixed_groups: 0 });
    expect((await request(app()).post(`/face-people/${P1}/erase`).send({ confirm_groups: 3 }).set(MGR)).status).toBe(409);
    expect((await request(app()).post(`/face-people/${P1}/erase`).send({}).set(MGR)).status).toBe(400);
    const done = await request(app()).post(`/face-people/${P1}/erase`).send({ confirm_groups: 1 }).set(MGR);
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ status: 'applied', groups: 1, detections: 2, rek_faces: 2 });
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain(P1);
    expect(logged).not.toContain(a);
    log.mockRestore();
    delete process.env.REKOGNITION_FACE_COLLECTION;
  });

  it('is closed to non-staff, answers preflight, and rejects bad ids', async () => {
    expect((await request(app()).post(`/face-people/${P1}/erase`).send({ confirm_groups: 1 }).set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
    expect((await request(app()).options(`/face-people/${P1}/erase`).set('Origin', 'https://x').set('Access-Control-Request-Method', 'POST')).status).toBe(204);
    expect((await request(app()).options(`/face-people/${P1}/erase-preview`)).status).toBe(204);
    expect((await request(app()).get('/face-people/nope/erase-preview').set(MGR)).status).toBe(400);
    expect((await request(app()).get(`/face-people/${P1}/erase-preview?also=nope`).set(MGR)).status).toBe(400);
  });
});
