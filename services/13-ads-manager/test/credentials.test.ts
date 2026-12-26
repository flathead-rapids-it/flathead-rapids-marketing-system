// Credentials routes: admin only, metadata only, write-only fields, audit rows without values, checks with a fake fetch.
// Real migrations on PGlite, an in-memory secret store, a fake fetch. No network, no AWS, no secret.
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
import { createApp } from '../src/app';
import { buildRegistry } from '../src/adapters/index';
import { FakeAdsAdapter } from '@frys/ads-core';
import { CHANNELS } from '../src/credentials/catalog';
import { runCheck } from '../src/credentials/checks';
import type { SecretStore } from '../src/routes/credentials';
import { CREATOR, LIVE_USER, openDb, resetDb } from './executor/harness';

const SECRET = 'SENTINEL-sekret-value-7731';
const as = (oid: string, roles: string, name: string) => ({ Authorization: 'Bearer x', 'x-oid': oid, 'x-roles': roles, 'x-name': name });
const admin = as(LIVE_USER, 'admin', 'Carl');
const manager = as(CREATOR, 'marketing_manager', 'Alice');

const names = Object.fromEntries(CHANNELS.map((c) => [c.id, `test/${c.id}`]));
const adapters = buildRegistry([{ name: 'fake', mod: { createAdapter: () => new FakeAdsAdapter() } }]);

let h: Awaited<ReturnType<typeof openDb>>;
let vault: Map<string, { value: string; at: Date }>;
let puts: string[];
let fetchLog: Array<{ url: string; headers?: Record<string, string> }>;
let answers: (url: string) => { status: number; body: any };
let app: ReturnType<typeof createCredentialsApp>;

const store: SecretStore = {
  describe: async (n) => ({ hasValue: vault.has(n), changedAt: vault.get(n)?.at.toISOString() ?? null }),
  read: async (n) => vault.get(n)?.value ?? null,
  write: async (n, v) => { puts.push(n); vault.set(n, { value: v, at: new Date('2026-12-24T10:00:00Z') }); },
};

beforeAll(async () => { h = await openDb(); });
beforeEach(async () => {
  await resetDb(h.pg);
  vault = new Map(); puts = []; fetchLog = [];
  answers = () => ({ status: 404, body: {} });
  app = createCredentialsApp({
    db: h.db, secrets: store, secretNames: names,
    fetch: async (url, init) => { fetchLog.push({ url, headers: init?.headers }); const a = answers(url); return { status: a.status, json: async () => a.body }; },
  });
});

const audit = async () => (await h.db.query("SELECT actor, action, detail, result FROM ad_audit WHERE action IN ('credential_write', 'credential_check') ORDER BY at")).rows;
const put = (id: string, field: string, value: unknown, who = admin) => request(app).put(`/credentials/${id}/fields/${field}`).set(who).send({ value });

describe('who may use it', () => {
  it('answers 401 with no sign-in and 403 for a manager, on every route', async () => {
    for (const [m, p] of [['get', '/credentials'], ['get', '/credentials/meta_ads'], ['put', '/credentials/meta_ads/fields/system_user_token'], ['post', '/credentials/meta_ads/check']] as const) {
      expect((await (request(app) as any)[m](p).send({ value: 'x' })).status).toBe(401);
      expect((await (request(app) as any)[m](p).set(manager).send({ value: 'x' })).status).toBe(403);
    }
    expect(puts).toEqual([]);
  });
  it('lists only channels Terraform named, and 404s others', async () => {
    const small = createCredentialsApp({ db: h.db, secrets: store, secretNames: { meta_ads: 'test/meta_ads' } });
    const list = await request(small).get('/credentials').set(admin);
    expect(list.body.data.map((c: any) => c.id)).toEqual(['meta_ads']);
    expect((await request(small).get('/credentials/x_ads').set(admin)).status).toBe(404);
    expect((await request(app).get('/credentials/nope').set(admin)).status).toBe(404);
  });
  it('answers 503 when no secret store is connected', async () => {
    const bare = createCredentialsApp({ db: h.db, secretNames: names });
    expect((await request(bare).get('/credentials').set(admin)).status).toBe(503);
  });
});

describe('metadata only', () => {
  it('starts as not set, unchecked, with every field absent', async () => {
    const r = await request(app).get('/credentials').set(admin);
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(CHANNELS.length);
    const m = r.body.data.find((c: any) => c.id === 'meta_ads');
    expect(m).toMatchObject({ set: false, status: 'unchecked', changed_at: null, secret_name: 'test/meta_ads' });
    expect(m.fields.every((f: any) => f.present === false)).toBe(true);
  });

  it('a write shows the field as present, who and when, and never the value; the audit row has names only', async () => {
    const w = await put('meta_ads', 'system_user_token', `  ${SECRET}  `);
    expect(w.status).toBe(200);
    expect(JSON.parse(vault.get('test/meta_ads')!.value)).toEqual({ system_user_token: SECRET }); // trimmed, stored server-side
    const view = w.body.data;
    expect(view.set).toBe(true);
    expect(view.changed_at).toBe('2026-12-24T10:00:00.000Z');
    expect(view.changed_by).toEqual({ id: LIVE_USER, name: 'Carl' });
    expect(view.fields.find((f: any) => f.key === 'system_user_token').present).toBe(true);
    const rows = await audit();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: LIVE_USER, action: 'credential_write', detail: { channel: 'meta_ads', field: 'system_user_token' } });
    // The sentinel is nowhere in any answer or audit row.
    const everything = JSON.stringify([w.body, (await request(app).get('/credentials').set(admin)).body, (await h.db.query('SELECT * FROM ad_audit')).rows]);
    expect(everything).not.toContain(SECRET);
  });

  it('a second field is merged into the JSON and keeps the first; a plain secret holds the bare token', async () => {
    await put('google_ads', 'client_id', 'cid');
    await put('google_ads', 'client_secret', SECRET);
    expect(JSON.parse(vault.get('test/google_ads')!.value)).toEqual({ client_id: 'cid', client_secret: SECRET });
    await put('meta_publisher', 'token', SECRET);
    expect(vault.get('test/meta_publisher')!.value).toBe(SECRET);
    const list = (await request(app).get('/credentials').set(admin)).body.data;
    expect(list.find((c: any) => c.id === 'meta_publisher').set).toBe(true);
    expect(list.find((c: any) => c.id === 'google_ads').set).toBe(false); // required fields still missing
  });

  it('refuses bad input and a damaged stored value, and writes nothing', async () => {
    expect((await put('meta_ads', 'system_user_token', '')).status).toBe(400);
    expect((await put('meta_ads', 'system_user_token', 5)).status).toBe(400);
    expect((await put('meta_ads', 'system_user_token', 'a\nb')).status).toBe(400);
    expect((await put('meta_ads', 'system_user_token', 'x'.repeat(5000))).status).toBe(400);
    expect((await put('meta_ads', 'nope', 'x')).status).toBe(404);
    vault.set('test/meta_ads', { value: 'not json', at: new Date() });
    const r = await put('meta_ads', 'ad_account_id', 'act_1');
    expect(r.status).toBe(409);
    expect(puts).toEqual([]);
    expect(JSON.stringify(r.body)).not.toContain('not json');
  });

  it('a failed write answers 502 without the platform text', async () => {
    const broken = createCredentialsApp({ db: h.db, secretNames: names, secrets: { ...store, write: async () => { throw new Error(`AccessDenied for ${SECRET}`); } } });
    const r = await request(broken).put('/credentials/meta_ads/fields/system_user_token').set(admin).send({ value: 'v' });
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
  });
});

describe('check and status', () => {
  const metaAnswers = (url: string) => {
    if (url.includes('/me/permissions')) return { status: 200, body: { data: [{ permission: 'ads_management', status: 'granted' }, { permission: 'ads_read', status: 'granted' }, { permission: 'x_old', status: 'declined' }] } };
    if (url.includes('/me/adaccounts')) return { status: 200, body: { data: [{ account_id: '123', name: 'Flathead', access_token: SECRET }] } };
    return { status: 404, body: {} };
  };

  it('Meta check lists granted scopes and visible ad accounts, sets ok, and a later write resets to unchecked', async () => {
    await put('meta_ads', 'system_user_token', SECRET);
    await put('meta_ads', 'ad_account_id', 'act_123');
    answers = metaAnswers;
    const r = await request(app).post('/credentials/meta_ads/check').set(admin);
    expect(r.status).toBe(200);
    expect(r.body.data.result.status).toBe('ok');
    const facts = Object.fromEntries(r.body.data.result.facts.map((f: any) => [f.label, f.items]));
    expect(facts['Granted permissions']).toEqual(['ads_management', 'ads_read']);
    expect(facts['Ad accounts this token can see']).toEqual(['act_123 (Flathead)']);
    expect(facts['Stored ad account id is visible']).toEqual(['yes']);
    expect(r.body.data.credential.status).toBe('ok');
    expect(fetchLog[0].headers?.authorization).toBe(`Bearer ${SECRET}`); // sent to Meta only, in a header
    expect(fetchLog.every((f) => !f.url.includes(SECRET))).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
    const rows = await audit();
    expect(rows.map((x: any) => x.action)).toEqual(['credential_write', 'credential_write', 'credential_check']);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(rows[2].detail).toMatchObject({ channel: 'meta_ads', status: 'ok' });
    expect((await put('meta_ads', 'ad_account_id', 'act_999')).body.data.status).toBe('unchecked');
  });

  it('an expired Meta token sets needs_auth', async () => {
    await put('meta_ads', 'system_user_token', SECRET);
    answers = () => ({ status: 400, body: { error: { code: 190, message: `token ${SECRET} expired` } } });
    const r = await request(app).post('/credentials/meta_ads/check').set(admin);
    expect(r.body.data.result.status).toBe('needs_auth');
    expect(r.body.data.credential.status).toBe('needs_auth');
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
    expect((await request(app).get('/credentials').set(admin)).body.data.find((c: any) => c.id === 'meta_ads').status).toBe('needs_auth');
  });

  it('Google: a revoked refresh token is needs_auth; a good one shows scopes', async () => {
    for (const [k, v] of Object.entries({ client_id: 'cid', client_secret: SECRET, refresh_token: 'rt-' + SECRET })) await put('google_ads', k, v);
    answers = () => ({ status: 400, body: { error: 'invalid_grant' } });
    expect((await request(app).post('/credentials/google_ads/check').set(admin)).body.data.result.status).toBe('needs_auth');
    answers = (u) => (u.includes('oauth2') ? { status: 200, body: { access_token: 'AT', scope: 'https://www.googleapis.com/auth/adwords' } } : { status: 200, body: { resourceNames: ['customers/1234567890'] } });
    const r = await request(app).post('/credentials/google_ads/check').set(admin);
    expect(r.body.data.result.status).toBe('ok');
    expect(JSON.stringify(r.body)).not.toContain('"AT"');
  });

  it('a check on an empty channel is an error answer, not a platform call', async () => {
    const r = await request(app).post('/credentials/tiktok_ads/check').set(admin);
    expect(r.body.data.result.status).toBe('error');
    expect(fetchLog).toEqual([]);
    expect(r.body.data.credential.status).toBe('unchecked'); // not set, so never shown as ok
  });

  it('X check: never refreshes (a refresh would rotate the single-use token); an expired access token is not an error', async () => {
    const seen: Array<[string, any]> = [];
    const f: any = async (u: string, init: any) => { seen.push([u, init?.headers]); return { status: 200, json: async () => ({ data: [{ id: 'abc', name: 'Acct' }] }) }; };
    const base = { client_id: 'c', client_secret: 's', refresh_token: 'r', access_token: 'at', account_id: 'abc' };
    const expired = await runCheck('x_ads', { ...base, expires_at: '1' }, f);
    expect(expired.status).toBe('ok');
    expect(seen).toEqual([]);
    const live = await runCheck('x_ads', { ...base, expires_at: '4102444800000' }, f);
    expect(live.status).toBe('ok');
    expect(seen).toHaveLength(1);
    expect(seen[0][0]).toContain('/accounts');
    expect(seen[0][1].authorization).toBe('Bearer at');
    const refused: any = async () => ({ status: 401, json: async () => ({}) });
    expect((await runCheck('x_ads', { ...base, expires_at: '4102444800000' }, refused)).status).toBe('needs_auth');
    expect((await runCheck('x_ads', { client_id: 'c' }, f)).status).toBe('error');
  });

  it('every channel has a check that never throws on a dead network', async () => {
    const dead = async () => { throw new Error(`down ${SECRET}`); };
    const full: Record<string, string> = { ...Object.fromEntries(CHANNELS.flatMap((c) => c.fields.map((f) => [f.key, 'v']))), expires_at: '4102444800000' };
    for (const c of CHANNELS) {
      const r = await runCheck(c.id, full, dead as any);
      expect(r.status).toBe('error');
      expect(JSON.stringify(r)).not.toContain(SECRET);
    }
  });

  it('answers the preflight before sign-in, with CORS headers, on each of the four credentials routes', async () => {
    const origin = 'https://marketing.flatheadrapids.com';
    for (const [method, path] of [['GET', '/credentials'], ['GET', '/credentials/meta_ads'], ['PUT', '/credentials/meta_ads/fields/system_user_token'], ['POST', '/credentials/meta_ads/check']]) {
      const r = await request(app).options(path).set('Origin', origin).set('Access-Control-Request-Method', method).set('Access-Control-Request-Headers', 'authorization,content-type');
      expect(r.status).toBe(204);
      expect(r.headers['access-control-allow-origin']).toBe(origin);
      expect(r.headers['access-control-allow-methods']).toContain(method);
      expect(r.headers['access-control-allow-headers']).toContain('authorization');
    }
  });
});

describe('the web API has no credentials routes and no secret access (H2)', () => {
  it('answers 404 for every credentials path, even to an admin', async () => {
    const api = createApp({ adapters, db: h.db });
    for (const p of ['/credentials', '/credentials/meta_ads']) expect((await request(api).get(p).set(admin)).status).toBe(404);
    expect((await request(api).post('/credentials/meta_ads/check').set(admin)).status).toBe(404);
  });
  it('the web API wiring has no Secrets Manager code', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/wire.ts'), 'utf8');
    expect(src).not.toMatch(/secretsmanager|GetSecretValue|PutSecretValue/i);
  });
});

describe('X production and sandbox keys must differ (M4)', () => {
  it('refuses to save a secret value that is already the other X channel, in both directions, and writes nothing', async () => {
    await put('x_ads', 'client_secret', SECRET);
    puts.length = 0;
    const r = await put('x_sandbox', 'client_secret', SECRET);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('WRONG_LANE');
    expect(JSON.stringify(r.body)).not.toContain(SECRET);
    expect((await put('x_sandbox', 'account_id', '1234')).status).toBe(200); // an id may be shared
    expect((await put('x_sandbox', 'client_secret', 'sandbox-key')).status).toBe(200);
    expect((await put('x_ads', 'client_secret', 'sandbox-key')).status).toBe(409);
    expect(puts).toEqual(['test/x_sandbox', 'test/x_sandbox']);
  });
  it('a check refuses a sandbox secret that holds production keys, with no platform call', async () => {
    for (const ch of ['x_ads', 'x_sandbox']) for (const k of ['client_secret', 'refresh_token']) vault.set(`test/${ch}`, { value: JSON.stringify({ ...JSON.parse(vault.get(`test/${ch}`)?.value ?? '{}'), [k]: 'same-' + k }), at: new Date('2026-12-24T10:00:00Z') });
    const r = await request(app).post('/credentials/x_sandbox/check').set(admin);
    expect(r.body.data.result.status).toBe('error');
    expect(r.body.data.result.summary).toContain('other X channel');
    expect(fetchLog).toEqual([]);
  });
});

describe('status follows the secret, and a failed write is recorded (L1, L2)', () => {
  it('a value changed outside the page after the last check reads as unchecked and stale', async () => {
    await put('meta_publisher', 'token', SECRET);
    answers = () => ({ status: 200, body: { data: [] } });
    expect((await request(app).post('/credentials/meta_publisher/check').set(admin)).body.data.credential.status).toBe('ok');
    vault.set('test/meta_publisher', { value: 'other', at: new Date(Date.now() + 10 * 60_000) }); // changed from a terminal, later
    const c = (await request(app).get('/credentials/meta_publisher').set(admin)).body.data;
    expect(c).toMatchObject({ status: 'unchecked', status_stale: true });
  });
  it('a failed Secrets Manager write leaves a credential_write_failed row and keeps the earlier status', async () => {
    await put('meta_publisher', 'token', SECRET);
    answers = () => ({ status: 200, body: { data: [] } });
    await request(app).post('/credentials/meta_publisher/check').set(admin);
    const broken = createCredentialsApp({ db: h.db, secretNames: names, secrets: { ...store, write: async () => { throw new Error('boom'); } } });
    expect((await request(broken).put('/credentials/meta_publisher/fields/token').set(admin).send({ value: 'v2' })).status).toBe(502);
    const rows = (await h.db.query("SELECT action FROM ad_audit WHERE action LIKE 'credential_%' ORDER BY at")).rows.map((x: any) => x.action);
    expect(rows).toEqual(['credential_write', 'credential_check', 'credential_write', 'credential_write_failed']);
    expect((await request(app).get('/credentials/meta_publisher').set(admin)).body.data.status).toBe('ok');
  });
});
