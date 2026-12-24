// Skeleton checks: health, preflight before auth, sign-in, geo stub routes. Fake adapter, no network, no database.
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

// A sign-in that behaves like the real one for the cases that matter: no Authorization header is a 401.
let roles: string[] = ['marketing_manager'];
jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Sign in' });
    req.user = { oid: 'a1b2c3d4-0000-4000-8000-00000000aaaa', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    next();
  },
}));

import { FakeAdsAdapter, type ResolveContext } from '@frys/ads-core';
import { sampleGeo } from '@frys/ads-core/testkit';
import { createApp } from '../src/app';
import { buildRegistry } from '../src/adapters/index';

const AUTH = { Authorization: 'Bearer x' };
const adapters = buildRegistry([{ name: 'fake', mod: { createAdapter: () => new FakeAdsAdapter({ platform: 'meta_ads', channels: ['facebook'] }) } }]);
const geo = sampleGeo();

describe('ads-manager skeleton', () => {
  beforeEach(() => { roles = ['marketing_manager']; });

  it('answers /health with no sign-in', async () => {
    const res = await request(createApp({ adapters })).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'ads-manager' });
  });

  it('answers a preflight with 204 and no sign-in, on every route', async () => {
    const app = createApp({ adapters });
    for (const p of ['/health', '/geo/platforms', '/geo/validate', '/geo/resolve', '/anything/else']) {
      const res = await request(app).options(p).set('Origin', 'https://marketing.flatheadrapids.com').set('Access-Control-Request-Method', 'POST');
      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('https://marketing.flatheadrapids.com');
      expect(res.headers['access-control-allow-headers']).toContain('authorization');
    }
  });

  it('gives no CORS headers to an unknown origin', async () => {
    const res = await request(createApp({ adapters })).options('/geo/platforms').set('Origin', 'https://evil.example');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses a call with no sign-in and a role that is too low', async () => {
    const app = createApp({ adapters });
    expect((await request(app).get('/geo/platforms')).status).toBe(401);
    roles = ['volunteer'];
    expect((await request(app).get('/geo/platforms').set(AUTH)).status).toBe(403);
  });

  it('answers 404 JSON for an unknown route', async () => {
    const res = await request(createApp({ adapters })).get('/nope').set(AUTH);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  it('answers 400 for a body that is not JSON', async () => {
    const res = await request(createApp({ adapters })).post('/geo/validate').set(AUTH).set('Content-Type', 'application/json').send('{oops');
    expect(res.status).toBe(400);
  });
});

describe('geo stub routes', () => {
  it('lists what each registered adapter supports', async () => {
    const res = await request(createApp({ adapters })).get('/geo/platforms').set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ platform: 'meta_ads', channels: ['facebook'] });
    expect(res.body.data[0].capabilities).toBeDefined();
  });

  it('validates a neutral geo without any platform call', async () => {
    const app = createApp({ adapters });
    expect((await request(app).post('/geo/validate').set(AUTH).send({ geo })).body).toEqual({ ok: true, issues: [] });
    const bad = await request(app).post('/geo/validate').set(AUTH).send({ geo: { ...geo, rules: [] } });
    expect(bad.body.ok).toBe(false);
    expect((await request(app).post('/geo/validate').set(AUTH).send({})).status).toBe(400);
  });

  it('resolve: 404 with no adapter, 400 for a bad geo, 503 until a context is supplied', async () => {
    const app = createApp({ adapters });
    const post = (body: unknown) => request(app).post('/geo/resolve').set(AUTH).send(body as object);
    expect((await post({ platform: 'google_ads', geo })).status).toBe(404);
    expect((await post({ platform: 'meta_ads', geo: { ...geo, rules: [] } })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    const res = await post({ platform: 'meta_ads', geo });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('NOT_CONFIGURED');
  });

  it('resolve: calls the adapter when a context is supplied', async () => {
    const calls: unknown[] = [];
    const ctx = { guard: async (i: unknown) => { calls.push(i); }, account: { platform_account_id: 'act_1', env: 'sandbox' }, fetch: jest.fn(), now: () => new Date(), credentials: {} } as unknown as ResolveContext;
    const app = createApp({ adapters, resolveContext: async () => ctx });
    const res = await request(app).post('/geo/resolve').set(AUTH).send({ platform: 'meta_ads', geo });
    expect(res.status).toBe(200);
    expect(res.body.data.platform).toBe('meta_ads');
    expect(res.body.data.resolution_hash).toEqual(expect.any(String));
  });
});
