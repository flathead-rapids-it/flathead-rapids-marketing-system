// The People link routes on a real in-memory database. Invented ids only.
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFacesRouter } from '../src/routes/faces';
import { createFaceGroupsRouter } from '../src/routes/face-groups';
import { faceThumbKey } from '../src/face-crop';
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
let db: FaceTestDb;
const s3 = { send: async (cmd: any) => (cmd.constructor.name === 'GetObjectCommand' ? { Body: { transformToByteArray: async () => new Uint8Array(await img()) } } : {}) } as any;
let imgBuf: Buffer | undefined;
const img = async () => (imgBuf ??= await (await import('sharp')).default({ create: { width: 400, height: 300, channels: 3, background: '#2a7' } }).jpeg().toBuffer());

const app = () => {
  const a = express();
  a.use(express.json());
  const d = { db, s3, rekognition: {} as any, bucket: 'library', sign: async (_b: string, k: string) => `https://signed/${k}`, auth: { tenantId: 't', clientId: 'c' } } as any;
  a.use(createFacesRouter(d));
  a.use(createFaceGroupsRouter(d));
  return a;
};
const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
const PERSON = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const PERSON2 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e70';

async function group(photos: number, opts: { pending?: number } = {}): Promise<{ id: string; dets: string[] }> {
  const id = randomUUID();
  await q('INSERT INTO faces (face_id, thumb_key) VALUES ($1, $2)', [id, faceThumbKey(id)]);
  const dets: string[] = [];
  for (let i = 0; i < photos; i++) {
    const a = randomUUID();
    await q("INSERT INTO media_assets (id, storage_key) VALUES ($1, 'k')", [a]);
    const { rows } = await q(`INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox, review_state) VALUES ($1, $2, $3, '{"left":0.1,"top":0.1,"width":0.3,"height":0.3}', $4) RETURNING id`, [id, a, `r-${randomUUID()}`, i < (opts.pending ?? 0) ? 'pending' : null]);
    dets.push(rows[0].id);
  }
  return { id, dets };
}

beforeAll(async () => {
  db = await newFaceTestDb();
}, 60_000);
afterAll(() => db.end());
beforeEach(() => db.reset());

describe('GET /face-groups', () => {
  it('lists unnamed groups by photo count with a page total, a crop link and no names', async () => {
    const [a, b] = [await group(3), await group(1)];
    const named = await group(5);
    await request(app()).post(`/faces/${named.id}/attach`).send({ person_id: PERSON }).set(MGR);
    const r = await request(app()).get('/face-groups').set(MGR);
    expect(r.body.total).toBe(2);
    expect(r.body.data.map((x: any) => x.face_id)).toEqual([a.id, b.id]);
    expect(r.body.data[0]).toMatchObject({ photo_count: 3, pending_count: 0, person_id: null, suggestion: null, thumb_url: `https://signed/${faceThumbKey(a.id)}` });
  });

  it('filters by state, person and id prefix, and sorts suggested ones first', async () => {
    const [a, b, c] = [await group(3), await group(1), await group(2)];
    await request(app()).post(`/faces/${c.id}/attach`).send({ person_id: PERSON }).set(MGR);
    await q("INSERT INTO face_group_suggestion (face_id, person_id, score) VALUES ($1, $2, 88)", [b.id, PERSON]);
    const sorted = await request(app()).get('/face-groups?sort=suggested').set(MGR);
    expect(sorted.body.data.map((x: any) => x.face_id)).toEqual([b.id, a.id]);
    expect(sorted.body.data[0].suggestion).toMatchObject({ person_id: PERSON, score: 88 });
    expect((await request(app()).get('/face-groups?state=named').set(MGR)).body.data.map((x: any) => x.face_id)).toEqual([c.id]);
    expect((await request(app()).get(`/face-groups?state=all&person=${PERSON}`).set(MGR)).body.total).toBe(1);
    expect((await request(app()).get(`/face-groups?q=${a.id.slice(0, 8)}`).set(MGR)).body.data.map((x: any) => x.face_id)).toEqual([a.id]);
    expect((await request(app()).get('/face-groups?q=zzz').set(MGR)).status).toBe(400);
    expect((await request(app()).get('/face-groups?person=nope').set(MGR)).status).toBe(400);
  });

  it('pages 60 at a time and a group whose photos are all hidden does not show', async () => {
    for (let i = 0; i < 61; i++) await group(1);
    const gone = await group(1);
    await q("UPDATE media_assets SET status = 'deleted' WHERE id IN (SELECT asset_id FROM face_detections WHERE face_id = $1)", [gone.id]);
    const p1 = await request(app()).get('/face-groups').set(MGR);
    expect(p1.body).toMatchObject({ total: 61, limit: 60, offset: 0 });
    expect(p1.body.data).toHaveLength(60);
    expect((await request(app()).get('/face-groups?offset=60').set(MGR)).body.data).toHaveLength(1);
  });

  it('is closed to people who are not the marketing team', async () => {
    expect((await request(app()).get('/face-groups')).status).toBe(403);
    expect((await request(app()).post(`/faces/${randomUUID()}/attach`).send({ person_id: PERSON }).set({ 'x-test-roles': 'volunteer' })).status).toBe(403);
  });

  it('answers a preflight with 204 and no sign-in, on every new route', async () => {
    const id = randomUUID();
    for (const path of ['/face-groups', `/faces/${id}/attach`, `/faces/${id}/detach`, `/faces/${id}/confirm`, `/faces/${id}/suggestions/${id}/reject`, `/faces/${id}/split-out`, '/face-ops', `/face-ops/${id}/undo`, '/face-people', `/face-people/${id}/photos`, `/face-people/${id}/ids`]) {
      expect((await request(app()).options(path).set('Origin', 'https://x').set('Access-Control-Request-Method', 'POST')).status).toBe(204);
    }
  });
});

describe('attach, confirm, detach', () => {
  it('attaches a person, confirms the faces that were waiting, and accepts the suggestion it came from', async () => {
    const g = await group(3, { pending: 2 });
    const s = (await q("INSERT INTO face_group_suggestion (face_id, person_id, score) VALUES ($1, $2, 90) RETURNING id", [g.id, PERSON])).rows[0].id;
    const r = await request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON, suggestion_id: s }).set(MGR);
    expect(r.status).toBe(201);
    expect(r.body.data.confirmed).toBe(2);
    expect((await q("SELECT COUNT(*) AS n FROM face_detections WHERE review_state = 'pending'")).rows[0].n).toBe(0);
    expect((await q('SELECT state, decided_by FROM face_group_suggestion')).rows).toEqual([{ state: 'accepted', decided_by: 'u1' }]);
    const detail = await request(app()).get(`/faces/${g.id}`).set(MGR);
    expect(detail.body.data.person).toMatchObject({ person_id: PERSON, linked_by_name: 'Pat' });
    expect(detail.body.data.photos[0]).toMatchObject({ review_state: 'confirmed' });
  });

  it('a second attach is told the face is already attached; bad input is a 400; an unknown face is a 404', async () => {
    const g = await group(1);
    expect((await request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON }).set(MGR)).status).toBe(201);
    const again = await request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON2 }).set(MGR);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_LINKED');
    expect((await request(app()).post(`/faces/${g.id}/attach`).send({ person_id: 'nope' }).set(MGR)).status).toBe(400);
    expect((await request(app()).post(`/faces/${randomUUID()}/attach`).send({ person_id: PERSON }).set(MGR)).status).toBe(404);
  });

  it('two attaches at once through the routes: one 201, one 409', async () => {
    const g = await group(1);
    const [x, y] = await Promise.all([request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON }).set(MGR), request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON2 }).set(MGR)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
  });

  it('detach takes the person off and the group is unnamed again; detaching an unnamed group says so', async () => {
    const g = await group(1);
    expect((await request(app()).post(`/faces/${g.id}/detach`).set(MGR)).body.code).toBe('NOT_LINKED');
    await request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON }).set(MGR);
    expect((await request(app()).post(`/faces/${g.id}/detach`).set(MGR)).status).toBe(200);
    expect((await request(app()).get('/face-groups').set(MGR)).body.data.map((x: any) => x.face_id)).toEqual([g.id]);
  });

  it('confirm all, and reject a suggestion (once)', async () => {
    const g = await group(2, { pending: 1 });
    expect((await request(app()).post(`/faces/${g.id}/confirm`).set(MGR)).body.data.confirmed).toBe(1);
    const s = (await q("INSERT INTO face_group_suggestion (face_id, person_id, score) VALUES ($1, $2, 85) RETURNING id", [g.id, PERSON])).rows[0].id;
    expect((await request(app()).post(`/faces/${g.id}/suggestions/${s}/reject`).set(MGR)).status).toBe(200);
    expect((await request(app()).post(`/faces/${g.id}/suggestions/${s}/reject`).set(MGR)).status).toBe(404);
    expect((await request(app()).get('/face-groups').set(MGR)).body.data[0].suggestion).toBeNull();
  });
});

describe('split out, history and undo', () => {
  it('splits chosen photos out, lists the change, and undoes it; an older change is blocked while a newer one stands', async () => {
    const g = await group(4);
    const split = await request(app()).post(`/faces/${g.id}/split-out`).send({ detection_ids: [g.dets[0], g.dets[1]] }).set(MGR);
    expect(split.status).toBe(201);
    expect(split.body.data.moved).toBe(2);
    const ops = (await request(app()).get('/face-ops').set(MGR)).body;
    expect(ops.total).toBe(1);
    expect(ops.data[0]).toMatchObject({ kind: 'split', status: 'applied', by: 'Pat', count: 2, can_undo: true });
    expect(ops.data[0].faces.map((f: any) => f.role).sort()).toEqual(['from', 'new']);
    await request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON }).set(MGR);
    const after = (await request(app()).get('/face-ops').set(MGR)).body.data;
    expect(after.find((o: any) => o.kind === 'split').can_undo).toBe(false); // the attach touched the same group
    const blocked = await request(app()).post(`/face-ops/${split.body.data.op_id}/undo`).set(MGR);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('CHANGED_SINCE');
    const attachOp = after.find((o: any) => o.kind === 'attach');
    expect((await request(app()).post(`/face-ops/${attachOp.id}/undo`).set(MGR)).status).toBe(200);
    expect((await request(app()).post(`/face-ops/${split.body.data.op_id}/undo`).set(MGR)).body.data).toMatchObject({ moved: 2, skipped: 0 });
  });

  it('refuses a split with nothing picked, a bad id, or every photo', async () => {
    const g = await group(2);
    expect((await request(app()).post(`/faces/${g.id}/split-out`).send({ detection_ids: [] }).set(MGR)).status).toBe(400);
    expect((await request(app()).post(`/faces/${g.id}/split-out`).send({ detection_ids: ['x'] }).set(MGR)).status).toBe(400);
    expect((await request(app()).post(`/faces/${g.id}/split-out`).send({ detection_ids: g.dets }).set(MGR)).body.code).toBe('ONLY_PHOTO');
  });
});

describe('GET /face-people', () => {
  it('counts only confirmed photos of live groups, per person', async () => {
    const [a, b] = [await group(3, { pending: 1 }), await group(2)];
    await q('INSERT INTO face_group_person (face_id, person_id, linked_by) VALUES ($1, $2, $3), ($4, $2, $3)', [a.id, PERSON, 'u1', b.id]);
    const r = await request(app()).get('/face-people').set(MGR);
    expect(r.body.data).toEqual([{ person_id: PERSON, groups: 2, photos: 4, videos: 0 }]);
  });
});

describe('one face with many photos (review M1)', () => {
  it('opens with the first 60 photos and the total, pending ones first; the next page comes with ?offset=', async () => {
    const g = await group(130, { pending: 2 });
    const first = await request(app()).get(`/faces/${g.id}`).set(MGR);
    expect(first.status).toBe(200);
    expect(first.body.data.photos).toHaveLength(60);
    expect(first.body.data).toMatchObject({ photo_total: 130, photos_offset: 0, photos_limit: 60, pending_count: 2 });
    expect(first.body.data.photos.slice(0, 2).map((p: any) => p.review_state)).toEqual(['pending', 'pending']);
    const second = await request(app()).get(`/faces/${g.id}?offset=60`).set(MGR);
    expect(second.body.data.photos).toHaveLength(60);
    const third = await request(app()).get(`/faces/${g.id}?offset=120`).set(MGR);
    expect(third.body.data.photos).toHaveLength(10);
    const ids = [first, second, third].flatMap((r) => r.body.data.photos.map((p: any) => p.detection_id));
    expect(new Set(ids).size).toBe(130); // no photo twice, none missing
  });

  it('a silly offset is clamped, not an error', async () => {
    const g = await group(2);
    expect((await request(app()).get(`/faces/${g.id}?offset=1e999`).set(MGR)).status).toBe(200);
    expect((await request(app()).get('/face-groups?offset=1e999').set(MGR)).status).toBe(200);
    expect((await request(app()).get('/face-ops?offset=-5').set(MGR)).status).toBe(200);
  });
});

describe('attach checks the person with People (review M5)', () => {
  const PERSON3 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e71';
  const withMail = (answer: (url: string, init: any) => Promise<any>) => {
    const a = express();
    a.use(express.json());
    a.use(createFaceGroupsRouter({ db, s3, rekognition: {} as any, bucket: 'library', fetchImpl: answer, sign: async () => 'x', auth: { tenantId: 't', clientId: 'c' } } as any));
    return a;
  };
  const row = (status: string) => ({ ok: true, status: 200, json: async () => ({ data: [{ id: PERSON3, first_name: 'Sam', last_name: 'Testcase', status, merged_into_id: null }] }) });
  beforeEach(() => void (process.env.MAIL_API_URL = 'https://api.test/mail/v1'));
  afterEach(() => void delete process.env.MAIL_API_URL);

  it('attaches an active person, passing the caller\'s own sign-in to People', async () => {
    const g = await group(1);
    const seen: any[] = [];
    const r = await request(withMail(async (url, init) => (seen.push([url, init.headers.Authorization]), row('active')))).post(`/faces/${g.id}/attach`).send({ person_id: PERSON3 }).set({ ...MGR, authorization: 'Bearer abc' });
    expect(r.status).toBe(201);
    expect(seen).toEqual([[`https://api.test/mail/v1/people/lookup?ids=${PERSON3}`, 'Bearer abc']]);
  });

  it('refuses a person People does not know, a merged or deceased one, and fails closed when People cannot be asked', async () => {
    const g = await group(1);
    const attach = (a: express.Express) => request(a).post(`/faces/${g.id}/attach`).send({ person_id: PERSON3 }).set(MGR);
    expect((await attach(withMail(async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) })))).body.code).toBe('PERSON_NOT_FOUND');
    expect((await attach(withMail(async () => row('merged')))).body.code).toBe('PERSON_NOT_USABLE');
    expect((await attach(withMail(async () => row('deceased')))).status).toBe(409);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await attach(withMail(async () => ({ ok: false, status: 500, json: async () => ({}) })))).status).toBe(502);
    expect((await attach(withMail(async () => { throw new Error('network'); }))).status).toBe(502);
    expect((await q('SELECT COUNT(*) AS n FROM face_group_person')).rows[0].n).toBe(0); // nothing was attached on a guess
  });

  it('without MAIL_API_URL the check is off (not enforced until Terraform sets it)', async () => {
    delete process.env.MAIL_API_URL;
    const g = await group(1);
    expect((await request(app()).post(`/faces/${g.id}/attach`).send({ person_id: PERSON3 }).set(MGR)).status).toBe(201);
  });
});

describe('videos on the screens', () => {
  it('a video shows by its poster with when the person is in it; counts split photos and videos', async () => {
    const g = await group(2);
    const vid = randomUUID();
    await q("INSERT INTO media_assets (id, media_type, storage_key, original_name) VALUES ($1, 'video', 'orig/game.mov', 'game.mov')", [vid]);
    await q("INSERT INTO asset_playback (asset_id, playback_key, poster_key, action) VALUES ($1, 'playback/x.mp4', 'posters/x.jpg', 'remux')", [vid]);
    await q(`INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox, media_type, frame_ms, first_ms, last_ms, frames_seen) VALUES ($1, $2, 'v1', '{}', 'video', 12000, 3000, 27000, 6)`, [g.id, vid]);
    const detail = (await request(app()).get(`/faces/${g.id}`).set(MGR)).body.data;
    const v = detail.photos.find((p: any) => p.media_type === 'video');
    expect(v.video).toEqual({ frame_ms: 12000, first_ms: 3000, last_ms: 27000, frames_seen: 6 });
    expect(v.thumb_url).toBe('https://signed/posters/x.jpg'); // never the video file itself
    expect(detail.photo_total).toBe(3);
    expect(detail.photos.filter((p: any) => p.media_type === 'photo').every((p: any) => p.video === null)).toBe(true);
    const list = (await request(app()).get('/face-groups').set(MGR)).body.data[0];
    expect(list).toMatchObject({ photo_count: 2, video_count: 1 });
    await q('INSERT INTO face_group_person (face_id, person_id, linked_by) VALUES ($1, $2, $3)', [g.id, PERSON, 'u1']);
    expect((await request(app()).get('/face-people').set(MGR)).body.data).toEqual([{ person_id: PERSON, groups: 1, photos: 2, videos: 1 }]);
  });
});

describe('one person\'s photos (People page)', () => {
  const OLD = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e80'; // merged into PERSON in People
  const OTHER = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e81';
  const link = (face: string, person: string) => q('INSERT INTO face_group_person (face_id, person_id, linked_by) VALUES ($1, $2, $3)', [face, person, 'u1']);
  const mail = (merged: Record<string, string[]>) => {
    const a = express();
    a.use(express.json());
    const fetchImpl = async (url: string) => {
      const id = new URL(url).searchParams.get('merged_into') as string;
      return { ok: true, status: 200, json: async () => ({ data: (merged[id] ?? []).map((m) => ({ id: m })) }) };
    };
    a.use(createFaceGroupsRouter({ db, s3, rekognition: {} as any, bucket: 'library', fetchImpl, sign: async (_b: string, k: string) => `https://signed/${k}`, auth: { tenantId: 't', clientId: 'c' } } as any));
    return a;
  };
  beforeEach(() => void (process.env.MAIL_API_URL = 'https://api.test/mail/v1'));
  afterEach(() => void delete process.env.MAIL_API_URL);

  it('lists named, confirmed photos 60 a page with a total, including people merged in; never other people, pending or hidden photos', async () => {
    const [mine, merged, other, pend] = [await group(70), await group(5), await group(4), await group(2, { pending: 2 })];
    await link(mine.id, PERSON); await link(merged.id, OLD); await link(other.id, OTHER); await link(pend.id, PERSON);
    await q("UPDATE media_assets SET status = 'deleted' WHERE id = (SELECT asset_id FROM face_detections WHERE id = $1)", [mine.dets[0]]);
    const app2 = mail({ [PERSON]: [OLD] });
    const first = await request(app2).get(`/face-people/${PERSON}/photos`).set(MGR);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ total: 74, groups: 2, videos: 0, offset: 0, limit: 60 });
    expect(first.body.data.photos).toHaveLength(60);
    const second = await request(app2).get(`/face-people/${PERSON}/photos?offset=60`).set(MGR);
    expect(second.body.data.photos).toHaveLength(14);
    const ids = [...first.body.data.photos, ...second.body.data.photos].map((p: any) => p.asset_id);
    expect(new Set(ids).size).toBe(74);
    expect(first.body.data.photos[0].thumb_url).toBe('https://signed/k');
    expect(first.body.data.photos[0].video).toBeNull();
  });

  it('without the merge lookup a merged-in person is not included; a video carries its time and shows by its poster', async () => {
    const g = await group(1); const m = await group(1);
    await link(g.id, PERSON); await link(m.id, OLD);
    const vid = randomUUID();
    await q("INSERT INTO media_assets (id, media_type, storage_key, original_name) VALUES ($1, 'video', 'orig/a.mov', 'a.mov')", [vid]);
    await q("INSERT INTO asset_playback (asset_id, playback_key, poster_key, action) VALUES ($1, 'p.mp4', 'posters/a.jpg', 'remux')", [vid]);
    await q(`INSERT INTO face_detections (face_id, asset_id, rek_face_id, bbox, media_type, frame_ms, first_ms, last_ms) VALUES ($1, $2, 'v', '{}', 'video', 5000, 2000, 9000)`, [g.id, vid]);
    const r = await request(mail({})).get(`/face-people/${PERSON}/photos`).set(MGR);
    expect(r.body.data).toMatchObject({ total: 2, videos: 1 });
    const v = r.body.data.photos.find((p: any) => p.media_type === 'video');
    expect(v).toMatchObject({ video: { frame_ms: 5000, first_ms: 2000, last_ms: 9000 }, thumb_url: 'https://signed/posters/a.jpg' });
  });

  it('an empty person answers an empty page; a bad id is 404; People down is 502 (never half a list); staff only', async () => {
    const r = await request(mail({})).get(`/face-people/${PERSON}/photos`).set(MGR);
    expect(r.body.data).toMatchObject({ photos: [], total: 0 });
    expect((await request(mail({})).get('/face-people/nope/photos').set(MGR)).status).toBe(404);
    const down = express(); down.use(createFaceGroupsRouter({ db, s3, bucket: 'l', fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }), sign: async () => 'x', auth: { tenantId: 't', clientId: 'c' } } as any));
    expect((await request(down).get(`/face-people/${PERSON}/photos`).set(MGR)).status).toBe(502);
    expect((await request(mail({})).get(`/face-people/${PERSON}/photos`).set({ 'x-test-roles': 'viewer' })).status).toBe(403);
  });

  it('ids: the person and the merged-in people that carry a live link, nothing else', async () => {
    const [a, b] = [await group(1), await group(1)];
    await link(a.id, OLD); await link(b.id, OTHER);
    const r = await request(mail({ [PERSON]: [OLD, '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e82'] })).get(`/face-people/${PERSON}/ids`).set(MGR);
    expect(r.body.data.ids).toEqual([OLD]);
  });
});
