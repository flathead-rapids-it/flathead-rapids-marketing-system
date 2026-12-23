// "Delete this person's face data" on a real in-memory database. Invented ids and fake Rekognition only.
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFaceGroupsRouter } from '../src/routes/face-groups';
import { attachPerson, mergeGroups, splitGroup } from '../src/face-ops';
import { erasePerson, finishErase, previewErase } from '../src/face-erase';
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
const rekognition = {
  send: async (cmd: any) => {
    if (failRek) throw new Error('rek down');
    if (cmd.constructor.name === 'DeleteFacesCommand') rekDeleted.push(...cmd.input.FaceIds);
    return {};
  },
} as any;
const s3 = { send: async (cmd: any) => (cmd.constructor.name === 'DeleteObjectCommand' ? void s3Deleted.push(cmd.input.Key) ?? {} : cmd.constructor.name === 'GetObjectCommand' ? { Body: { transformToByteArray: async () => new Uint8Array(await png()) } } : {}) } as any;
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
    expect(done.body.data).toEqual({ groups: 1, detections: 2, rek_faces: 2 });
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
