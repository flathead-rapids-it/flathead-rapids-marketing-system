// X Ads adapter against an in-memory, sandbox-shaped fixture. No real call, no real credential.
import { AdsError, AdsPartialCreateError, compareStored } from '@frys/ads-core';
import type { AdsAdapter, AdPlan, FetchFn } from '@frys/ads-core';
import {
  runAdsAdapterContract, samplePlan, sampleGeo, FLATHEAD_CITY, EXCLUDE_ZIP, MT_REGION, HOME_RADIUS, activateContext, asReadContext, killContext, makeTestContext,
} from '@frys/ads-core/testkit';
import { XAdsAdapter } from '../../src/adapters/x/adapter';
import { createAdapter } from '../../src/adapters/x/index';
import { RATE_WINDOWS, XClient, assertSandboxBase } from '../../src/adapters/x/http';
import { ACCOUNT, XFixture } from './x-fixture';

const SECRETS = { client_id: 'cid_test_0001', client_secret: 'csec_test_SECRET_0002', access_token: 'at_test_0003', refresh_token: 'rt_test_SECRET_0004', expires_at: '4102444800000', funding_instrument_id: 'fi_test_1' };

/** The testkit contexts carry no credentials; give every context the fake ones, like the executor would. */
function withCreds<T extends AdsAdapter>(a: T, creds: Record<string, string> = SECRETS): T {
  return new Proxy(a, {
    get(t, p) {
      const v = (t as any)[p];
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => v.apply(t, args.map((x) => (x && typeof x === 'object' && 'fetch' in x && 'now' in x ? { ...(x as object), credentials: creds } : x)));
    },
  });
}

const base = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({
  platform: 'x_ads', channels: ['x_promoted_posts'], objective_type: 'traffic', account: { platform_account_id: ACCOUNT, env: 'sandbox' },
  geo: sampleGeo([FLATHEAD_CITY, { id: 'rule-zip-in', mode: 'include', kind: 'postal_list', label: 'Zips', postal_list: { country: 'US', codes: ['59901'] } }], { languages: ['en'] }),
  ...over,
});

// --------------------------------------------------------------------------------- the shared contract kit

let fx: XFixture;
runAdsAdapterContract('x_ads (excludes unverified)', {
  make: () => { fx = new XFixture(); return { adapter: withCreds(new XAdsAdapter()), fetch: fx.fetch }; },
  plan: base(),
  addForeignActive: () => fx.addActiveCampaign(),
});
runAdsAdapterContract('x_ads (excludes verified)', {
  make: () => { fx = new XFixture(); return { adapter: withCreds(new XAdsAdapter({ exclusionVerified: true })), fetch: fx.fetch }; },
  plan: base({ geo: sampleGeo([FLATHEAD_CITY, EXCLUDE_ZIP], { languages: ['en', 'es'] }) }),
  replacementGeo: sampleGeo([MT_REGION, { ...EXCLUDE_ZIP, id: 'rule-zip-ex2' }]),
  addForeignActive: () => fx.addActiveCampaign(),
});

// --------------------------------------------------------------------------------- specifics

function setup(over: Partial<AdPlan> = {}, opts: ConstructorParameters<typeof XAdsAdapter>[0] = {}) {
  const f = new XFixture();
  const adapter = withCreds(new XAdsAdapter(opts));
  const plan = base(over);
  const t = makeTestContext(plan, f.fetch);
  return { f, adapter, plan, t };
}
async function prepared(over: Partial<AdPlan> = {}, opts: ConstructorParameters<typeof XAdsAdapter>[0] = {}) {
  const s = setup(over, opts);
  const resolved = await s.adapter.resolve(s.plan.geo, s.t.ctx);
  const plan = { ...s.plan, approved_resolution_hash: resolved.resolution_hash };
  return { ...s, resolved, plan };
}

describe('X adapter: lane and base URL', () => {
  it('sandbox plans call only the sandbox host, every call is signed', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    await adapter.create(plan, resolved, t.ctx);
    expect(f.calls.length).toBeGreaterThan(5);
    expect(new Set(f.calls.map((c) => c.host))).toEqual(new Set(['ads-api-sandbox.x.com']));
    expect(f.calls.every((c) => /^Bearer at_test_0003$/.test(c.auth))).toBe(true);
    for (const c of f.calls) for (const s of Object.values(SECRETS)) if (s.includes('SECRET')) expect(c.auth).not.toContain(s);
  });

  it('production accounts use ads-api.x.com, whatever the sandbox setting says', async () => {
    const f = new XFixture('ads-api.x.com');
    const adapter = withCreds(new XAdsAdapter({ sandboxBaseUrl: 'https://sandbox.example.test/12' }));
    const plan = base({ account: { platform_account_id: ACCOUNT, env: 'production' } });
    const t = makeTestContext(plan, f.fetch);
    await adapter.resolve(plan.geo, t.ctx);
    expect(new Set(f.calls.map((c) => c.host))).toEqual(new Set(['ads-api.x.com']));
  });

  it('a configured sandbox base is used for sandbox accounts, and cannot be the production host or plain http', async () => {
    const f = new XFixture('sandbox.example.test');
    const adapter = withCreds(new XAdsAdapter({ sandboxBaseUrl: 'https://sandbox.example.test/12/' }));
    const plan = base();
    await adapter.resolve(plan.geo, makeTestContext(plan, f.fetch).ctx);
    expect(f.calls[0].host).toBe('sandbox.example.test');
    expect(() => assertSandboxBase('https://ads-api.x.com/12')).toThrow('production host');
    expect(() => assertSandboxBase('http://ads-api-sandbox.x.com/12')).toThrow('https');
    expect(() => new XAdsAdapter({ sandboxBaseUrl: 'https://ads-api.x.com/12' })).toThrow();
  });

  it('createAdapter() reads the two non-secret switches from the environment', () => {
    const adapter = createAdapter();
    expect(adapter.platform).toBe('x_ads');
    expect(adapter.capabilities.geo.city.exclude).toBe('approximated');
  });

  it('missing credentials fail as auth before any request', async () => {
    const { f, plan, t } = setup();
    const bare = new XAdsAdapter();
    await expect(bare.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'auth', code: 'missing_credentials' });
    expect(f.calls).toEqual([]);
  });
});

describe('X adapter: what it will not do', () => {
  it('radius is unsupported: supports() says so with a reason, resolve() marks it, create() refuses', async () => {
    const { f, adapter, plan, t } = setup({ geo: sampleGeo([FLATHEAD_CITY, HOME_RADIUS]) });
    const sup = adapter.supports(plan);
    expect(sup.unsupported).toBe(true);
    expect(sup.rules.find((r) => r.kind === 'radius')).toMatchObject({ fidelity: 'unsupported', reason: expect.stringContaining('radius') });
    const resolved = await adapter.resolve(plan.geo, t.ctx);
    expect(resolved.rules.find((r) => r.kind === 'radius')).toMatchObject({ fidelity: 'unsupported', places: [] });
    await expect(adapter.create({ ...plan, approved_resolution_hash: resolved.resolution_hash }, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    expect(f.writes()).toEqual([]);
  });

  it('exclusion is approximated until verified: supports() flags it and create() refuses even when approved', async () => {
    const { f, adapter, plan, resolved, t } = await prepared({ geo: sampleGeo([FLATHEAD_CITY, EXCLUDE_ZIP]) });
    expect(adapter.capabilities.geo.postal_list.exclude).toBe('approximated');
    const sup = adapter.supports(plan);
    expect(sup.rules.find((r) => r.mode === 'exclude')).toMatchObject({ fidelity: 'approximated', reason: expect.stringContaining('NE') });
    expect(sup.needs_ack).toBe(true);
    expect(resolved.rules.find((r) => r.mode === 'exclude')?.fidelity).toBe('approximated');
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused', message: expect.stringContaining('excludes must be exact') });
    expect(f.writes()).toEqual([]);
  });

  it('people_in_or_interested is unsupported; people_in_area needs approval', () => {
    const { adapter, plan } = setup();
    expect(adapter.supports({ ...plan, geo: { ...plan.geo, audience_presence: 'people_in_or_interested' } }).unsupported).toBe(true);
    expect(adapter.supports(plan).audience_presence.fidelity).toBe('approximated');
  });

  it('refuses special ad categories and objectives it cannot map', () => {
    const { adapter, plan } = setup();
    expect(adapter.supports({ ...plan, special_ad_categories: ['housing'] }).plan_issues.map((i) => i.code)).toContain('special_ad_category_unsupported');
    expect(adapter.supports({ ...plan, objective_type: 'app_installs' }).plan_issues.map((i) => i.code)).toContain('bad_objective');
  });

  it('refuses a plan whose worst case is over max_total_cents, with no write', async () => {
    const { f, adapter, plan, resolved, t } = await prepared({ max_total_cents: 900 });
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'over_cap' });
    expect(f.writes()).toEqual([]);
  });

  it('refuses without a funding instrument', async () => {
    const f = new XFixture();
    const adapter = withCreds(new XAdsAdapter(), { ...SECRETS, funding_instrument_id: '' });
    const plan = base();
    const t = makeTestContext(plan, f.fetch);
    const resolved = await adapter.resolve(plan.geo, t.ctx);
    await expect(adapter.create({ ...plan, approved_resolution_hash: resolved.resolution_hash }, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'no_funding_instrument' });
    expect(f.writes()).toEqual([]);
  });

  it('a language X does not list is unresolved and refuses create', async () => {
    const { f, adapter, plan, t } = setup({ geo: { ...base().geo, languages: ['en', 'tlh'] } });
    const resolved = await adapter.resolve(plan.geo, t.ctx);
    expect(resolved.languages).toMatchObject({ fidelity: 'unresolved', platform_ids: ['en'] });
    await expect(adapter.create({ ...plan, approved_resolution_hash: resolved.resolution_hash }, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'language_unresolved' });
    expect(f.writes()).toEqual([]);
  });
});

describe('X adapter: resolve', () => {
  const city = (name: string, region?: string) => ({ ...FLATHEAD_CITY, id: 'c1', label: name, city: { country: 'US', name, ...(region ? { region } : {}) } });

  it('an ambiguous city is unresolved, never a guess; the region disambiguates', async () => {
    const { adapter, plan, t } = setup();
    const amb = await adapter.resolve(sampleGeo([city('Columbia')]), t.ctx);
    expect(amb.rules[0]).toMatchObject({ fidelity: 'unresolved', places: [] });
    expect(amb.rules[0].note).toContain('2 X places');
    const ok = await adapter.resolve(sampleGeo([city('Columbia', 'MO')]), t.ctx);
    expect(ok.rules[0]).toMatchObject({ fidelity: 'exact', places: [{ platform_id: 'loc_columbia_mo' }] });
    expect(plan).toBeTruthy();
  });

  it('a postal list resolves all codes or none', async () => {
    const { adapter, t } = setup();
    const zips = (codes: string[]) => sampleGeo([FLATHEAD_CITY, { id: 'z', mode: 'include', kind: 'postal_list', label: 'z', postal_list: { country: 'US', codes } }]);
    const good = await adapter.resolve(zips(['59901', '59904']), t.ctx);
    expect(good.rules[1].places.map((p) => p.platform_id)).toEqual(['loc_59901', 'loc_59904']);
    const bad = await adapter.resolve(zips(['59901', '00000']), t.ctx);
    expect(bad.rules[1]).toMatchObject({ fidelity: 'unresolved', places: [] });
    expect(bad.rules[1].note).toContain('00000');
  });

  it('a metro is only ever approximated, and country and region resolve exactly', async () => {
    const { adapter, t } = setup();
    const r = await adapter.resolve(sampleGeo([
      { id: 'd', mode: 'include', kind: 'dma', label: 'Missoula', dma: { code: '762' } },
      { id: 'c', mode: 'include', kind: 'country', label: 'United States', country: { iso2: 'US' } },
      MT_REGION,
    ]), t.ctx);
    expect(r.rules.map((x) => [x.kind, x.fidelity])).toEqual([['dma', 'approximated'], ['country', 'exact'], ['region', 'exact']]);
  });

  it('postal_list over the cap is reported by supports(), not truncated', () => {
    const { adapter, plan } = setup();
    const codes = Array.from({ length: 101 }, (_, i) => String(59000 + i));
    const rep = adapter.supports({ ...plan, geo: sampleGeo([FLATHEAD_CITY, { id: 'z', mode: 'include', kind: 'postal_list', label: 'z', postal_list: { country: 'US', codes } }]) });
    expect(rep.rules[1]).toMatchObject({ fidelity: 'unsupported' });
  });
});

describe('X adapter: create', () => {
  it('sends PAUSED at campaign and line item, never ACTIVE, with a total cap and micro amounts', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const posts = f.writes();
    expect(posts.map((c) => c.path)).toEqual([`accounts/${ACCOUNT}/campaigns`, `accounts/${ACCOUNT}/line_items`, `batch/accounts/${ACCOUNT}/targeting_criteria`]);
    expect(posts[0].query).toMatchObject({ entity_status: 'PAUSED', funding_instrument_id: 'fi_test_1', daily_budget_amount_local_micro: '5000000', total_budget_amount_local_micro: '10000000', budget_optimization: 'LINE_ITEM' });
    expect(posts[1].query).toMatchObject({ entity_status: 'PAUSED', objective: 'WEBSITE_CLICKS', product_type: 'PROMOTED_TWEETS', placements: 'ALL_ON_TWITTER', bid_strategy: 'AUTO' });
    expect(JSON.stringify(f.calls)).not.toContain('"ACTIVE"');
    expect(f.calls.some((c) => c.method !== 'GET' && c.query.entity_status === 'ACTIVE')).toBe(false);
    expect(posts[2].json).toEqual([
      { operation_type: 'Create', params: expect.objectContaining({ targeting_type: 'LOCATION', targeting_value: 'loc_kalispell', operator_type: 'EQ' }) },
      { operation_type: 'Create', params: expect.objectContaining({ targeting_type: 'LOCATION', targeting_value: 'loc_59901', operator_type: 'EQ' }) },
      { operation_type: 'Create', params: expect.objectContaining({ targeting_type: 'LANGUAGE', targeting_value: 'en', operator_type: 'EQ' }) },
    ]);
    expect(ad.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    expect(t.refs.map((r) => r.platform_id)).toEqual(ad.refs.map((r) => r.platform_id));
  });

  it('a lifetime budget sets only the total', async () => {
    const { f, adapter, plan, resolved, t } = await prepared({ budget: { kind: 'lifetime', amount_cents: 1200 }, max_total_cents: 1200 });
    await adapter.create(plan, resolved, t.ctx);
    const q = f.writes()[0].query;
    expect(q.total_budget_amount_local_micro).toBe('12000000');
    expect(q.daily_budget_amount_local_micro).toBeUndefined();
  });

  it('exclusions go out as NE and read back as excludes (once verified)', async () => {
    const { f, adapter, plan, resolved, t } = await prepared({ geo: sampleGeo([FLATHEAD_CITY, EXCLUDE_ZIP]) }, { exclusionVerified: true });
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const items = f.writes()[2].json as Array<{ params: Record<string, string> }>;
    expect(items.filter((i) => i.params.operator_type === 'NE').map((i) => i.params.targeting_value)).toEqual(['loc_59901', 'loc_59904']);
    const stored = await adapter.readBack(ad, asReadContext(t.ctx));
    expect(compareStored(ad, resolved, stored, plan).match).toBe(true);
  });

  it('readBack catches a platform that ignores NE (the audience would be wider)', async () => {
    const { f, adapter, plan, resolved, t } = await prepared({ geo: sampleGeo([FLATHEAD_CITY, EXCLUDE_ZIP]) }, { exclusionVerified: true });
    f.honorNe = false;
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const diff = compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), plan);
    expect(diff.match).toBe(false);
    expect(diff.unexpected).toEqual(expect.arrayContaining(['include:loc_59901']));
    expect(diff.missing).toEqual(expect.arrayContaining(['exclude:loc_59901']));
  });

  it('readBack flags a campaign that is not PAUSED', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    f.campaigns.get(ad.root.platform_id)!.entity_status = 'ACTIVE';
    const diff = compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), plan);
    expect(diff.not_paused).toEqual([`campaign:${ad.root.platform_id}`]);
  });

  it('a timeout or 5xx on a write is unknown (never retried), on a read it is transient', async () => {
    const a = await prepared();
    a.f.addFault({ match: (c) => c.method === 'POST', networkError: true });
    await expect(a.adapter.create(a.plan, a.resolved, a.t.ctx)).rejects.toMatchObject({ kind: 'unknown' });
    const b = await prepared();
    b.f.addFault({ match: (c) => c.method === 'POST', status: 503 });
    await expect(b.adapter.create(b.plan, b.resolved, b.t.ctx)).rejects.toMatchObject({ kind: 'unknown', httpStatus: 503 });
    const c = await prepared();
    c.f.addFault({ match: (x) => x.method === 'GET', status: 503 });
    await expect(c.adapter.create(c.plan, c.resolved, c.t.ctx)).rejects.toMatchObject({ kind: 'transient' });
    expect(c.f.writes()).toEqual([]);
  });

  it('a failure after the campaign exists is a partial create with every ref, and a replay finishes it without duplicates', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addFault({ match: (c) => c.path.startsWith('batch/'), status: 400, body: { errors: [{ code: 'INVALID', message: 'nope' }] } });
    const err = await adapter.create(plan, resolved, t.ctx).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AdsPartialCreateError);
    expect((err as AdsPartialCreateError).refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    expect(t.refs.length).toBe(2);
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    expect(f.campaigns.size).toBe(1);
    expect(f.lineItems.size).toBe(1);
    expect(ad.newly_created).toBe(true); // the targeting was missing and was added
    expect(compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), plan).match).toBe(true);
    expect(t.refs.length).toBe(2); // no new onRef for objects that already had a row
  });

  it('batch item errors (200 with operation_errors) are a failure, not a success', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addFault({ match: (c) => c.path.startsWith('batch/'), status: 200, body: { data: [], operation_errors: [[{ code: 'INVALID_TARGETING', message: 'x' }]] } });
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toBeInstanceOf(AdsPartialCreateError);
  });

  it('findByName pages through the campaign list and ignores other plans', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addActiveCampaign('someone else'); f.addActiveCampaign('another');
    await adapter.create(plan, resolved, t.ctx);
    f.pageSize = 1;
    const found = await adapter.findByName(plan, t.ctx);
    expect(found).toHaveLength(1);
    expect(found[0].refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    expect(f.calls.filter((c) => c.path.endsWith('/campaigns') && c.query.cursor).length).toBeGreaterThan(0);
  });
});

describe('X adapter: replaceGeo, activate, kill path', () => {
  it('replaceGeo is ONE batch holding the deletes and the creates', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const geo2 = sampleGeo([MT_REGION], { languages: ['en'] });
    const res2 = await adapter.resolve(geo2, t.ctx);
    const plan2 = { ...plan, version: 2, geo: geo2, approved_resolution_hash: res2.resolution_hash };
    const before = f.writes().length;
    await adapter.replaceGeo(ad, plan2, res2, t.ctx);
    const w = f.writes().slice(before);
    expect(w).toHaveLength(1);
    const ops = (w[0].json as Array<{ operation_type: string }>).map((o) => o.operation_type);
    expect(ops.sort()).toEqual(['Create', 'Delete', 'Delete']); // delete city and zip, add Montana; English stays
  });

  it('a failed replace batch leaves the old targeting in place', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const geo2 = sampleGeo([MT_REGION]);
    const res2 = await adapter.resolve(geo2, t.ctx);
    f.addFault({ match: (c) => c.path.startsWith('batch/'), status: 500 });
    await expect(adapter.replaceGeo(ad, { ...plan, version: 2, geo: geo2, approved_resolution_hash: res2.resolution_hash }, res2, t.ctx)).rejects.toMatchObject({ kind: 'unknown' });
    const diff = compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), plan);
    expect(diff.match).toBe(true);
  });

  it('activate switches the line item, then the campaign', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const before = f.writes().length;
    await adapter.activate(ad, activateContext(t.ctx));
    expect(f.writes().slice(before).map((c) => [c.method, c.path.split('/')[2], c.query.entity_status])).toEqual([['PUT', 'line_items', 'ACTIVE'], ['PUT', 'campaigns', 'ACTIVE']]);
  });

  it('the kill path is not throttled and does not need a guard or credentials beyond the OAuth 2.0 tokens', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    await adapter.activate(ad, activateContext(t.ctx));
    const k = killContext(plan, f.fetch);
    const res = await adapter.pause([ad.root], k);
    expect(res.paused.map((p) => p.platform_id)).toEqual([ad.root.platform_id]);
    expect(f.campaigns.get(ad.root.platform_id)!.entity_status).toBe('PAUSED');
  });

  it('pause refuses a ref from another account and reports a missing object as failed', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const res = await adapter.pause([{ ...ad.root, account_id: 'other' }, { ...ad.root, platform_id: 'gone' }], killContext(plan, f.fetch));
    expect(res.failed.map((x) => x.platform_id).sort()).toEqual([ad.root.platform_id, 'gone'].sort());
  });
});

describe('X adapter: rate limits and errors', () => {
  const okFetch: FetchFn = async () => ({ status: 200, headers: { get: () => null }, text: async () => '{"data":[]}' });
  const ctx = (fetch: FetchFn, now = () => new Date('2027-01-01T00:00:00Z')) => ({ fetch, now, credentials: SECRETS, account: { platform_account_id: ACCOUNT, env: 'sandbox' as const } });

  it('stops locally at one third of the published targeting limit, and the kill path is exempt', async () => {
    const c = new XClient();
    const limit = RATE_WINDOWS.targeting.limit;
    expect(limit).toBeLessThanOrEqual(Math.floor(400 / 3));
    for (let i = 0; i < limit; i++) await c.call(ctx(okFetch), { method: 'GET', path: 'targeting_criteria/locations', category: 'targeting' }, { limited: true });
    await expect(c.call(ctx(okFetch), { method: 'GET', path: 'targeting_criteria/locations', category: 'targeting' }, { limited: true })).rejects.toMatchObject({ kind: 'rate', code: 'rate_local' });
    await expect(c.call(ctx(okFetch), { method: 'PUT', path: 'x', category: 'reads' }, { limited: false })).resolves.toBeDefined();
    // the window moves on
    const later = () => new Date('2027-01-01T00:16:00Z');
    await expect(c.call(ctx(okFetch, later), { method: 'GET', path: 'targeting_criteria/locations', category: 'targeting' }, { limited: true })).resolves.toBeDefined();
  });

  it('writes are limited per minute at one third of 450', async () => {
    const c = new XClient();
    expect(RATE_WINDOWS.writes).toEqual({ windowS: 60, limit: 150 });
    for (let i = 0; i < 150; i++) await c.call(ctx(okFetch), { method: 'PUT', path: 'x', category: 'reads' }, { limited: true });
    await expect(c.call(ctx(okFetch), { method: 'PUT', path: 'x', category: 'reads' }, { limited: true })).rejects.toMatchObject({ kind: 'rate' });
  });

  it('a 429 carries the wait from the reset header; an exhausted header blocks the next call', async () => {
    const reset = String(Math.floor(new Date('2027-01-01T00:00:00Z').getTime() / 1000) + 120);
    const c = new XClient();
    const f429: FetchFn = async () => ({ status: 429, headers: { get: (n) => (n === 'x-rate-limit-reset' ? reset : null) }, text: async () => '{"errors":[{"code":"RATE_LIMIT_EXCEEDED","message":"slow"}]}' });
    await expect(c.call(ctx(f429), { method: 'GET', path: 'a', category: 'reads' }, { limited: true })).rejects.toMatchObject({ kind: 'rate', retryAfterS: 120 });
    const c2 = new XClient();
    const empty: FetchFn = async () => ({ status: 200, headers: { get: (n) => (n === 'x-rate-limit-remaining' ? '0' : n === 'x-rate-limit-reset' ? reset : null) }, text: async () => '{}' });
    await c2.call(ctx(empty), { method: 'GET', path: 'a', category: 'reads' }, { limited: true });
    await expect(c2.call(ctx(okFetch), { method: 'GET', path: 'a', category: 'reads' }, { limited: true })).rejects.toMatchObject({ kind: 'rate', code: 'rate_blocked', retryAfterS: 120 });
  });

  it('401 is auth, 400 is permanent, and no message carries a credential', async () => {
    const mk = (status: number, message: string): FetchFn => async () => ({ status, headers: { get: () => null }, text: async () => JSON.stringify({ errors: [{ code: 'E', message }] }) });
    const c = new XClient();
    const e1 = await c.call(ctx(mk(401, 'bad access_token=abcdefghijkl and Bearer abcdefghijklmnop')), { method: 'GET', path: 'a', category: 'reads' }, { limited: true }).catch((e) => e);
    expect(e1).toBeInstanceOf(AdsError);
    expect(e1.kind).toBe('auth');
    expect(e1.message).not.toMatch(/abcdefghijkl/);
    const e2 = await c.call(ctx(mk(400, 'bad param')), { method: 'POST', path: 'a', category: 'reads' }, { limited: true }).catch((e) => e);
    expect(e2.kind).toBe('permanent');
  });
});
