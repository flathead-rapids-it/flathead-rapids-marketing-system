// OAuth grant (Amazon): the authorize URL, the public callback, replay and CSRF. Real migrations on PGlite, an in-memory
// secret store, a fake fetch. No network, no AWS, no Amazon.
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
import { grantConfigs, PROVIDERS } from '../src/credentials/oauth-grant';
import type { SecretStore } from '../src/routes/credentials';
import { CREATOR, LIVE_USER, openDb, resetDb } from './executor/harness';

const CLIENT_ID = 'amzn1.application-oa2-client.TESTID';
const CLIENT_SECRET = 'SENTINEL-client-secret-1';
const CODE = 'SENTINEL-auth-code-2';
const REFRESH = 'Atzr|SENTINEL-refresh-3';
const ACCESS = 'Atza|SENTINEL-access-4';
const REDIRECT = 'https://api.example.test/ads/v1/credentials/amazon/callback';
const PORTAL = 'https://portal.example.test';
const NAME = 'test/amazon_ads';

const as = (oid: string, roles: string, name: string) => ({ Authorization: 'Bearer x', 'x-oid': oid, 'x-roles': roles, 'x-name': name });
const admin = as(LIVE_USER, 'admin', 'Carl');
const manager = as(CREATOR, 'marketing_manager', 'Alice');
const names = Object.fromEntries(CHANNELS.map((c) => [c.id, `test/${c.id}`]));

let h: Awaited<ReturnType<typeof openDb>>;
let vault: Map<string, { value: string; at: Date }>;
let fetchLog: Array<{ url: string; body: string }>;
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
  vault = new Map([[NAME, { value: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, profile_id: '123' }), at: clock }]]);
  fetchLog = [];
  answer = { status: 200, body: { access_token: ACCESS, refresh_token: REFRESH, token_type: 'bearer', expires_in: 3600 } };
  app = createCredentialsApp({
    db: h.db, secrets: store, secretNames: names, now: () => clock,
    grants: { amazon: { redirectUri: REDIRECT, region: 'na', portalUrl: PORTAL } },
    fetch: async (url, init) => { fetchLog.push({ url, body: String(init?.body ?? '') }); return { status: answer.status, json: async () => answer.body }; },
  });
});

const start = async () => {
  const r = await request(app).post('/credentials/amazon/authorize').set(admin).send({});
  expect(r.status).toBe(200);
  const url = new URL(r.body.data.url);
  return { r, url, state: url.searchParams.get('state')! };
};
const back = (q: Record<string, string>) => request(app).get('/credentials/amazon/callback').query(q).redirects(0); // no Authorization header, like a browser coming from Amazon
const rows = async () => (await h.db.query("SELECT actor, action, detail FROM ad_audit WHERE action LIKE 'oauth_grant%' OR action LIKE 'credential_write%' ORDER BY at")).rows;
const everything = async () => JSON.stringify([(await h.db.query('SELECT * FROM ad_audit')).rows, (await h.db.query('SELECT * FROM ad_oauth_state')).rows]);

describe('authorize', () => {
  it('is admin only', async () => {
    expect((await request(app).post('/credentials/amazon/authorize').send({})).status).toBe(401);
    expect((await request(app).post('/credentials/amazon/authorize').set(manager).send({})).status).toBe(403);
  });

  it('answers only the URL, built from config: fixed redirect, scope, code, a state; no secret in it', async () => {
    const { r, url, state } = await start();
    expect(Object.keys(r.body.data)).toEqual(['url']);
    expect(url.origin + url.pathname).toBe('https://www.amazon.com/ap/oa');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID, scope: 'advertising::campaign_management', response_type: 'code', redirect_uri: REDIRECT, state,
    });
    expect(r.text).not.toContain(CLIENT_SECRET);
    expect((await h.db.query('SELECT key, user_id FROM ad_oauth_state')).rows).toHaveLength(1);
    expect(await everything()).not.toContain(state);
  });

  it('ignores a redirect_uri or provider setting sent by the caller', async () => {
    const r = await request(app).post('/credentials/amazon/authorize?redirect_uri=https://evil.test').set(admin).send({ redirect_uri: 'https://evil.test', region: 'eu' });
    expect(new URL(r.body.data.url).searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(r.body.data.url).not.toContain('evil');
  });

  it('uses the regional host from config', async () => {
    const eu = createCredentialsApp({ db: h.db, secrets: store, secretNames: names, grants: { amazon: { redirectUri: REDIRECT, region: 'eu', portalUrl: PORTAL } } });
    const r = await request(eu).post('/credentials/amazon/authorize').set(admin).send({});
    expect(r.body.data.url.startsWith('https://eu.account.amazon.com/ap/oa?')).toBe(true);
  });

  it('refuses when not configured, when the keys are missing, or for an unknown provider', async () => {
    const bare = createCredentialsApp({ db: h.db, secrets: store, secretNames: names });
    expect((await request(bare).post('/credentials/amazon/authorize').set(admin).send({})).status).toBe(503);
    vault.set(NAME, { value: JSON.stringify({ client_id: CLIENT_ID }), at: clock });
    expect((await request(app).post('/credentials/amazon/authorize').set(admin).send({})).status).toBe(409);
    expect((await request(app).post('/credentials/nope/authorize').set(admin).send({})).status).toBe(404);
    expect((await request(app).post('/credentials/constructor/authorize').set(admin).send({})).status).toBe(404);
    expect((await h.db.query('SELECT 1 FROM ad_oauth_state')).rows).toHaveLength(0);
  });

  it('shows the return URL on the Amazon card, and no other card has one', async () => {
    const list = (await request(app).get('/credentials').set(admin)).body.data;
    expect(list.find((c: any) => c.id === 'amazon_ads').grant).toEqual({ provider: 'amazon', redirect_uri: REDIRECT, region: 'na' });
    expect(list.filter((c: any) => c.grant)).toHaveLength(1); // only providers with config show a return URL
  });
});

describe('callback', () => {
  it('trades the code, stores ONLY the refresh token (other keys kept), audits without values, redirects to the portal', async () => {
    const { state } = await start();
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`${PORTAL}/settings/credentials/?open=amazon_ads&connected=amazon`);
    expect(JSON.parse(vault.get(NAME)!.value)).toEqual({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, profile_id: '123', refresh_token: REFRESH });
    expect(fetchLog).toHaveLength(1);
    expect(fetchLog[0].url).toBe('https://api.amazon.com/auth/o2/token');
    expect(Object.fromEntries(new URLSearchParams(fetchLog[0].body))).toEqual({ grant_type: 'authorization_code', code: CODE, redirect_uri: REDIRECT, client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
    expect((await rows()).map((x: any) => [x.actor, x.action])).toEqual([[LIVE_USER, 'oauth_grant_started'], [LIVE_USER, 'credential_write']]);
    const all = await everything() + JSON.stringify(r.headers) + r.text;
    for (const s of [CODE, REFRESH, ACCESS, CLIENT_SECRET, state]) expect(all).not.toContain(s);
    // The card now reads "changed by Carl", status back to unchecked.
    const card = (await request(app).get('/credentials/amazon_ads').set(admin)).body.data;
    expect(card.changed_by).toEqual({ id: LIVE_USER, name: 'Carl' });
    expect(card.status).toBe('unchecked');
  });

  it('REPLAY: the same state a second time is refused and nothing is sent to Amazon again', async () => {
    const { state } = await start();
    expect((await back({ state, code: CODE })).status).toBe(302);
    vault.set(NAME, { value: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET }), at: clock });
    const again = await back({ state, code: 'another-code' });
    expect(again.status).toBe(400);
    expect(fetchLog).toHaveLength(1);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
  });

  it('REPLAY: two callbacks at the same moment trade once', async () => {
    const { state } = await start();
    const [a, b] = await Promise.all([back({ state, code: CODE }), back({ state, code: CODE })]);
    expect([a.status, b.status].sort()).toEqual([302, 400]);
    expect(fetchLog).toHaveLength(1);
  });

  it('CSRF: no state, a made-up state, a tampered state and a state signed with another key do nothing', async () => {
    const { state } = await start();
    const [nonce, exp, mac] = state.split('.');
    const forged = `${nonce}.${exp}.${mac.slice(0, -2)}AA`;
    const made = `abc.${Math.floor(clock.getTime() / 1000) + 600}.xyz`;
    for (const q of [{ code: CODE }, { state: '', code: CODE }, { state: made, code: CODE }, { state: forged, code: CODE }, { state: 'x'.repeat(400), code: CODE }]) {
      const r = await back(q as any);
      expect(r.status).toBe(400);
      expect(r.text).not.toContain(CODE);
    }
    // An attacker with database write access can add an issue row but cannot sign it without the client secret.
    const hash = require('node:crypto').createHash('sha256').update(forged).digest('hex');
    await h.db.query("INSERT INTO ad_oauth_state (key, channel, user_id, expires_at) VALUES ($1, 'amazon_ads', $2, $3)", [`i:${hash}`, LIVE_USER, new Date(clock.getTime() + 600_000).toISOString()]);
    expect((await back({ state: forged, code: CODE })).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
    // The real state still works after all that (a bad try does not burn it).
    expect((await back({ state, code: CODE })).status).toBe(302);
  });

  it('an expired state is refused', async () => {
    const { state } = await start();
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await back({ state, code: CODE })).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
  });

  it('a state is bound to its provider: a state for another channel row is refused', async () => {
    const { state } = await start();
    await h.db.query("UPDATE ad_oauth_state SET channel = 'google_ads'");
    expect((await back({ state, code: CODE })).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
  });

  it('an error from Amazon consumes the state, stores nothing and shows no free text', async () => {
    const { state } = await start();
    const r = await back({ state, error: 'access_denied', error_description: '<script>alert(1)</script>' });
    expect(r.status).toBe(400);
    expect(r.text).toContain('access_denied');
    expect(r.text).not.toContain('<script>');
    expect(fetchLog).toHaveLength(0);
    expect((await rows()).map((x: any) => x.action)).toEqual(['oauth_grant_started', 'oauth_grant_denied']);
    expect((await back({ state, code: CODE })).status).toBe(400); // used
    const s2 = (await start()).state;
    expect((await back({ state: s2, error: '<img src=x>' })).text).not.toContain('<img');
  });

  it('a missing code is refused after the state is used', async () => {
    const { state } = await start();
    expect((await back({ state })).status).toBe(400);
    expect(fetchLog).toHaveLength(0);
  });

  it('Amazon refusing the code stores nothing and leaks nothing', async () => {
    const { state } = await start();
    answer = { status: 400, body: { error: 'invalid_grant', error_description: `bad ${CODE} ${CLIENT_SECRET}` } };
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(502);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
    const all = (await everything()) + r.text;
    for (const s of [CODE, CLIENT_SECRET]) expect(all).not.toContain(s);
    expect((await rows()).find((x: any) => x.action === 'oauth_grant_failed')!.detail).toMatchObject({ reason: 'exchange', http: 400, error: 'invalid_grant' });
  });

  it('a 200 with no refresh token, and a network failure, store nothing', async () => {
    let s = (await start()).state;
    answer = { status: 200, body: { access_token: ACCESS } };
    expect((await back({ state: s, code: CODE })).status).toBe(502);
    s = (await start()).state;
    const down = createCredentialsApp({ db: h.db, secrets: store, secretNames: names, now: () => clock, grants: { amazon: { redirectUri: REDIRECT, region: 'na', portalUrl: PORTAL } }, fetch: async () => { throw new Error(`boom ${CODE}`); } });
    const r = await request(down).get('/credentials/amazon/callback').query({ state: s, code: CODE });
    expect(r.status).toBe(502);
    expect(r.text).not.toContain(CODE);
    expect(JSON.parse(vault.get(NAME)!.value).refresh_token).toBeUndefined();
  });

  it('a failed secret write answers a plain page, audits the failure, and leaks nothing', async () => {
    const { state } = await start();
    failWrite = true;
    const r = await back({ state, code: CODE });
    expect(r.status).toBe(502);
    expect((await rows()).map((x: any) => x.action)).toContain('credential_write_failed');
    for (const s of [CODE, REFRESH, CLIENT_SECRET]) expect(r.text + (await everything())).not.toContain(s);
  });

  it('answers 503 when the provider is not configured and 404 for an unknown one', async () => {
    const bare = createCredentialsApp({ db: h.db, secrets: store, secretNames: names });
    expect((await request(bare).get('/credentials/amazon/callback').query({ state: 'x' })).status).toBe(503);
    expect((await request(app).get('/credentials/nope/callback').query({ state: 'x' })).status).toBe(404);
  });

  it('every page is private: no cache, no referrer, a locked-down content policy', async () => {
    const r = await back({ state: 'nope', code: CODE });
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.text).toContain(`${PORTAL}/settings/credentials/?open=amazon_ads`);
  });
});

describe('config', () => {
  it('reads Terraform settings per provider and ignores a non-https redirect', () => {
    expect(Object.keys(PROVIDERS)).toEqual(['amazon', 'tiktok', 'google', 'x']);
    expect(grantConfigs({ AMAZON_REDIRECT_URI: REDIRECT, AMAZON_LWA_REGION: 'eu', PORTAL_URL: `${PORTAL}/` })).toEqual({ amazon: { redirectUri: REDIRECT, region: 'eu', portalUrl: PORTAL } });
    expect(grantConfigs({ AMAZON_REDIRECT_URI: 'http://x.test/cb' })).toEqual({});
    expect(grantConfigs({ AMAZON_REDIRECT_URI: REDIRECT, AMAZON_LWA_REGION: 'zz' })).toEqual({});
    expect(grantConfigs({})).toEqual({});
  });
});

describe('TikTok (auth_code, JSON token call, access token stored)', () => {
  const TT_REDIRECT = 'https://api.example.test/ads/v1/credentials/tiktok/callback';
  const TT_NAME = 'test/tiktok_ads';
  const TT_SECRET = 'SENTINEL-tt-secret-5';
  const TT_CODE = 'SENTINEL-tt-auth-code-6';
  const TT_TOKEN = 'SENTINEL-tt-access-7';
  let tt: ReturnType<typeof createCredentialsApp>;
  beforeEach(() => {
    vault.set(TT_NAME, { value: JSON.stringify({ app_id: '777', secret: TT_SECRET, advertiser_id: '999' }), at: clock });
    answer = { status: 200, body: { code: 0, message: 'OK', data: { access_token: TT_TOKEN, advertiser_ids: ['999'], scope: [1, 2] } } };
    tt = createCredentialsApp({
      db: h.db, secrets: store, secretNames: names, now: () => clock,
      grants: { tiktok: { redirectUri: TT_REDIRECT, region: 'na', portalUrl: PORTAL } },
      fetch: async (url, init) => { fetchLog.push({ url, body: String(init?.body ?? '') }); return { status: answer.status, json: async () => answer.body }; },
    });
  });
  const go = async () => {
    const r = await request(tt).post('/credentials/tiktok/authorize').set(admin).send({});
    expect(r.status).toBe(200);
    const url = new URL(r.body.data.url);
    return { url, state: url.searchParams.get('state')! };
  };
  const ret = (q: Record<string, string>) => request(tt).get('/credentials/tiktok/callback').query(q).redirects(0);

  it('is admin only and builds the consent URL from config, with no secret in it', async () => {
    expect((await request(tt).post('/credentials/tiktok/authorize').set(manager).send({})).status).toBe(403);
    const { url, state } = await go();
    expect(url.origin + url.pathname).toBe('https://business-api.tiktok.com/portal/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({ app_id: '777', state, redirect_uri: TT_REDIRECT });
    expect(url.toString()).not.toContain(TT_SECRET);
  });

  it('trades auth_code with a JSON body, stores only access_token (other keys kept), leaks nothing', async () => {
    const { state } = await go();
    const r = await ret({ state, auth_code: TT_CODE });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`${PORTAL}/settings/credentials/?open=tiktok_ads&connected=tiktok`);
    expect(JSON.parse(vault.get(TT_NAME)!.value)).toEqual({ app_id: '777', secret: TT_SECRET, advertiser_id: '999', access_token: TT_TOKEN });
    expect(fetchLog).toHaveLength(1);
    expect(fetchLog[0].url).toBe('https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/');
    expect(JSON.parse(fetchLog[0].body)).toEqual({ app_id: '777', secret: TT_SECRET, auth_code: TT_CODE });
    const all = await everything() + JSON.stringify(r.headers) + r.text;
    for (const s of [TT_CODE, TT_TOKEN, TT_SECRET, state]) expect(all).not.toContain(s);
  });

  it('REPLAY: the same state twice trades once', async () => {
    const { state } = await go();
    expect((await ret({ state, auth_code: TT_CODE })).status).toBe(302);
    const again = await ret({ state, auth_code: TT_CODE });
    expect(again.status).toBe(400);
    expect(fetchLog).toHaveLength(1);
  });

  it('FORGED state: none, made up, tampered, or for another user do nothing', async () => {
    const { state } = await go();
    const [n, e] = state.split('.');
    for (const bad of ['', 'abc', `${n}.${e}.AAAA`, `${n}.${Number(e) + 60}.${state.split('.')[2]}`, `x${state}`]) {
      const r = await ret({ state: bad, auth_code: TT_CODE });
      expect(r.status).toBe(400);
    }
    expect(fetchLog).toHaveLength(0);
    expect(JSON.parse(vault.get(TT_NAME)!.value).access_token).toBeUndefined();
    expect((await ret({ state, auth_code: TT_CODE })).status).toBe(302); // a bad try did not burn the real state
  });

  it('a plain `code` parameter is not taken for the auth_code; TikTok refusing stores nothing', async () => {
    const a = await go();
    expect((await ret({ state: a.state, code: TT_CODE })).status).toBe(400);
    const b = await go();
    answer = { status: 200, body: { code: 40001, message: `bad ${TT_CODE}` } };
    const r = await ret({ state: b.state, auth_code: TT_CODE });
    expect(r.status).toBe(502);
    expect(r.text).not.toContain(TT_CODE);
    expect(JSON.parse(vault.get(TT_NAME)!.value).access_token).toBeUndefined();
  });
});
