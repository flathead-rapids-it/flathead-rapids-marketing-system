import express from 'express';
import request from 'supertest';
import { thumbBox } from '../src/faces';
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
const MGR = { 'x-test-roles': 'marketing_manager' };
// Scan, delete and purge tests run on a real database: see face-scan.test.ts. Merge, split and undo: face-ops.test.ts.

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
    s3: {} as any,
    rekognition: {} as any,
    bucket: 'library',
    collection: 'faces-test',
    db: {
      query: async (sql: string, p: any[] = []) => {
        if (sql.includes('FROM face_detections x') && sql.includes('JOIN faces f')) return { rows: rows.photoFaces };
        if (sql.includes('FROM face_ops') || sql.includes('FROM face_group_person') || sql.includes('FROM face_group_suggestion')) return { rows: [] };
        if (sql.includes('FROM face_scans')) return { rows: rows.scan };
        if (sql.includes('GROUP BY f.face_id')) return { rows: rows.list };
        if (sql.includes('created_at, merged_into FROM faces')) return { rows: rows.face };
        if (sql.includes('COUNT(*) AS n')) return { rows: [{ n: String(rows.photos.length), pending: null }] };
        if (sql.includes('FROM face_detections x')) return { rows: rows.photos };
        throw new Error(`unexpected sql: ${sql}`);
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
    expect(res.body.data.photos).toEqual([{ detection_id: undefined, review_state: 'confirmed', media_type: 'photo', video: null, asset_id: A1, name: 'a.jpg', bbox: {}, thumb_url: 'https://signed/thumbs/a.jpg' }]);
    expect((await request(app()).get('/faces/not-a-uuid').set(MGR)).status).toBe(404);
    rows.face = [];
    expect((await request(app()).get(`/faces/${F}`).set(MGR)).status).toBe(404);
  });

  it('shows the faces of one photo and whether it was scanned', async () => {
    const res = await request(app()).get(`/assets/${A1}/faces`).set(MGR);
    expect(res.body).toEqual({ data: [{ face_id: F, bbox: { left: 0.1 }, thumb_url: `https://signed/faces/${F}.jpg` }], scanned: true, scan_status: 'scanned', scan_reason: null });
  });

  it('opening an ID that was merged away answers with the face it became', async () => {
    rows.face = [{ face_id: F, thumb_key: 'x', created_at: 'n', merged_into: A1 }];
    const res = await request(app()).get(`/faces/${F}`).set(MGR);
    expect(res.body.data).toEqual({ face_id: F, merged_into: A1 });
  });
});
