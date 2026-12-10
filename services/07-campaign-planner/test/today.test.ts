import express from 'express';
import request from 'supertest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

jest.mock('@frys/auth-middleware', () => ({
  ...jest.requireActual('@frys/auth-middleware'),
  requireAuth: () => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED' });
    req.user = { oid: '00000000-0000-4000-8000-0000000000aa', roles: String(req.headers['x-test-roles'] ?? '').split(',').filter(Boolean) };
    next();
  },
}));

import { createObjectivesRouter } from '../src/objectives/router';
import { PUBLISHED_POSTS_SQL } from './publishedPosts';

const ME = '00000000-0000-4000-8000-0000000000aa';
let pg: PGlite;
let app: express.Express;
let queries = 0;
const db = { query: (text: string, params?: unknown[]) => { queries += 1; return pg.query(text, params as any[]) as Promise<any>; } };

beforeAll(async () => {
  pg = new PGlite();
  for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
    await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
  }
  // Owned by the Publisher; the Planner only reads it.
  await pg.exec(PUBLISHED_POSTS_SQL);
  app = express();
  app.use(express.json());
  app.use('/objectives', createObjectivesRouter({ db: db as any, studio: {} as any, publisher: {} as any, authConfig: { tenantId: 't', clientId: 'c' } }));
});
afterAll(() => pg.close());

const get = (path: string, roles = 'volunteer') => request(app).get(`/objectives${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles);
const post = (path: string, roles: string, body: object) => request(app).post(`/objectives${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles).send(body);

async function objective(name: string) {
  const o = await post('', 'marketing_manager', { name, objective_type: 'signups', goal_statement: 'Drive signups for 2027 Spring assessments', start_date: '2027-01-01' });
  return o.body.id as string;
}
async function item(oid: string, caption: string, state: string) {
  const i = await post(`/${oid}/items`, 'marketing_manager', { kind: 'image', channels: ['facebook'], caption });
  await pg.query('UPDATE media_items SET state = $2 WHERE id = $1', [i.body.id, state]);
  return i.body.id as string;
}
const sched = (oid: string, id: string, channel: string, when: string, state: string, result: object | null = null) =>
  pg.query(
    `INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, dry_run, scheduled_by, result) VALUES ($1, $2, $3, ${when}, $4, TRUE, $5, $6::jsonb)`,
    [id, channel, oid, state, ME, result ? JSON.stringify(result) : null]
  );

describe('preflight and roles', () => {
  it.each(['/today', '/calendar', '/items'])('answers OPTIONS 204 before auth on %s', async (p) => {
    expect((await request(app).options(`/objectives${p}`)).status).toBe(204);
  });
  it.each(['/today', '/calendar?from=2027-01-01&to=2027-01-08', '/items?state=pending_approval'])('needs a sign-in on %s', async (p) => {
    expect((await request(app).get(`/objectives${p}`)).status).toBe(401);
  });
  it.each(['/today', '/calendar?from=2027-01-01&to=2027-01-08', '/items?state=pending_approval'])('refuses a caller with no team role on %s', async (p) => {
    expect((await get(p, 'stranger')).status).toBe(403);
  });
  it('lets a volunteer read all three', async () => {
    for (const p of ['/today', '/calendar?from=2027-01-01&to=2027-01-08', '/items?state=pending_approval']) expect((await get(p)).status).toBe(200);
  });
});

describe('today', () => {
  it('groups next up, just posted, failed and held posts, and counts pending', async () => {
    const oid = await objective('Today A');
    const next = await item(oid, 'next', 'approved');
    const done = await item(oid, 'done', 'posted');
    const failed = await item(oid, 'failed', 'approved');
    const held = await item(oid, 'held', 'approved');
    const quiet = await item(oid, 'plain cancel', 'approved');
    await item(oid, 'waiting', 'pending_approval');
    await sched(oid, next, 'facebook', `NOW() + INTERVAL '2 hours'`, 'scheduled');
    await sched(oid, done, 'facebook', `NOW() - INTERVAL '3 hours'`, 'done', { ok: true });
    await sched(oid, failed, 'facebook', `NOW() - INTERVAL '5 days'`, 'failed', { message: 'Meta said no' });
    await sched(oid, held, 'facebook', `NOW() - INTERVAL '1 hour'`, 'cancelled', { code: 'PAUSED', held: true, message: 'Held while paused' });
    await sched(oid, quiet, 'facebook', `NOW() - INTERVAL '1 hour'`, 'cancelled', { code: 'NOT_APPROVED' });
    const res = await get(`/today?objective_id=${oid}`);
    expect(res.status).toBe(200);
    expect(res.body.next_up.map((r: any) => r.item_id)).toEqual([next]);
    expect(res.body.just_posted.map((r: any) => r.item_id)).toEqual([done]);
    expect(res.body.needs_you.map((r: any) => [r.item_id, r.held]).sort()).toEqual([[failed, false], [held, true]].sort());
    expect(res.body.pending_count).toBe(1);
    expect(res.body.next_up[0]).toMatchObject({ objective_name: 'Today A', caption_start: 'next', dry_run: true });
  });
  it('drops a post whose live copy was deleted, keeps a live one, shows Deleted in history, and lets a manager remove it', async () => {
    const oid = await objective('Today Del');
    const gone = await item(oid, 'gone', 'posted');
    const live = await item(oid, 'live', 'posted');
    await sched(oid, gone, 'facebook', `NOW() - INTERVAL '2 hours'`, 'done', { ok: true });
    await sched(oid, live, 'facebook', `NOW() - INTERVAL '2 hours'`, 'done', { ok: true });
    await pg.query(`INSERT INTO published_posts (campaign_id, post_id, channel, status) VALUES ($1, $2, 'facebook', 'deleted'), ($1, $3, 'facebook', 'published')`, [oid, gone, live]);
    const res = await get(`/today?objective_id=${oid}`);
    expect(res.body.just_posted.map((r: any) => r.item_id)).toEqual([live]);
    const hist = await get(`/${oid}/history`);
    expect(hist.body.data.filter((e: any) => e.action === 'post_deleted').map((e: any) => e.item_id)).toEqual([gone]);
    expect((await get(`/${oid}/items/${gone}/history`)).body.data.map((e: any) => e.action)).toContain('post_deleted');
    // A live post cannot be removed; a volunteer cannot remove; the deleted one can.
    expect((await post(`/${oid}/items/${live}/remove`, 'marketing_manager', {})).status).toBe(409);
    expect((await post(`/${oid}/items/${gone}/remove`, 'volunteer', {})).status).toBe(403);
    expect((await post(`/${oid}/items/${gone}/remove`, 'marketing_manager', {})).body.state).toBe('removed');
    expect((await get(`/${oid}/items`)).body.data.map((i: any) => i.id)).toEqual([live]);
    expect((await get(`/${oid}/history`)).body.data.map((e: any) => e.action)).toContain('removed');
    expect((await request(app).options(`/objectives/${oid}/items/${gone}/remove`)).status).toBe(204);
  });
  it('answers an empty list with the pending count', async () => {
    const oid = await objective('Today B');
    await item(oid, 'waiting', 'pending_approval');
    const res = await get(`/today?objective_id=${oid}`);
    expect(res.body).toMatchObject({ needs_you: [], next_up: [], just_posted: [], pending_count: 1, truncated: false });
  });
  it('answers 304 for the same If-None-Match, and a new ETag after a change', async () => {
    const oid = await objective('Today C');
    const first = await get(`/today?objective_id=${oid}`);
    expect(first.headers.etag).toBeTruthy();
    expect((await get(`/today?objective_id=${oid}`).set('if-none-match', first.headers.etag)).status).toBe(304);
    await item(oid, 'new', 'pending_approval');
    const after = await get(`/today?objective_id=${oid}`).set('if-none-match', first.headers.etag);
    expect(after.status).toBe(200);
    expect(after.headers.etag).not.toBe(first.headers.etag);
  });
  it('refuses a bad objective_id', async () => {
    expect((await get('/today?objective_id=nope')).status).toBe(400);
  });
  it('runs one query for 200 rows', async () => {
    const oid = await objective('Today D');
    await pg.query(
      `INSERT INTO media_items (id, objective_id, kind, channels, caption, state, created_by)
       SELECT gen_random_uuid(), $1, 'image', '["facebook","instagram"]', 'p' || n, 'approved', $2 FROM generate_series(1, 100) AS n`,
      [oid, ME]
    );
    await pg.query(
      `INSERT INTO media_item_schedules (item_id, channel, objective_id, scheduled_at, state, scheduled_by)
       SELECT i.id, c, i.objective_id, NOW() + INTERVAL '1 hour', 'scheduled', $2 FROM media_items i, unnest(ARRAY['facebook','instagram']) AS c WHERE i.objective_id = $1`,
      [oid, ME]
    );
    queries = 0;
    const res = await get(`/today?objective_id=${oid}`);
    expect(res.body.next_up).toHaveLength(200);
    expect(queries).toBe(1);
  });
});

describe('calendar', () => {
  it('returns rows in the range only, and hides cancelled rows', async () => {
    const oid = await objective('Cal A');
    const a = await item(oid, 'in', 'approved');
    const b = await item(oid, 'out', 'approved');
    const c = await item(oid, 'cancelled', 'approved');
    await sched(oid, a, 'facebook', `'2027-03-10T15:00:00Z'`, 'scheduled');
    await sched(oid, b, 'facebook', `'2027-04-10T15:00:00Z'`, 'scheduled');
    await sched(oid, c, 'facebook', `'2027-03-11T15:00:00Z'`, 'cancelled');
    queries = 0;
    const res = await get(`/calendar?from=2027-03-01&to=2027-04-01&objective_id=${oid}`);
    expect(queries).toBe(1);
    expect(res.body.data.map((r: any) => r.item_id)).toEqual([a]);
    expect(res.body).toMatchObject({ truncated: false });
    expect(res.body.data[0]).toMatchObject({ channel: 'facebook', state: 'scheduled', dry_run: true });
  });
  it('limits the range to 62 days and checks the dates', async () => {
    expect((await get('/calendar?from=2027-01-01&to=2027-03-04')).status).toBe(200);
    expect((await get('/calendar?from=2027-01-01&to=2027-03-05')).status).toBe(400);
    expect((await get('/calendar?from=2027-01-08&to=2027-01-01')).status).toBe(400);
    expect((await get('/calendar?from=x&to=2027-01-01')).status).toBe(400);
    expect((await get('/calendar')).status).toBe(400);
    expect((await get('/calendar?from=2027-01-01&to=2027-01-08&objective_id=zzz')).status).toBe(400);
  });
  it('answers 304 for the same If-None-Match', async () => {
    const first = await get('/calendar?from=2027-05-01&to=2027-05-08');
    expect((await get('/calendar?from=2027-05-01&to=2027-05-08').set('if-none-match', first.headers.etag)).status).toBe(304);
  });
});

describe('approval queue', () => {
  it('lists waiting posts newest first with objective, planned time and one query', async () => {
    const oid = await objective('Appr A');
    const old = await item(oid, 'older', 'pending_approval');
    await pg.query(`UPDATE media_items SET updated_at = NOW() - INTERVAL '2 days' WHERE id = $1`, [old]);
    const fresh = await item(oid, 'newer', 'pending_approval');
    await item(oid, 'draft', 'draft');
    await sched(oid, fresh, 'facebook', `NOW() + INTERVAL '1 day'`, 'scheduled');
    queries = 0;
    const res = await get(`/items?state=pending_approval&objective_id=${oid}`);
    expect(queries).toBe(1);
    expect(res.body.total).toBe(2);
    expect(res.body.data.map((r: any) => r.item_id)).toEqual([fresh, old]);
    expect(res.body.data[0]).toMatchObject({ objective_name: 'Appr A', caption_start: 'newer', channels: ['facebook'], submitter: ME });
    expect(res.body.data[0].planned_at).toBeTruthy();
    expect(res.body.data[1].planned_at).toBeNull();
  });
  it('pages, caps the limit, and refuses other states', async () => {
    const oid = await objective('Appr B');
    for (let n = 0; n < 3; n += 1) await item(oid, `w${n}`, 'pending_approval');
    const page = await get(`/items?state=pending_approval&objective_id=${oid}&limit=2&offset=2`);
    expect(page.body.data).toHaveLength(1);
    expect((await get('/items?state=draft')).status).toBe(400);
    expect((await get('/items')).status).toBe(400);
    expect((await get('/items?state=pending_approval&limit=0')).status).toBe(400);
  });
  it('is not read as an objective id', async () => {
    expect((await get('/items?state=pending_approval')).body).toHaveProperty('data');
    expect((await get('/today')).body).toHaveProperty('needs_you');
  });
});

describe('objective list counts', () => {
  it('adds incomplete, rejected and next time', async () => {
    const oid = await objective('List A');
    await item(oid, '', 'draft');
    await item(oid, 'no photo', 'draft');
    await item(oid, 'no', 'rejected');
    const ok = await item(oid, 'sched', 'approved');
    await sched(oid, ok, 'facebook', `NOW() + INTERVAL '1 day'`, 'scheduled');
    const row = (await get('?limit=100')).body.data.find((r: any) => r.id === oid);
    expect(row).toMatchObject({ incomplete_count: 2, rejected_count: 1 });
    expect(row.next_at).toBeTruthy();
  });
});
