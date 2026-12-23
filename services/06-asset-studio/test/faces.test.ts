import sharp from 'sharp';
import express from 'express';
import request from 'supertest';
import { scanPhoto, deleteFace, removeAssetFaces, thumbBox, faceThumbKey, MATCH_THRESHOLD } from '../src/faces';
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
    if (s.startsWith('DELETE FROM face_detections WHERE id IN')) return void (dets = dets.filter((x) => !p.includes(x.id))), { rows: [] };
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
        if (sql.includes('FROM face_ops')) return { rows: [] };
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
