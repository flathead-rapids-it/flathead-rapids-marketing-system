// OAuth grant (Google Ads + YouTube upload): same shared flow as Amazon, with offline access. Mocks only: PGlite, in-memory
// secret store, fake fetch. No network, no Google.
import request from 'supertest';

process.env.ENTRA_TENANT_ID = 'tenant';
process.env.ENTRA_CLIENT_ID = 'client';

jest.mock('@frys/auth-middleware', () => ({
  requireAuth: (_c: unknown, role?: string) => (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Sign in' });
    const roles = String(req.headers['x-roles'] ?? 'marketing_manager').split(',').filter(Boolean);
    req.user = { oid: String(req.headers['x-oid']), name: String(req.headers['x-name'] ?? ''), email: '', roles };
    if (role && !roles.includes(role) && !roles.includes('admin')) return res.status(403).json({ code: 'FORBIDDEN', message: 'Insufficient role' });
    next();
  },
}));

import { createCredentialsApp } from '../src/credentials/app';
import { CHANNELS } from '../src/credentials/catalog';
import { grantConfigs } from '../src/credentials/oauth-grant';
import type { SecretStore } from '../src/routes/credentials';
import { CREATOR, LIVE_USER, openDb, resetDb } from './executor/harness';

const CLIENT_ID = 'test-id.apps.googleusercontent.com';
const CLIENT_SECRET = 'SENTINEL-google-client-secret-1';
const CODE = 'SENTINEL-google-code-2';
const REFRESH = '1//SENTINEL-google-refresh-3';
const ACCESS = 'ya29.SENTINEL-google-access-4';
const REDIRECT = 'https://api.example.test/ads/v1/credentials/google/callback';
const PORTAL = 'https://portal.example.test';
const NAME = 'test/google_ads';
const ADWORDS = 'https://www.googleapis.com/auth/adwords';
const UPLOAD = 'https://www.googleapis.com/auth/youtube.upload';

const as = (oid: string, roles: string, name: string) => ({ Authorization: 'Bearer x', 'x-oid': oid, 'x-roles': roles, 'x-name': name });
const admin = as(LIVE_USER, 'admin', 'Carl');
const manager = as(CREATOR, 'marketing_manager', 'Alice');
const names = Object.fromEntries(CHANNELS.map((c) => [c.id, `test/${c.id}`]));

let h: Awaited<ReturnType<typeof openDb>>;
let vault: Map<string, { value: string; at: Date }>;
let fetchLog: Array<{ url: string; body: string }>;
let answer: { status: number; body: any };
let clock: Date;
let app: ReturnType<typeof createCredentialsApp>;

const store: SecretStore = {
  describe: async (n) => ({ hasValue: vault.has(n), changedAt: vault.get(n)?.at.toISOString() ?? null }),
  read: async (n) => vault.get(n)?.value ?? null,
  write: async (n, v) => { vault.set(n, { value: v, at: clock }); },
};

beforeAll(async () => { h = await openDb(); });
beforeEach(async () => {
  await resetDb(h.pg);
  await h.pg.exec('DELETE FROM ad_oauth_state');
  clock = new Date('2026-12-26T12:00:00Z');
  vault = new Map([[NAME, { value: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, customer_id: '1234567890' }), at: clock }]]);
  fetchLog = [];
  answer = { status: 200, body: { access_token: ACCESS, refresh_token: REFRESH, token_type: 'Bearer', expires_in: 3599, scope: `${ADWORDS} ${UPLOAD}` } };
  app = createCredentialsApp({
    db: h.db, secrets: store, secretNames: names, now: () => clock,
    grants: { google: { redirectUri: REDIRECT, region: 'na', portalUrl: PORTAL } },
    fetch: async (url, init) => { fetchLog.push({ url, body: String(init?.body ?? '') }); return { status: answer.status, json: async () => answer.body }; },
  });
});

const start = async () => {
  const r = await request(app).post('/credentials/google/authorize').set(admin).send({});
  expect(r.status).toBe(200);
  const url = new URL(r.body.data.url);
  return { r, url, state: url.searchParams.get('state')! };
};
const back = (q: Record<string, string>) => request(app).get('/credentials/google/callback').query(q).redirects(0);
const everything = async () => JSON.stringify([(await h.db.query('SELECT * FROM ad_audit')).rows, (await h.db.query('SELECT * FROM ad_oauth_state')).rows]);

describe('google authorize', () => {
  it('is admin only', async () => {
    expect((await request(app).post('/credentials/google/authorize').send({})).status).toBe(401);
    expect((await request(app).post('/credentials/google/authorize').set(manager).send({})).status).toBe(403);
  });

  it('asks for offline access and consent, both scopes, the fixed redirect; no secret in the URL', async () => {
    const { r, url, state } = await start();
    expect(Object.keys(r.body.data)).toEqual(['url']);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      access_type: 'offline', prompt: 'consent', client_id: CLIENT_ID, scope: `${ADWORDS} ${UPLOAD}`, response_type: 'code', redirect_uri: REDIRECT, state,
    });
    expect(r.text).not.toContain(CLIENT_SECRET);
  });

  it('shows the return URL on the Google card only', async () => {
    const list = (await request(app).get('/credentials').set(admin)).body.data;
    expect(list.find((c: any) => c.id === 'google_ads').grant).toEqual({ provider: 'google', redirect_uri: REDIRECT, region: 'na' });
    expect(list.filter((c: any) => c.grant).map((c: any) => c.id)).toEqual(['google_ads']);
  });
});

describe('google callback', () => {
  it('trades the code at the Google token host, stores ONLY the refresh token, never shows a token', async () => {
    const { state } = await start();
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`${PORTAL}/settings/credentials/?open=google_ads&connected=google`);
    expect(JSON.parse(vault.get(NAME)!.value)).toEqual({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, customer_id: '1234567890', refresh_token: REFRESH });
    expect(fetchLog).toHaveLength(1);
    expect(fetchLog[0].url).toBe('https://oauth2.googleapis.com/token');
    expect(Object.fromEntries(new URLSearchParams(fetchLog[0].body))).toEqual({ grant_type: 'authorization_code', code: CODE, redirect_uri: REDIRECT, client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
    const all = await everything() + JSON.stringify(r.headers) + r.text;
    for (const s of [CODE, REFRESH, ACCESS, CLIENT_SECRET, state]) expect(all).not.toContain(s);
  });

  it('a replayed callback trades nothing and stores nothing', async () => {
    const { state } = await start();
    expect((await back({ state, code: CODE })).status).toBe(302);
    vault.set(NAME, { value: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET }), at: clock });
    const again = await back({ state, code: CODE });
    expect(again.status).toBe(400);
    expect(fetchLog).toHaveLength(1);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
  });

  it('a forged, unsigned or other-provider state is refused before any call to Google', async () => {
    const { state } = await start();
    const [nonce, exp] = state.split('.');
    for (const bad of ['', 'forged', `${nonce}.${exp}.AAAA`, `${nonce}.${Number(exp) + 60}.${state.split('.')[2]}`]) {
      expect((await back({ state: bad, code: CODE })).status).toBe(400);
    }
    expect(fetchLog).toHaveLength(0);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
  });

  it('an expired state is refused', async () => {
    const { state } = await start();
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await back({ state, code: CODE })).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
  });

  it('stores nothing when Google sends no refresh token', async () => {
    answer = { status: 200, body: { access_token: ACCESS, expires_in: 3599, scope: `${ADWORDS}` } };
    const { state } = await start();
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(502);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
    expect(r.text).not.toContain(ACCESS);
  });

  it('stores nothing when the user left out the Google Ads scope', async () => {
    answer = { status: 200, body: { access_token: ACCESS, refresh_token: REFRESH, scope: UPLOAD } };
    const { state } = await start();
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(502);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
    expect(r.text).not.toContain(REFRESH);
  });

  it('a denied consent stores nothing', async () => {
    const { state } = await start();
    const r = await back({ state, error: 'access_denied' });
    expect(r.status).toBe(400);
    expect(fetchLog).toHaveLength(0);
  });
});

describe('google config', () => {
  it('reads GOOGLE_REDIRECT_URI and ignores a non-https one', () => {
    expect(grantConfigs({ GOOGLE_REDIRECT_URI: REDIRECT, PORTAL_URL: PORTAL })).toEqual({ google: { redirectUri: REDIRECT, region: 'na', portalUrl: PORTAL } });
    expect(grantConfigs({ GOOGLE_REDIRECT_URI: 'http://x.test/cb' })).toEqual({});
  });
});
