// OAuth grant (X): PKCE S256, Basic client auth, access token + expiry stored with the refresh token, replay, forged and expired state.
// Real migrations on PGlite, an in-memory secret store, a fake fetch. No network, no X.
import { createHash } from 'node:crypto';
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

const CLIENT_ID = 'XCLIENTID_TEST';
const CLIENT_SECRET = 'SENTINEL-x-client-secret-1';
const CODE = 'SENTINEL-x-auth-code-2';
const REFRESH = 'SENTINEL-x-refresh-3';
const ACCESS = 'SENTINEL-x-access-4';
const REDIRECT = 'https://api.example.test/ads/v1/credentials/x/callback';
const PORTAL = 'https://portal.example.test';
const NAME = 'test/x_ads';

const as = (oid: string, roles: string, name: string) => ({ Authorization: 'Bearer x', 'x-oid': oid, 'x-roles': roles, 'x-name': name });
const admin = as(LIVE_USER, 'admin', 'Carl');
const manager = as(CREATOR, 'marketing_manager', 'Alice');
const names = Object.fromEntries(CHANNELS.map((c) => [c.id, `test/${c.id}`]));

let h: Awaited<ReturnType<typeof openDb>>;
let vault: Map<string, { value: string; at: Date }>;
let fetchLog: Array<{ url: string; body: string; headers: Record<string, string> }>;
let answer: { status: number; body: any };
let clock: Date;
let failWrite: boolean;
let app: ReturnType<typeof createCredentialsApp>;

const store: SecretStore = {
  describe: async (n) => ({ hasValue: vault.has(n), changedAt: vault.get(n)?.at.toISOString() ?? null }),
  read: async (n) => vault.get(n)?.value ?? null,
  write: async (n, v) => { if (failWrite) throw new Error(`AccessDenied ${CLIENT_SECRET}`); vault.set(n, { value: v, at: clock }); },
};

beforeAll(async () => { h = await openDb(); });
beforeEach(async () => {
  await resetDb(h.pg);
  await h.pg.exec('DELETE FROM ad_oauth_state');
  clock = new Date('2026-12-26T12:00:00Z');
  failWrite = false;
  vault = new Map([[NAME, { value: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, account_id: 'abc1' }), at: clock }]]);
  fetchLog = [];
  answer = { status: 200, body: { token_type: 'bearer', access_token: ACCESS, refresh_token: REFRESH, expires_in: 7200, scope: 'ads.read ads.write offline.access' } };
  app = createCredentialsApp({
    db: h.db, secrets: store, secretNames: names, now: () => clock,
    grants: { x: { redirectUri: REDIRECT, region: 'na', portalUrl: PORTAL } },
    fetch: async (url, init) => { fetchLog.push({ url, body: String(init?.body ?? ''), headers: (init?.headers ?? {}) as Record<string, string> }); return { status: answer.status, json: async () => answer.body }; },
  });
});

const start = async () => {
  const r = await request(app).post('/credentials/x/authorize').set(admin).send({});
  expect(r.status).toBe(200);
  const url = new URL(r.body.data.url);
  return { r, url, state: url.searchParams.get('state')! };
};
const back = (q: Record<string, string>) => request(app).get('/credentials/x/callback').query(q).redirects(0); // no Authorization header, like a browser coming from X
const everything = async () => JSON.stringify([(await h.db.query('SELECT * FROM ad_audit')).rows, (await h.db.query('SELECT * FROM ad_oauth_state')).rows]);
const stored = () => JSON.parse(vault.get(NAME)!.value);

describe('X authorize', () => {
  it('is admin only', async () => {
    expect((await request(app).post('/credentials/x/authorize').send({})).status).toBe(401);
    expect((await request(app).post('/credentials/x/authorize').set(manager).send({})).status).toBe(403);
  });

  it('answers only the URL, with PKCE S256, the fixed redirect and the scopes; no secret in it', async () => {
    const { r, url, state } = await start();
    expect(Object.keys(r.body.data)).toEqual(['url']);
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    const q = Object.fromEntries(url.searchParams);
    expect(q).toMatchObject({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, state, code_challenge_method: 'S256' });
    expect(q.scope.split(' ')).toEqual(expect.arrayContaining(['ads.read', 'ads.write', 'offline.access']));
    expect(q.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state.length).toBeLessThanOrEqual(500); // X limit
    expect(r.text).not.toContain(CLIENT_SECRET);
    expect((await h.db.query('SELECT 1 FROM ad_oauth_state')).rows).toHaveLength(1);
  });

  it('every start has its own challenge', async () => {
    const a = await start(); const b = await start();
    expect(a.url.searchParams.get('code_challenge')).not.toBe(b.url.searchParams.get('code_challenge'));
  });

  it('needs the client id and secret stored first, and the server config', async () => {
    vault.set(NAME, { value: JSON.stringify({ client_id: CLIENT_ID }), at: clock });
    expect((await request(app).post('/credentials/x/authorize').set(admin).send({})).status).toBe(409);
    const bare = createCredentialsApp({ db: h.db, secrets: store, secretNames: names });
    expect((await request(bare).post('/credentials/x/authorize').set(admin).send({})).status).toBe(503);
  });

  it('shows the return URL on the X card', async () => {
    const list = (await request(app).get('/credentials').set(admin)).body.data;
    expect(list.find((c: any) => c.id === 'x_ads').grant).toEqual({ provider: 'x', redirect_uri: REDIRECT, region: 'na' });
    expect(list.find((c: any) => c.id === 'x_sandbox').grant).toBeUndefined();
  });

  it('is configured by X_REDIRECT_URI, https only', () => {
    expect(grantConfigs({ X_REDIRECT_URI: REDIRECT }).x?.redirectUri).toBe(REDIRECT);
    expect(grantConfigs({ X_REDIRECT_URI: 'http://api.example.test/cb' }).x).toBeUndefined();
    expect(grantConfigs({}).x).toBeUndefined();
  });
});

describe('X callback', () => {
  it('trades the code with Basic auth and the PKCE verifier, stores refresh token, access token and expiry (other keys kept), shows nothing', async () => {
    const { url, state } = await start();
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`${PORTAL}/settings/credentials/?open=x_ads&connected=x`);
    expect(stored()).toEqual({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, account_id: 'abc1', refresh_token: REFRESH, access_token: ACCESS, expires_at: String(clock.getTime() + 7200_000) });
    expect(fetchLog).toHaveLength(1);
    expect(fetchLog[0].url).toBe('https://api.x.com/2/oauth2/token');
    expect(fetchLog[0].headers.authorization).toBe(`Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`);
    const form = Object.fromEntries(new URLSearchParams(fetchLog[0].body));
    expect(form).toMatchObject({ grant_type: 'authorization_code', code: CODE, redirect_uri: REDIRECT });
    // The verifier must hash to the challenge sent to X, and must not be stored anywhere.
    expect(createHash('sha256').update(form.code_verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    const all = (await everything()) + JSON.stringify(r.headers) + r.text;
    for (const s of [CODE, REFRESH, ACCESS, CLIENT_SECRET, state, form.code_verifier]) expect(all).not.toContain(s);
  });

  it('a replay of the same return is refused and makes no second call', async () => {
    const { state } = await start();
    expect((await back({ state, code: CODE })).status).toBe(302);
    const again = await back({ state, code: CODE });
    expect(again.status).toBe(400);
    expect(fetchLog).toHaveLength(1);
  });

  it('a forged, tampered, empty or foreign state is refused before any call', async () => {
    const { state } = await start();
    const [n, e, m] = state.split('.');
    for (const bad of ['', 'forged.123.abc', `${n}.${e}.${m}x`, `${n}.${Number(e) + 1}.${m}`, `${m}.${e}.${n}`, 'a'.repeat(400)]) {
      expect((await back({ state: bad, code: CODE })).status).toBe(400);
    }
    expect((await request(app).get('/credentials/x/callback').query({ code: CODE }).redirects(0)).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
    expect(stored().refresh_token).toBeUndefined();
  });

  it('a state made for Amazon (or a state signed with another secret) does not work on X', async () => {
    const { state } = await start();
    vault.set(NAME, { value: JSON.stringify({ client_id: CLIENT_ID, client_secret: 'changed-secret', account_id: 'abc1' }), at: clock });
    expect((await back({ state, code: CODE })).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
  });

  it('an expired state is refused', async () => {
    const { state } = await start();
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await back({ state, code: CODE })).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
  });

  it('a refusal by X stores nothing', async () => {
    answer = { status: 400, body: { error: 'invalid_request', error_description: `bad ${CODE}` } };
    const { state } = await start();
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(502);
    expect(stored().refresh_token).toBeUndefined();
    expect(r.text + (await everything())).not.toContain(CODE);
  });

  it('an answer with no refresh token (offline.access missing) stores nothing', async () => {
    answer = { status: 200, body: { access_token: ACCESS, expires_in: 7200 } };
    const { state } = await start();
    expect((await back({ state, code: CODE })).status).toBe(502);
    expect(stored().access_token).toBeUndefined();
  });

  it('the person said no: nothing is stored, no token call', async () => {
    const { state } = await start();
    const r = await back({ state, error: 'access_denied' });
    expect(r.status).toBe(400);
    expect(fetchLog).toHaveLength(0);
    expect(stored().refresh_token).toBeUndefined();
  });

  it('a failed save is reported without the secret name or any token', async () => {
    failWrite = true;
    const { state } = await start();
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(502);
    expect(r.text).not.toMatch(new RegExp(`${REFRESH}|${ACCESS}|${CLIENT_SECRET}|test/x_ads`));
  });
});
