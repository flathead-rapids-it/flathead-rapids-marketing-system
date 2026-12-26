// X OAuth 2.0: bearer calls, refresh with single-use rotation, save-before-use, races between processes, a failed save.
// Mocked token endpoint and secret store. No network, fake values only.
import type { FetchFn } from '@frys/ads-core';
import { TOKEN_URL, XTokenManager } from '../../src/adapters/x/oauth2';
import type { XTokenStore, XTokens } from '../../src/adapters/x/oauth2';
import { XClient } from '../../src/adapters/x/http';

const NOW = new Date('2027-01-01T00:00:00Z');
const FUTURE = String(NOW.getTime() + 3600_000);
const PAST = String(NOW.getTime() - 1000);
const APP = { client_id: 'cid_test', client_secret: 'csec_test_SECRET' };
const stale = { ...APP, access_token: 'at_old', refresh_token: 'rt_old_SECRET', expires_at: PAST };
const sleep = async () => undefined;

/** An in-memory secret. `failWrites` makes the next N writes throw. */
class MemStore implements XTokenStore {
  data: Record<string, string>;
  log: string[] = [];
  failWrites = 0;
  constructor(d: Record<string, string>) { this.data = { ...d }; }
  async read() { return { ...this.data }; }
  async write(_lane: string, t: XTokens) {
    this.log.push('write');
    if (this.failWrites > 0) { this.failWrites--; throw new Error('arn:aws:secretsmanager:secret-name-leak'); }
    this.data = { ...this.data, ...t };
  }
}

/** A token endpoint that rotates: it accepts only the current refresh token, like X. */
function endpoint(store: MemStore, order: string[], opts: { current?: { v: string } } = {}) {
  const cur = opts.current ?? { v: store.data.refresh_token };
  let n = 0;
  const bodies: Array<{ headers: Record<string, string>; form: URLSearchParams }> = [];
  const fetch: FetchFn = async (url, init) => {
    if (url === TOKEN_URL) {
      order.push('token');
      const form = new URLSearchParams(init!.body);
      bodies.push({ headers: init!.headers!, form });
      if (form.get('refresh_token') !== cur.v) return { status: 400, headers: { get: () => null }, text: async () => '{"error":"invalid_grant"}' };
      n++;
      cur.v = `rt_new_${n}`;
      return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ token_type: 'bearer', access_token: `at_new_${n}`, refresh_token: cur.v, expires_in: 7200, scope: 'ads.read ads.write offline.access' }) };
    }
    order.push(`api:${init!.headers!.Authorization}`);
    return { status: 200, headers: { get: () => null }, text: async () => '{"data":[]}' };
  };
  return { fetch, bodies, count: () => n };
}

const ctx = (fetch: FetchFn, credentials: Record<string, string>) => ({ fetch, now: () => NOW, credentials, account: { platform_account_id: 'acct', env: 'production' as const } });
const get = { method: 'GET' as const, path: 'accounts', category: 'reads' as const };

describe('X OAuth 2.0 tokens', () => {
  it('a valid access token is sent as a bearer and nothing is refreshed', async () => {
    const store = new MemStore(stale); const order: string[] = [];
    const ep = endpoint(store, order);
    await new XClient({ tokenStore: store, sleep }).call(ctx(ep.fetch, { ...stale, expires_at: FUTURE }), get, { limited: true });
    expect(order).toEqual(['api:Bearer at_old']);
  });

  it('an expired token is refreshed with Basic client auth, saved BEFORE it is used, and the new refresh token is stored', async () => {
    const store = new MemStore(stale); const order: string[] = [];
    store.write = ((orig) => async (l: string, t: XTokens) => { order.push('save'); return orig(l, t); })(store.write.bind(store));
    const ep = endpoint(store, order);
    await new XClient({ tokenStore: store, sleep }).call(ctx(ep.fetch, stale), get, { limited: true });
    expect(order).toEqual(['token', 'save', 'api:Bearer at_new_1']);
    expect(ep.bodies[0].headers.Authorization).toBe(`Basic ${Buffer.from('cid_test:csec_test_SECRET').toString('base64')}`);
    expect(ep.bodies[0].form.get('grant_type')).toBe('refresh_token');
    expect(ep.bodies[0].form.get('refresh_token')).toBe('rt_old_SECRET');
    expect(store.data).toMatchObject({ access_token: 'at_new_1', refresh_token: 'rt_new_1', expires_at: String(NOW.getTime() + 7200_000), client_secret: 'csec_test_SECRET' });
  });

  it('a public client (no secret) sends client_id in the body and no Authorization header', async () => {
    const pub = { client_id: 'cid_test', access_token: 'at_old', refresh_token: 'rt_old_SECRET', expires_at: PAST };
    const store = new MemStore(pub); const ep = endpoint(store, []);
    await new XClient({ tokenStore: store, sleep }).call(ctx(ep.fetch, pub), get, { limited: true });
    expect(ep.bodies[0].headers.Authorization).toBeUndefined();
    expect(ep.bodies[0].form.get('client_id')).toBe('cid_test');
  });

  it('five parallel calls make ONE refresh and all use the new token', async () => {
    const store = new MemStore(stale); const order: string[] = [];
    const ep = endpoint(store, order);
    const c = new XClient({ tokenStore: store, sleep });
    await Promise.all([1, 2, 3, 4, 5].map(() => c.call(ctx(ep.fetch, stale), get, { limited: false })));
    expect(ep.count()).toBe(1);
    expect(order.filter((o) => o === 'api:Bearer at_new_1')).toHaveLength(5);
    expect(store.log).toHaveLength(1);
  });

  it('another process already rotated: the stored token is used and nothing is sent to X', async () => {
    const store = new MemStore({ ...stale, access_token: 'at_other', refresh_token: 'rt_other', expires_at: FUTURE }); const order: string[] = [];
    const ep = endpoint(store, order, { current: { v: 'rt_other' } });
    await new XClient({ tokenStore: store, sleep }).call(ctx(ep.fetch, stale), get, { limited: false });
    expect(order).toEqual(['api:Bearer at_other']);
  });

  it('lost the race: X says invalid_grant but a newer refresh token is stored, so that one is used and nothing is lost', async () => {
    // The snapshot and the first read show the old token. X already rotated it for another process, whose save lands after our first try.
    const store = new MemStore(stale); const order: string[] = [];
    const ep = endpoint(store, order, { current: { v: 'rt_other' } });
    let reads = 0;
    const read = store.read.bind(store);
    store.read = async () => { reads++; if (reads === 3) store.data = { ...store.data, access_token: 'at_other', refresh_token: 'rt_other', expires_at: FUTURE }; return read(); };
    await new XClient({ tokenStore: store, sleep }).call(ctx(ep.fetch, stale), get, { limited: false });
    expect(order).toEqual(['token', 'api:Bearer at_other']);
    expect(store.log).toEqual([]); // we never overwrote the winner's tokens
    expect(store.data.refresh_token).toBe('rt_other');
  });

  it('invalid_grant with the same refresh token stored is auth: reconnect, and nothing is written', async () => {
    const store = new MemStore(stale); const ep = endpoint(store, [], { current: { v: 'rt_other' } });
    const e = await new XClient({ tokenStore: store, sleep }).call(ctx(ep.fetch, stale), get, { limited: true }).catch((x) => x);
    expect(e).toMatchObject({ kind: 'auth', code: 'refresh_rejected' });
    expect(store.log).toEqual([]);
    expect(e.message).not.toMatch(/rt_old_SECRET|csec_test_SECRET/);
  });

  it('a failed save: no API call is made, the error is transient and has no secret name; the next call saves the same tokens without a second refresh', async () => {
    const store = new MemStore(stale); const order: string[] = [];
    const ep = endpoint(store, order);
    store.failWrites = 3; // all three tries
    const c = new XClient({ tokenStore: store, sleep });
    const e = await c.call(ctx(ep.fetch, stale), get, { limited: false }).catch((x) => x);
    expect(e).toMatchObject({ kind: 'transient', code: 'token_save_failed' });
    expect(e.message).not.toMatch(/arn:|at_new_1|rt_new_1/);
    expect(order).toEqual(['token']); // the new access token was NOT used
    // the secret still holds the old (now dead) refresh token; memory holds the new set
    expect(store.data.refresh_token).toBe('rt_old_SECRET');
    await c.call(ctx(ep.fetch, stale), get, { limited: false });
    expect(ep.count()).toBe(1);
    expect(order).toEqual(['token', 'api:Bearer at_new_1']);
    expect(store.data).toMatchObject({ access_token: 'at_new_1', refresh_token: 'rt_new_1' });
  });

  it('a save that fails twice and then works is retried inside the same call', async () => {
    const store = new MemStore(stale); const order: string[] = [];
    const ep = endpoint(store, order);
    store.failWrites = 2;
    await new XClient({ tokenStore: store, sleep }).call(ctx(ep.fetch, stale), get, { limited: false });
    expect(store.log).toHaveLength(3);
    expect(order).toEqual(['token', 'api:Bearer at_new_1']);
  });

  it('an expired token with no store wired is auth, and sends nothing', async () => {
    const order: string[] = []; const ep = endpoint(new MemStore(stale), order);
    await expect(new XClient({ sleep }).call(ctx(ep.fetch, stale), get, { limited: true })).rejects.toMatchObject({ kind: 'auth', code: 'no_token_store' });
    expect(order).toEqual([]);
  });

  it('a token endpoint 429 is rate, a 5xx is transient, and an unreadable secret sends nothing', async () => {
    const store = new MemStore(stale);
    const mk = (status: number): FetchFn => async () => ({ status, headers: { get: () => null }, text: async () => '{}' });
    await expect(new XTokenManager({ store, sleep }).accessToken(ctx(mk(429), stale))).rejects.toMatchObject({ kind: 'rate' });
    await expect(new XTokenManager({ store, sleep }).accessToken(ctx(mk(503), stale))).rejects.toMatchObject({ kind: 'transient' });
    store.read = async () => { throw new Error('boom'); };
    const order: string[] = [];
    await expect(new XTokenManager({ store, sleep }).accessToken(ctx(endpoint(store, order).fetch, stale))).rejects.toMatchObject({ kind: 'transient', code: 'token_read_failed' });
    expect(order).toEqual([]);
  });

  it('missing client_id or tokens is auth before anything is sent', async () => {
    const m = new XTokenManager({ store: new MemStore({}), sleep });
    await expect(m.accessToken(ctx(async () => { throw new Error('no call'); }, { access_token: 'x' }))).rejects.toMatchObject({ kind: 'auth', code: 'missing_credentials' });
  });
});
