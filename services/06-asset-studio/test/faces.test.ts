import sharp from 'sharp';
import express from 'express';
import request from 'supertest';
import { scanPhoto, deleteFace, removeAssetFaces, thumbBox, faceThumbKey, mergeFaces, undoMerge, splitFace, MATCH_THRESHOLD } from '../src/faces';
import { handleCatalogCreated, handleCatalogPurged } from '../src/events';
import { createFacesRouter } from '../src/routes/faces';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_cfg: unknown, role?: string) => (req: any, res: any, next: any) => {
    const roles = String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean);
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN' });
    req.user = { oid: 'u1', roles };
    next();
  },
}));

const A1 = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e01';
const A2 = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e02';
const MGR = { 'x-test-roles': 'marketing_manager' };
const box = (l: number) => ({ Left: l, Top: 0.2, Width: 0.2, Height: 0.3 });

let image: Buffer;
// The "database": only what these tests read back.
let scans: Map<string, number>;
let faces: Map<string, string>; // face_id -> thumb_key
let hidden: Map<string, string>; // merged-away face_id -> kept face_id
let merges: any[];
let nextDet: number;
let dets: { id: string; face_id: string; asset_id: string; rek_face_id: string; bbox: any }[];
// The "Rekognition collection": rek face id -> photo and person (a label we choose).
let collection: Map<string, { asset: string; person: string }>;
let s3puts: string[];
let s3deletes: string[];
let rekCalls: string[];
let nextRek: number;
// What IndexFaces will find in the next photo: the people in it, left to right.
let people: string[];
let failAfterIndex = false;

const db = {
  query: async (sql: string, p: any[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('INSERT INTO face_scans')) {
      if (scans.has(p[0])) return { rows: [] };
      scans.set(p[0], 0);
      return { rows: [{ asset_id: p[0] }] };
    }
    if (s.startsWith('UPDATE face_scans')) {
      if (failAfterIndex) throw new Error('db down');
      scans.set(p[0], p[1]);
      return { rows: [] };
    }
    if (s.startsWith('DELETE FROM face_scans')) return void scans.delete(p[0]), { rows: [] };
    if (s.startsWith('SELECT rek_face_id, face_id FROM face_detections WHERE rek_face_id IN')) return { rows: dets.filter((x) => p.includes(x.rek_face_id)) };
    if (s.startsWith('INSERT INTO faces')) return faces.set(p[0], p[1]), { rows: [] };
    if (s.startsWith('INSERT INTO face_detections')) return dets.push({ id: `d${nextDet++}`, face_id: p[0], asset_id: p[1], rek_face_id: p[2], bbox: JSON.parse(p[3]) }), { rows: [] };
    if (s.startsWith('SELECT face_id, rek_face_id FROM face_detections WHERE asset_id')) return { rows: dets.filter((x) => x.asset_id === p[0]) };
    if (s.startsWith('SELECT rek_face_id FROM face_detections WHERE face_id')) return { rows: dets.filter((x) => x.face_id === p[0]) };
    if (s.startsWith('SELECT 1 FROM face_detections WHERE face_id') && !s.includes('asset_id <>')) return { rows: dets.filter((x) => x.face_id === p[0]).slice(0, 1).map(() => ({ one: 1 })) };
    if (s.startsWith('SELECT face_id FROM faces WHERE face_id')) return { rows: faces.has(p[0]) ? [{ face_id: p[0] }] : [] };
    if (s.startsWith('DELETE FROM face_detections WHERE asset_id')) return void (dets = dets.filter((x) => x.asset_id !== p[0])), { rows: [] };
    if (s.startsWith('DELETE FROM face_detections WHERE face_id')) return void (dets = dets.filter((x) => x.face_id !== p[0])), { rows: [] };
    if (s.startsWith('DELETE FROM faces WHERE face_id')) return void faces.delete(p[0]), void hidden.delete(p[0]), { rows: [] };
    if (s.startsWith('SELECT face_id FROM faces WHERE merged_into = $1')) return { rows: [...hidden].filter(([, k]) => k === p[0]).map(([id]) => ({ face_id: id })) };
    if (s.startsWith('SELECT face_id FROM faces WHERE merged_into IS NOT NULL')) return { rows: [...hidden.keys()].map((id) => ({ face_id: id })) };
    if (s.startsWith('SELECT face_id, merged_into FROM faces WHERE face_id IN')) return { rows: p.filter((id) => faces.has(id)).map((id) => ({ face_id: id, merged_into: hidden.get(id) ?? null })) };
    if (s.includes('FROM face_detections a JOIN face_detections b')) return { rows: dets.filter((a) => a.face_id === p[0] && dets.some((b) => b.face_id === p[1] && b.asset_id === a.asset_id)).slice(0, 1) };
    if (s.startsWith('SELECT id FROM face_detections WHERE face_id = $1 AND id IN')) return { rows: dets.filter((x) => x.face_id === p[0] && p.slice(1).includes(x.id)).map((x) => ({ id: x.id })) };
    if (s.startsWith('SELECT id FROM face_detections WHERE face_id')) return { rows: dets.filter((x) => x.face_id === p[0]).map((x) => ({ id: x.id })) };
    if (s.startsWith('INSERT INTO face_merges')) return merges.push({ id: `m${merges.length}`, merged_from: p[0], merged_into: p[1], detection_ids: JSON.parse(p[2]), merged_by: p[3], merged_by_name: p[4], merged_at: `t${merges.length}`, undone_at: null }), { rows: [{ id: `m${merges.length - 1}` }] };
    if (s.startsWith('UPDATE face_detections SET face_id = $1 WHERE face_id = $2')) return void dets.forEach((x) => x.face_id === p[1] && (x.face_id = p[0])), { rows: [] };
    if (s.startsWith('UPDATE face_detections SET face_id = $1 WHERE id IN')) return void dets.forEach((x) => p.slice(1).includes(x.id) && (x.face_id = p[0])), { rows: [] };
    if (s.startsWith('UPDATE faces SET merged_into = $1')) return hidden.set(p[1], p[0]), { rows: [] };
    if (s.startsWith('UPDATE faces SET merged_into = NULL')) return void hidden.delete(p[0]), { rows: [] };
    if (s.startsWith('SELECT id, merged_from, merged_into, detection_ids')) return { rows: merges.filter((m) => !m.undone_at).slice(-1) };
    if (s.startsWith('SELECT face_id FROM faces WHERE face_id = $1 AND merged_into = $2')) return { rows: hidden.get(p[0]) === p[1] ? [{ face_id: p[0] }] : [] };
    if (s.startsWith('UPDATE face_merges SET undone_at')) return void (merges.find((m) => m.id === p[0]).undone_at = 'now'), { rows: [] };
    if (s.startsWith('SELECT id, bbox FROM face_detections WHERE face_id = $1 AND asset_id = $2')) return { rows: dets.filter((x) => x.face_id === p[0] && x.asset_id === p[1]) };
    if (s.startsWith('SELECT 1 FROM face_detections WHERE face_id = $1 AND asset_id <> $2')) return { rows: dets.filter((x) => x.face_id === p[0] && x.asset_id !== p[1]).slice(0, 1).map(() => ({ one: 1 })) };
    if (s.startsWith('SELECT storage_key FROM media_assets')) return { rows: [{ storage_key: 'k' }] };
    throw new Error(`unexpected sql: ${s}`);
  },
};

const rekognition = {
  send: async (cmd: any) => {
    const name = cmd.constructor.name;
    rekCalls.push(name);
    const i = cmd.input;
    if (name === 'IndexFacesCommand') {
      const records = people.map((person, n) => {
        const id = `rek-${nextRek++}`;
        collection.set(id, { asset: i.ExternalImageId, person });
        return { Face: { FaceId: id, BoundingBox: box(0.05 + n * 0.3), Confidence: 99 } };
      });
      return { FaceRecords: records };
    }
    if (name === 'SearchFacesCommand') {
      expect(i.FaceMatchThreshold).toBe(MATCH_THRESHOLD);
      const me = collection.get(i.FaceId)!;
      // Rekognition really returns every alike face in the collection, the same photo's too.
      const FaceMatches = [...collection].filter(([id, f]) => id !== i.FaceId && f.person === me.person).map(([id, f]) => ({ Similarity: 99, Face: { FaceId: id, ExternalImageId: f.asset } }));
      return { FaceMatches };
    }
    if (name === 'DeleteFacesCommand') {
      for (const id of i.FaceIds) collection.delete(id);
      return { DeletedFaces: i.FaceIds };
    }
    throw new Error(`unexpected ${name}`);
  },
} as any;

const s3 = {
  send: async (cmd: any) => {
    const n = cmd.constructor.name;
    if (n === 'GetObjectCommand') return { Body: { transformToByteArray: async () => new Uint8Array(image) } };
    if (n === 'PutObjectCommand') s3puts.push(cmd.input.Key);
    if (n === 'DeleteObjectCommand') s3deletes.push(cmd.input.Key);
    return {};
  },
} as any;

const deps = () => ({ db, s3, rekognition, bucket: 'library', collection: 'faces-test' });

beforeAll(async () => {
  image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
});
beforeEach(() => {
  scans = new Map();
  faces = new Map();
  hidden = new Map();
  merges = [];
  nextDet = 1;
  dets = [];
  collection = new Map();
  s3puts = [];
  s3deletes = [];
  rekCalls = [];
  nextRek = 1;
  people = [];
  failAfterIndex = false;
});

describe('scanPhoto', () => {
  it('gives each new face its own ID and a crop in our bucket', async () => {
    people = ['ann', 'bob'];
    const r = await scanPhoto(deps(), { id: A1, storage_key: 'assets/a1.jpg' });
    expect(r).toMatchObject({ status: 'scanned', faces: 2, created: 2 });
    expect(new Set(dets.map((x) => x.face_id)).size).toBe(2);
    expect(s3puts.sort()).toEqual([...faces.keys()].map(faceThumbKey).sort());
    expect([...faces.values()].every((k) => /^faces\/[0-9a-f-]{36}\.jpg$/.test(k))).toBe(true);
    expect(dets[0].bbox).toMatchObject({ left: 0.05, top: 0.2, width: 0.2, height: 0.3 });
  });

  it('reuses the face ID when the same person is in another photo', async () => {
    people = ['ann'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    people = ['ann', 'bob'];
    const r = await scanPhoto(deps(), { id: A2, storage_key: 'k2' });
    expect(r.created).toBe(1); // only bob is new
    const ann = dets.filter((x) => x.rek_face_id === 'rek-1')[0].face_id;
    expect(dets.filter((x) => x.face_id === ann).map((x) => x.asset_id).sort()).toEqual([A1, A2]);
    expect(faces.size).toBe(2);
  });

  it('never merges two faces of one photo, even when Rekognition says they are alike', async () => {
    people = ['twin', 'twin'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    expect(new Set(dets.map((x) => x.face_id)).size).toBe(2);
  });

  it('scans a photo once: a second call does nothing', async () => {
    people = ['ann'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    const before = rekCalls.length;
    expect((await scanPhoto(deps(), { id: A1, storage_key: 'k1' })).status).toBe('skipped');
    expect(rekCalls.length).toBe(before);
    expect(dets).toHaveLength(1);
  });

  it('a photo with no faces is still marked scanned', async () => {
    people = [];
    expect(await scanPhoto(deps(), { id: A1, storage_key: 'k1' })).toMatchObject({ status: 'scanned', faces: 0 });
    expect(scans.get(A1)).toBe(0);
  });

  it('on a failure takes out everything it added and lets a retry run', async () => {
    people = ['ann'];
    failAfterIndex = true;
    await expect(scanPhoto(deps(), { id: A1, storage_key: 'k1' })).rejects.toThrow('db down');
    expect(collection.size).toBe(0); // no orphan face left in Rekognition
    expect(dets).toHaveLength(0);
    expect(faces.size).toBe(0);
    expect(s3deletes.length).toBe(1); // the crop it had written
    expect(scans.has(A1)).toBe(false);
    failAfterIndex = false;
    expect((await scanPhoto(deps(), { id: A1, storage_key: 'k1' })).status).toBe('scanned');
  });
});

describe('deleteFace', () => {
  it('removes the face from Rekognition, the database and the bucket, in every photo', async () => {
    people = ['ann'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    await scanPhoto(deps(), { id: A2, storage_key: 'k2' });
    const [faceId] = [...faces.keys()];
    expect(await deleteFace(deps(), faceId)).toBe(true);
    expect(collection.size).toBe(0);
    expect(dets).toHaveLength(0);
    expect(faces.size).toBe(0);
    expect(s3deletes).toContain(faceThumbKey(faceId));
  });

  it('does not bring the face back when the photo is scanned again', async () => {
    people = ['ann'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    await deleteFace(deps(), [...faces.keys()][0]);
    expect((await scanPhoto(deps(), { id: A1, storage_key: 'k1' })).status).toBe('skipped');
    expect(faces.size).toBe(0);
  });

  it('says false for a face that is not there', async () => {
    expect(await deleteFace(deps(), '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e99')).toBe(false);
  });

  it('leaves the other faces alone', async () => {
    people = ['ann', 'bob'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    await deleteFace(deps(), dets[0].face_id);
    expect(faces.size).toBe(1);
    expect(collection.size).toBe(1);
  });
});

describe('removeAssetFaces and Delete forever', () => {
  it('keeps a face that is still in another photo', async () => {
    people = ['ann'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    await scanPhoto(deps(), { id: A2, storage_key: 'k2' });
    expect(await removeAssetFaces(deps(), A1)).toBe(1);
    expect(faces.size).toBe(1);
    expect(dets.map((x) => x.asset_id)).toEqual([A2]);
    expect(collection.size).toBe(1);
  });

  it('purging a photo removes its faces from Rekognition, the database and the bucket', async () => {
    people = ['ann'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    const purgeDb = {
      query: async (sql: string, p: any[] = []) => {
        if (sql.includes('FROM media_assets')) return { rows: [{ id: A1 }] };
        if (sql.includes('FROM asset_variants')) return { rows: [] };
        if (/face/.test(sql)) return db.query(sql, p);
        return { rows: [] };
      },
    };
    const r = await handleCatalogPurged({ ...deps(), db: purgeDb } as any, { 'detail-type': 'catalog.asset.purged', detail: { asset_id: A1 } });
    expect(r).toBe('purged');
    expect(collection.size).toBe(0);
    expect(dets).toHaveLength(0);
    expect(faces.size).toBe(0);
    expect(scans.has(A1)).toBe(false);
  });
});

describe('new photos', () => {
  it('a new photo gets its faces scanned, and a face failure never stops the post images', async () => {
    process.env.REKOGNITION_FACE_COLLECTION = 'faces-test';
    people = ['ann'];
    const evDb = {
      query: async (sql: string, p: any[] = []) => {
        if (sql.includes('FROM media_assets')) return { rows: [{ id: A1, media_type: 'photo', storage_key: 'k1' }] };
        if (sql.includes('FROM asset_variants')) return { rows: [] };
        if (/face/.test(sql)) return db.query(sql, p);
        return { rows: [{ id: 'v', focus_source: 'auto' }] };
      },
    };
    const ev = { 'detail-type': 'catalog.asset.created', detail: { asset_id: A1, media_type: 'photo' } };
    expect(await handleCatalogCreated({ db: evDb, s3, rekognition, bucket: 'library' } as any, ev)).toBe('made');
    expect(dets).toHaveLength(1);
    // Rekognition down: the faces fail, the post images still come out.
    scans.clear();
    const down = { send: async (c: any) => { if (/Face/.test(c.constructor.name)) throw new Error('rek down'); return { FaceDetails: [] }; } };
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await handleCatalogCreated({ db: evDb, s3, rekognition: down, bucket: 'library' } as any, ev)).toBe('made');
    delete process.env.REKOGNITION_FACE_COLLECTION;
  });
});

describe('merge faces', () => {
  const WHO = { oid: 'u1', name: 'Pat' };
  const A3 = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e03';
  // Photo 1 has ann and bob; photo 2 has ann (so she has two photos); photo 3 has a wrongly separate "ann2".
  async function setup() {
    people = ['ann', 'bob'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    people = ['ann'];
    await scanPhoto(deps(), { id: A2, storage_key: 'k2' });
    people = ['ann2']; // Rekognition thought this was somebody else
    await scanPhoto(deps(), { id: A3, storage_key: 'k3' });
    const faceOf = (asset: string, rek?: string) => dets.find((x) => x.asset_id === asset && (!rek || x.rek_face_id === rek))!.face_id;
    return { ann: faceOf(A1, 'rek-1'), bob: faceOf(A1, 'rek-2'), ann2: faceOf(A3) };
  }

  it('moves every photo of the merged face to the kept ID and records who did it', async () => {
    const f = await setup();
    const r = await mergeFaces(deps(), f.ann, f.ann2, WHO);
    expect(r).toMatchObject({ moved: 1 });
    expect(dets.filter((x) => x.face_id === f.ann).map((x) => x.asset_id).sort()).toEqual([A1, A2, A3]);
    expect(dets.some((x) => x.face_id === f.ann2)).toBe(false);
    expect(merges[0]).toMatchObject({ merged_from: f.ann2, merged_into: f.ann, merged_by: 'u1', merged_by_name: 'Pat' });
    expect(hidden.get(f.ann2)).toBe(f.ann); // kept, hidden, for Undo
  });

  it('future matches follow the merge: a new photo of the merged-away person gets the kept ID', async () => {
    const f = await setup();
    await mergeFaces(deps(), f.ann, f.ann2, WHO);
    people = ['ann2']; // Rekognition matches the Rekognition face that was behind the merged-away ID
    await scanPhoto(deps(), { id: '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e04', storage_key: 'k4' });
    expect(dets.filter((x) => x.rek_face_id === `rek-${nextRek - 1}`)[0].face_id).toBe(f.ann);
    expect(faces.size).toBe(3); // no new face was made
  });

  it('refuses to merge a face into itself, a missing face, or two faces of one photo', async () => {
    const f = await setup();
    expect(await mergeFaces(deps(), f.ann, f.ann, WHO)).toMatchObject({ error: 'SAME_FACE' });
    expect(await mergeFaces(deps(), f.ann, '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e99', WHO)).toMatchObject({ error: 'NOT_FOUND' });
    expect(await mergeFaces(deps(), f.ann, f.bob, WHO)).toMatchObject({ error: 'SAME_PHOTO' }); // ann and bob are both in photo 1
    expect(merges).toHaveLength(0);
  });

  it('Undo gives the photos back and shows the face again', async () => {
    const f = await setup();
    await mergeFaces(deps(), f.ann, f.ann2, WHO);
    expect(await undoMerge(deps(), f.ann)).toEqual({ moved: 1 });
    expect(dets.find((x) => x.asset_id === A3)!.face_id).toBe(f.ann2);
    expect(dets.filter((x) => x.face_id === f.ann)).toHaveLength(2);
    expect(hidden.size).toBe(0);
    expect(merges[0].undone_at).toBeTruthy();
    expect(await undoMerge(deps(), f.ann)).toMatchObject({ error: 'NOTHING_TO_UNDO' }); // once only
  });

  it('only the last merge can be undone; an older merge becomes final and its picture is deleted', async () => {
    const f = await setup();
    await mergeFaces(deps(), f.ann, f.ann2, WHO);
    await mergeFaces(deps(), f.ann, f.bob, { oid: 'u1' }).catch(() => null);
    // bob is in photo 1 with ann, so that is refused. Make a second, valid merge: bob into ann2's old home is gone, so use a new face.
    people = ['cy'];
    await scanPhoto(deps(), { id: '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e05', storage_key: 'k5' });
    const cy = dets[dets.length - 1].face_id;
    await mergeFaces(deps(), f.ann, cy, WHO);
    expect(s3deletes).toContain(faceThumbKey(f.ann2)); // first merge is final now
    expect(hidden.has(f.ann2)).toBe(false);
    expect(await undoMerge(deps(), f.ann)).toEqual({ moved: 1 }); // the last one still undoes
    expect(hidden.has(cy)).toBe(false);
  });

  it('Undo skips a photo that left the kept face since (deleted)', async () => {
    const f = await setup();
    await mergeFaces(deps(), f.ann, f.ann2, WHO);
    await removeAssetFaces(deps(), A3);
    expect(await undoMerge(deps(), f.ann)).toEqual({ moved: 0 });
  });

  it('deleting the kept face also deletes the picture of faces hidden under it', async () => {
    const f = await setup();
    await mergeFaces(deps(), f.ann, f.ann2, WHO);
    await deleteFace(deps(), f.ann);
    expect(s3deletes).toEqual(expect.arrayContaining([faceThumbKey(f.ann), faceThumbKey(f.ann2)]));
    expect(hidden.size).toBe(0);
    expect(faces.has(f.ann2)).toBe(false);
  });

  it('split takes one photo out into a new face ID with its own picture', async () => {
    const f = await setup();
    const r = await splitFace(deps(), f.ann, A2);
    expect('face_id' in r && r.face_id).toBeTruthy();
    const newId = (r as { face_id: string }).face_id;
    expect(dets.find((x) => x.asset_id === A2)!.face_id).toBe(newId);
    expect(dets.find((x) => x.asset_id === A1 && x.rek_face_id === 'rek-1')!.face_id).toBe(f.ann);
    expect(s3puts).toContain(faceThumbKey(newId));
    expect(faces.has(newId)).toBe(true);
  });

  it('split refuses when this is the only photo, or the photo does not have the face', async () => {
    const f = await setup();
    expect(await splitFace(deps(), f.ann2, A3)).toMatchObject({ error: 'ONLY_PHOTO' });
    expect(await splitFace(deps(), f.ann, A3)).toMatchObject({ error: 'NOT_FOUND' });
  });
});

describe('thumbBox', () => {
  it('is a square with room around the face, kept inside the photo', () => {
    const t = thumbBox({ left: 0, top: 0, width: 0.1, height: 0.1 }, 1000, 800);
    expect(t.left).toBe(0);
    expect(t.top).toBe(0);
    expect(t.size).toBe(180);
    const edge = thumbBox({ left: 0.95, top: 0.9, width: 0.05, height: 0.1 }, 1000, 800);
    expect(edge.left + edge.size).toBeLessThanOrEqual(1000);
    expect(edge.top + edge.size).toBeLessThanOrEqual(800);
  });
  it('never asks for more than the photo has', () => {
    expect(thumbBox({ left: 0, top: 0, width: 1, height: 1 }, 400, 300).size).toBe(300);
  });
});

describe('faces routes', () => {
  let rows: Record<string, any[]>;
  const routeDeps = () => ({
    ...deps(),
    db: {
      query: async (sql: string, p: any[] = []) => {
        if (sql.includes('FROM face_detections x') && sql.includes('JOIN faces f')) return { rows: rows.photoFaces };
        if (sql.includes('FROM face_scans')) return { rows: rows.scan };
        if (sql.includes('GROUP BY f.face_id')) return { rows: rows.list };
        if (sql.includes('created_at, merged_into FROM faces')) return { rows: rows.face };
        if (sql.includes('FROM face_detections x')) return { rows: rows.photos };
        return db.query(sql, p);
      },
    },
    sign: async (_b: string, k: string) => `https://signed/${k}`,
    auth: { tenantId: 't', clientId: 'c' },
  });
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use(createFacesRouter(routeDeps() as any));
    return a;
  };
  const F = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
  beforeEach(() => {
    rows = {
      photoFaces: [{ face_id: F, bbox: { left: 0.1 }, thumb_key: `faces/${F}.jpg` }],
      scan: [{ one: 1 }],
      list: [{ face_id: F, thumb_key: `faces/${F}.jpg`, created_at: 'now', photo_count: '3' }],
      face: [{ face_id: F, thumb_key: `faces/${F}.jpg`, created_at: 'now' }],
      photos: [{ asset_id: A1, bbox: {}, title: null, original_name: 'a.jpg', storage_key: 'assets/a.jpg', thumb_key: 'thumbs/a.jpg' }],
    };
  });

  it('answers a preflight with 204 and no sign-in, on every face route', async () => {
    for (const path of ['/faces', `/faces/${F}`, `/faces/${F}/merge`, `/faces/${F}/merge/undo`, `/faces/${F}/split`, `/assets/${A1}/faces`]) {
      const res = await request(app()).options(path).set('Origin', 'https://x').set('Access-Control-Request-Method', 'DELETE');
      expect(res.status).toBe(204);
    }
  });

  it('lists faces with a signed picture link and the photo count', async () => {
    const res = await request(app()).get('/faces').set(MGR);
    expect(res.body.data).toEqual([{ face_id: F, created_at: 'now', photo_count: 3, thumb_url: `https://signed/faces/${F}.jpg` }]);
  });

  it('is closed to people who are not the marketing team', async () => {
    expect((await request(app()).get('/faces')).status).toBe(403);
    expect((await request(app()).delete(`/faces/${F}`).set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
  });

  it('shows one face and its photos, and 404 for a bad or unknown id', async () => {
    const res = await request(app()).get(`/faces/${F}`).set(MGR);
    expect(res.body.data.photos).toEqual([{ asset_id: A1, name: 'a.jpg', bbox: {}, thumb_url: 'https://signed/thumbs/a.jpg' }]);
    expect((await request(app()).get('/faces/not-a-uuid').set(MGR)).status).toBe(404);
    rows.face = [];
    expect((await request(app()).get(`/faces/${F}`).set(MGR)).status).toBe(404);
  });

  it('shows the faces of one photo and whether it was scanned', async () => {
    const res = await request(app()).get(`/assets/${A1}/faces`).set(MGR);
    expect(res.body).toEqual({ data: [{ face_id: F, bbox: { left: 0.1 }, thumb_url: `https://signed/faces/${F}.jpg` }], scanned: true });
  });

  it('merge, undo and split work over HTTP, with the right errors', async () => {
    people = ['ann', 'bob'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    people = ['ann2'];
    await scanPhoto(deps(), { id: A2, storage_key: 'k2' });
    const [ann, bob] = dets.filter((x) => x.asset_id === A1).map((x) => x.face_id);
    const ann2 = dets.find((x) => x.asset_id === A2)!.face_id;
    // the route tests overlay the db, so give it the real one for these routes
    rows.face = [{ face_id: ann, thumb_key: 'x', created_at: 'n', merged_into: null }];
    const a = app();
    expect((await request(a).post(`/faces/${ann}/merge`).send({ from: 'nope' }).set(MGR)).status).toBe(400);
    expect((await request(a).post(`/faces/${ann}/merge`).send({ from: bob }).set(MGR)).body.code).toBe('SAME_PHOTO');
    expect((await request(a).post(`/faces/${ann}/merge`).send({ from: ann2 }).set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
    const ok = await request(a).post(`/faces/${ann}/merge`).send({ from: ann2 }).set(MGR);
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ merged_from: ann2, merged_into: ann, moved: 1 });
    expect(merges[0].merged_by).toBe('u1');
    expect((await request(a).post(`/faces/${bob}/merge/undo`).set(MGR)).status).toBe(409); // last merge was into ann, not bob
    expect((await request(a).post(`/faces/${ann}/merge/undo`).set(MGR)).body.data).toEqual({ moved: 1 });
    expect((await request(a).post(`/faces/${ann}/split`).send({ asset_id: A1 }).set(MGR)).body.code).toBe('ONLY_PHOTO');
    expect((await request(a).post(`/faces/${ann}/split`).send({}).set(MGR)).status).toBe(400);
  });

  it('opening an ID that was merged away answers with the face it became', async () => {
    rows.face = [{ face_id: F, thumb_key: 'x', created_at: 'n', merged_into: A1 }];
    const res = await request(app()).get(`/faces/${F}`).set(MGR);
    expect(res.body.data).toEqual({ face_id: F, merged_into: A1 });
  });

  it('DELETE removes the face and answers 204; an unknown face is 404', async () => {
    people = ['ann'];
    await scanPhoto(deps(), { id: A1, storage_key: 'k1' });
    const id = [...faces.keys()][0];
    expect((await request(app()).delete(`/faces/${id}`).set(MGR)).status).toBe(204);
    expect(collection.size).toBe(0);
    expect((await request(app()).delete(`/faces/${id}`).set(MGR)).status).toBe(404);
  });
});
