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

const NOPE = '99999999-9999-4999-8999-999999999999';
let pg: PGlite;
let app: express.Express;
const db = { query: (text: string, params?: unknown[]) => pg.query(text, params as any[]) as Promise<any> };

beforeAll(async () => {
  pg = new PGlite();
  for (const f of readdirSync(join(__dirname, '../src/db/migrations')).sort()) {
    await pg.exec(readFileSync(join(__dirname, '../src/db/migrations', f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
  }
  await pg.exec(PUBLISHED_POSTS_SQL);
  app = express();
  app.use(express.json());
  app.use('/objectives', createObjectivesRouter({ db: db as any, studio: {} as any, publisher: {} as any, authConfig: { tenantId: 't', clientId: 'c' } }));
});
afterAll(() => pg.close());

const as = (method: 'get' | 'post' | 'patch', path: string, roles: string, body?: object) => {
  const r = request(app)[method](`/objectives${path}`).set('authorization', 'Bearer x').set('x-test-roles', roles);
  return body ? r.send(body) : r;
};
const setup = async () => {
  const o = await as('post', '', 'marketing_manager', { name: 'Spring', objective_type: 'signups', goal_statement: 'Drive signups for 2027 Spring assessments', start_date: '2027-01-01' });
  const i = await as('post', `/${o.body.id}/items`, 'marketing_manager', { kind: 'image', channels: ['facebook'], caption: 'one' });
  return { oid: o.body.id as string, id: i.body.id as string };
};

describe('item comments', () => {
  it('answers OPTIONS 204 before auth', async () => {
    const res = await request(app).options(`/objectives/${NOPE}/items/${NOPE}/comments`);
    expect(res.status).toBe(204);
  });
  it('needs a sign-in, and a volunteer gets 403', async () => {
    const { oid, id } = await setup();
    expect((await request(app).post(`/objectives/${oid}/items/${id}/comments`).send({ text: 'hi' })).status).toBe(401);
    expect((await as('post', `/${oid}/items/${id}/comments`, 'volunteer', { text: 'hi' })).status).toBe(403);
  });
  it('writes a comment that shows in history in order', async () => {
    const { oid, id } = await setup();
    const a = await as('post', `/${oid}/items/${id}/comments`, 'marketing_manager', { text: ' Need Saturday photos ' });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ item_id: id, action: 'comment', reason: 'Need Saturday photos' });
    await as('post', `/${oid}/items/${id}/comments`, 'admin', { text: 'Second' });
    const hist = (await as('get', `/${oid}/history`, 'volunteer')).body.data.filter((r: any) => r.action === 'comment');
    expect(hist.map((r: any) => r.reason)).toEqual(['Need Saturday photos', 'Second']);
  });
  it('refuses empty, blank and over-long text, and unknown posts', async () => {
    const { oid, id } = await setup();
    for (const text of ['', '   ', 'x'.repeat(1001), 5 as any]) expect((await as('post', `/${oid}/items/${id}/comments`, 'admin', { text })).status).toBe(400);
    expect((await as('post', `/${oid}/items/${id}/comments`, 'admin', { text: 'x'.repeat(1000) })).status).toBe(201);
    expect((await as('post', `/${oid}/items/${NOPE}/comments`, 'admin', { text: 'hi' })).status).toBe(404);
    expect((await as('post', `/${NOPE}/items/${id}/comments`, 'admin', { text: 'hi' })).status).toBe(404);
  });
});

describe('item edit version check', () => {
  it('refuses a stale write, leaves the row, and returns the current post', async () => {
    const { oid, id } = await setup();
    const first = (await as('get', `/${oid}/items/${id}`, 'volunteer')).body;
    expect((await as('patch', `/${oid}/items/${id}`, 'marketing_manager', { caption: 'two', expected_updated_at: first.updated_at })).status).toBe(200);
    const stale = await as('patch', `/${oid}/items/${id}`, 'marketing_manager', { caption: 'three', expected_updated_at: first.updated_at });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'STALE', current: { id, caption: 'two' } });
    expect((await as('get', `/${oid}/items/${id}`, 'volunteer')).body.caption).toBe('two');
  });
  it('works without the field (old portal builds), and checks the field type', async () => {
    const { oid, id } = await setup();
    expect((await as('patch', `/${oid}/items/${id}`, 'marketing_manager', { caption: 'old client' })).status).toBe(200);
    expect((await as('patch', `/${oid}/items/${id}`, 'marketing_manager', { caption: 'x', expected_updated_at: 'nope' })).status).toBe(400);
  });
  it('keeps caption before and after in history', async () => {
    const { oid, id } = await setup();
    await as('patch', `/${oid}/items/${id}`, 'marketing_manager', { caption: 'two' });
    const edit = (await as('get', `/${oid}/history`, 'volunteer')).body.data.find((r: any) => r.action === 'edited');
    expect(JSON.parse(edit.reason)).toEqual({ caption: { from: 'one', to: 'two' } });
  });
});
