// Amazon DSP adapter against an in-memory, spec-shaped fixture. No real call, no real credential.
import { AdsError, AdsPartialCreateError, compareStored } from '@frys/ads-core';
import type { AdPlan, PostalListRule } from '@frys/ads-core';
import {
  runAdsAdapterContract, samplePlan, sampleGeo, FLATHEAD_CITY, EXCLUDE_ZIP, MT_REGION, HOME_RADIUS, activateContext, asReadContext, killContext, makeTestContext,
} from '@frys/ads-core/testkit';
import { AmazonAdsAdapter, AMAZON_CREATIVE_REQUIREMENTS, formatRadiusMap, parseRadiusMap } from '../../src/adapters/amazon/adapter';
import { createAdapter } from '../../src/adapters/amazon/index';
import { radiusBody, radiusToken } from '../../src/adapters/amazon/geo';
import { LOCAL_LIMIT } from '../../src/adapters/amazon/http';
import { API_HOST, TOKEN_URL } from '../../src/adapters/amazon/auth';
import { hasRealSandbox } from '../../src/core/sandbox';
import { ACCOUNT, AmazonFixture, API_HOST_NA, SECRETS, TOKEN_HOST_NA, withCreds } from './amazon-fixture';

const ZIP_IN: PostalListRule = { id: 'rule-zip-in', mode: 'include', kind: 'postal_list', label: 'Zips', postal_list: { country: 'US', codes: ['59901'] } };

const base = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({
  platform: 'amazon_ads', channels: ['amazon_dsp_online_video'], objective_type: 'traffic', account: { platform_account_id: ACCOUNT, env: 'sandbox' },
  geo: sampleGeo([FLATHEAD_CITY, ZIP_IN]),
  ...over,
});
const on = (opts: ConstructorParameters<typeof AmazonAdsAdapter>[0] = {}) => withCreds(new AmazonAdsAdapter({ enabled: true, ...opts }));

// --------------------------------------------------------------------------------- the shared contract kit

let fx: AmazonFixture;
runAdsAdapterContract('amazon_ads (city and ZIP includes)', {
  make: () => { fx = new AmazonFixture(); return { adapter: on(), fetch: fx.fetch }; },
  plan: base(),
  addForeignActive: () => { const c = fx.addActiveCampaign(); fx.addActiveAdGroup(c); return c; },
});
runAdsAdapterContract('amazon_ads (exclude and a radius)', {
  make: () => { fx = new AmazonFixture(); return { adapter: on(), fetch: fx.fetch }; },
  plan: base({ geo: sampleGeo([FLATHEAD_CITY, HOME_RADIUS, EXCLUDE_ZIP]) }),
  replacementGeo: sampleGeo([MT_REGION, { ...EXCLUDE_ZIP, id: 'rule-zip-ex2' }]),
  addForeignActive: () => fx.addActiveCampaign(),
});

// --------------------------------------------------------------------------------- specifics

function setup(over: Partial<AdPlan> = {}) {
  const f = new AmazonFixture();
  const adapter = on();
  const plan = base(over);
  const t = makeTestContext(plan, f.fetch);
  return { f, adapter, plan, t };
}
async function prepared(over: Partial<AdPlan> = {}) {
  const s = setup(over);
  const resolved = await s.adapter.resolve(s.plan.geo, s.t.ctx);
  const plan = { ...s.plan, approved_resolution_hash: resolved.resolution_hash };
  return { ...s, resolved, plan };
}

describe('Amazon adapter: its own switch', () => {
  it('createAdapter() is OFF by default: every normal call is refused before any request, the kill path still works', async () => {
    const f = new AmazonFixture();
    const adapter = withCreds(createAdapter());
    const plan = base();
    const t = makeTestContext(plan, f.fetch);
    await expect(adapter.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'disabled', code: 'adapter_off' });
    expect(f.calls).toEqual([]);
    expect(t.guard.calls).toEqual([]); // refused before the guard, so no audit row for a call that cannot happen
    // The kill path has no switch: it can always stop spend. Seed an ACTIVE campaign and pause it.
    const id = f.addActiveCampaign();
    const res = await adapter.pauseAll(killContext(plan, f.fetch));
    expect(res.paused.map((p) => p.platform_id)).toContain(id);
  });

  it('AMAZON_ADS_ENABLED=1 turns it on', async () => {
    const old = process.env.AMAZON_ADS_ENABLED;
    process.env.AMAZON_ADS_ENABLED = '1';
    try {
      const f = new AmazonFixture();
      const plan = base();
      const r = await withCreds(createAdapter()).resolve(plan.geo, makeTestContext(plan, f.fetch).ctx);
      expect(r.rules.every((x) => x.fidelity === 'exact')).toBe(true);
    } finally { if (old === undefined) delete process.env.AMAZON_ADS_ENABLED; else process.env.AMAZON_ADS_ENABLED = old; }
  });

  it('a sandbox lane is not treated as free of the global cap (test accounts are allowlisted beta)', () => {
    expect(hasRealSandbox(on())).toBe(false);
  });
});

describe('Amazon adapter: auth, hosts and headers', () => {
  it('sandbox plans call only the Amazon API host and Login with Amazon; every call carries a Bearer token and the account header', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    await adapter.create(plan, resolved, t.ctx);
    expect(f.calls.length).toBeGreaterThan(5);
    expect(new Set(f.calls.map((c) => c.host))).toEqual(new Set([API_HOST_NA, TOKEN_HOST_NA]));
    const api = f.calls.filter((c) => c.host === API_HOST_NA);
    expect(api.every((c) => /^Bearer Atza\|/.test(c.headers.Authorization) && c.headers['Amazon-Ads-AccountId'] === ACCOUNT)).toBe(true);
    expect(api.every((c) => c.headers['Amazon-Advertising-API-Scope'] === SECRETS.profile_id)).toBe(true);
    for (const c of f.calls) for (const s of [SECRETS.client_secret, SECRETS.refresh_token]) expect(JSON.stringify([c.headers, c.body, c.path, c.query])).not.toContain(s);
  });

  it('asks for the access token once and reuses it; refreshes it when it is about to expire', async () => {
    const { f, adapter, plan, t } = setup();
    await adapter.resolve(plan.geo, t.ctx);
    await adapter.resolve(plan.geo, t.ctx);
    expect(f.tokensIssued).toBe(1);
    const form = f.calls.find((c) => c.host === TOKEN_HOST_NA)!.form!;
    expect(form).toMatchObject({ grant_type: 'refresh_token', refresh_token: SECRETS.refresh_token, client_id: SECRETS.client_id });
    const later = { ...t.ctx, now: () => new Date('2027-01-01T00:59:00Z') }; // 3,540 s later: inside the 120 s skew of a 3,600 s token
    await adapter.resolve(plan.geo, later);
    expect(f.tokensIssued).toBe(2);
  });

  it('a token revoked early gets one retry with a new token; a second 401 is an auth error', async () => {
    const { f, adapter, plan, t } = setup();
    await adapter.resolve(plan.geo, t.ctx);
    f.revokeToken();
    await adapter.resolve(plan.geo, t.ctx);
    expect(f.tokensIssued).toBe(2);
    f.addFault({ match: (c) => c.host === API_HOST_NA, status: 401, once: false });
    await expect(adapter.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'auth' });
  });

  it('a refused refresh token is an auth error that names the code, never the token', async () => {
    const f = new AmazonFixture();
    const adapter = withCreds(new AmazonAdsAdapter({ enabled: true }), { ...SECRETS, refresh_token: 'Atzr|WRONG_refresh_9999' });
    const plan = base();
    const err: AdsError = await adapter.resolve(plan.geo, makeTestContext(plan, f.fetch).ctx).catch((e) => e);
    expect(err).toBeInstanceOf(AdsError);
    expect(err.kind).toBe('auth');
    expect(err.code).toBe('invalid_grant');
    expect(err.message).not.toContain('WRONG_refresh_9999');
    expect(f.calls.filter((c) => c.host === API_HOST_NA)).toEqual([]);
  });

  it('missing credentials are an auth error before any request; an unknown region is refused', async () => {
    const f = new AmazonFixture();
    const plan = base();
    const t = makeTestContext(plan, f.fetch);
    await expect(withCreds(new AmazonAdsAdapter({ enabled: true }), {}).resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'auth', code: 'missing_credentials' });
    await expect(withCreds(new AmazonAdsAdapter({ enabled: true }), { ...SECRETS, region: 'MARS' }).resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'bad_region' });
    expect(f.calls).toEqual([]);
  });

  it('region tables point at the documented hosts', () => {
    expect(TOKEN_URL).toEqual({ NA: 'https://api.amazon.com/auth/o2/token', EU: 'https://api.amazon.co.uk/auth/o2/token', FE: 'https://api.amazon.co.jp/auth/o2/token' });
    expect(API_HOST.NA).toBe('https://advertising-api.amazon.com');
    expect(API_HOST.EU).toBe('https://advertising-api-eu.amazon.com');
    expect(API_HOST.FE).toBe('https://advertising-api-fe.amazon.com');
  });
});

describe('Amazon adapter: create is INACTIVE and refuses unsafe input', () => {
  it('makes a campaign, an ad group and location targets, all INACTIVE, never sends a state, and says INACTIVE on read back', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    expect(ad.status).toBe('paused');
    expect(ad.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    expect([...f.campaigns.values()].map((c) => c.state)).toEqual(['INACTIVE']);
    expect([...f.adGroups.values()].map((c) => c.state)).toEqual(['INACTIVE']);
    for (const c of f.writes()) expect(JSON.stringify(c.body)).not.toContain('"ACTIVE"');
    expect(t.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    const stored = await adapter.readBack(ad, asReadContext(t.ctx));
    expect(stored.statuses.every((s) => s.status === 'paused')).toBe(true);
    expect(compareStored(ad, resolved, stored, plan).match).toBe(true);
  });

  it('sends the campaign and ad group the spec requires, with the flight budget equal to the worst case', async () => {
    const { f, adapter, plan, resolved, t } = await prepared({ budget: { kind: 'daily', amount_cents: 500 }, max_total_cents: 1000 });
    await adapter.create(plan, resolved, t.ctx);
    const camp = f.calls.find((c) => c.path === '/dsp/v1/campaigns' && c.method === 'POST')!.body.campaigns[0];
    expect(camp).toMatchObject({ advertiserId: SECRETS.advertiser_id, country: 'US', optimization: { goalSetting: { kpi: 'CLICK_THROUGH_RATE' } } });
    expect(camp.flights.flights[0].budgetAmount).toBe(10); // worst case: 2 days x 5 USD
    expect(camp.budgetCaps).toEqual([{ recurrenceTimePeriod: 'DAILY', amount: 5 }]);
    const g = f.calls.find((c) => c.path === '/dsp/v1/adGroups' && c.method === 'POST')!.body.adGroups[0];
    expect(g).toMatchObject({ inventoryType: 'ONLINE_VIDEO', advertisedProductCategoryIds: [SECRETS.advertised_product_category_id], bid: { baseBid: 3.5 }, budgetAmount: 10 });
    expect(g.targetingSettings.userLocationSignal).toBe('CURRENT');
  });

  it('M3: create bodies carry no state at all: the documented shape makes INACTIVE objects and the fixture refuses a state on create', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    await adapter.create(plan, resolved, t.ctx);
    const posts = f.calls.filter((c) => ['/dsp/v1/campaigns', '/dsp/v1/adGroups'].includes(c.path) && c.method === 'POST');
    expect(posts).toHaveLength(2);
    for (const c of posts) expect(JSON.stringify(c.body)).not.toMatch(/"state":"ACTIVE"/);
    expect(posts[0]!.body.campaigns[0].state).toBeUndefined();
  });

  it('replay finds the campaign and ad group by the name tag and makes nothing', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    await adapter.create(plan, resolved, t.ctx);
    const before = f.writes().length;
    const [again] = await adapter.create(plan, resolved, t.ctx);
    expect(again.newly_created).toBe(false);
    expect(f.writes().length).toBe(before);
    expect(f.campaigns.size).toBe(1);
    expect((await adapter.findByName(plan, asReadContext(t.ctx))).length).toBe(1);
  });

  it('a failure after the campaign exists throws a partial-create error that lists it; a replay finishes the job', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addFault({ match: (c) => c.path === '/dsp/v1/adGroups' && c.method === 'POST', status: 500 });
    const err = await adapter.create(plan, resolved, t.ctx).catch((e) => e);
    expect(err).toBeInstanceOf(AdsPartialCreateError);
    expect(err.kind).toBe('unknown'); // a write that may have landed: never retried before findByName
    expect(err.refs.map((r: { ref_type: string }) => r.ref_type)).toEqual(['campaign']);
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    expect(ad.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    expect(f.campaigns.size).toBe(1);
    expect(f.adGroups.size).toBe(1);
  });

  it('an item error in a 207 answer fails the call; a half-applied target batch is completed by a replay', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addFault({ match: (c) => c.path === '/dsp/v1/targets' && c.method === 'POST', status: 207, body: { requestId: 'r', error: [{ index: 0, statusCode: 400, subErrors: [{ errorCode: 'INVALID', errorMessage: 'nope' }] }] } });
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'permanent', code: 'item_errors' });
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    expect(f.targets.size).toBe(2);
    expect(compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), plan).match).toBe(true);
  });

  it.each([
    ['special ad categories', { special_ad_categories: ['housing'] as AdPlan['special_ad_categories'] }, 'special_ad_category_unsupported'],
    ['an objective with no KPI mapping', { objective_type: 'engagement' }, 'bad_objective'],
    ['a daily budget under 1 USD', { budget: { kind: 'daily' as const, amount_cents: 50 } }, 'daily_budget_below_one_dollar'],
    ['a language filter', { geo: sampleGeo([FLATHEAD_CITY], { languages: ['en'] }) }, undefined],
    ['a channel it does not have', { channels: ['facebook'] }, undefined],
  ])('refuses %s and makes nothing', async (_name, over, code) => {
    const { f, adapter, plan, resolved, t } = await prepared(over as Partial<AdPlan>);
    if (code) expect(adapter.supports(plan).plan_issues.map((i) => i.code)).toContain(code);
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    expect(f.writes()).toEqual([]);
  });

  it('refuses when the secret lacks a setting the ad group needs, and when the worst case is over the cap', async () => {
    const f = new AmazonFixture();
    const plan0 = base();
    const t = makeTestContext(plan0, f.fetch);
    const full = on();
    const resolved = await full.resolve(plan0.geo, t.ctx);
    const plan = { ...plan0, approved_resolution_hash: resolved.resolution_hash };
    for (const [k, v] of [['advertiser_id', ''], ['advertised_product_category_id', ''], ['base_bid', '0'], ['base_bid', 'abc']] as const) {
      const a = withCreds(new AmazonAdsAdapter({ enabled: true }), { ...SECRETS, [k]: v });
      await expect(a.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'missing_setting' });
      const v2 = await a.validate(plan, resolved, t.ctx);
      expect(v2.ok).toBe(false);
    }
    await expect(full.create({ ...plan, max_total_cents: 100 }, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    expect(f.writes()).toEqual([]);
  });

  it('validate() reports no platform dry run and is ok for a good plan', async () => {
    const { adapter, plan, resolved, t } = await prepared();
    const v = await adapter.validate(plan, resolved, t.ctx);
    expect(v).toMatchObject({ ok: true, platform_dry_run: 'not_available' });
  });
});

describe('Amazon adapter: geo', () => {
  it('resolves a region, city, postal list and country exactly and strictly', async () => {
    const { adapter, t } = setup();
    const geo = sampleGeo([MT_REGION, FLATHEAD_CITY, { ...ZIP_IN, postal_list: { country: 'US', codes: ['59901', '59904'] } }, { id: 'c', mode: 'include', kind: 'country', label: 'US', country: { iso2: 'US' } }]);
    const r = await adapter.resolve(geo, t.ctx);
    expect(r.rules.map((x) => [x.rule_id, x.fidelity, x.places.map((p) => p.platform_id)])).toEqual([
      ['rule-region-mt', 'exact', ['g_mt']], ['rule-city-kalispell', 'exact', ['g_kal']], ['rule-zip-in', 'exact', ['g_59901', 'g_59904']], ['c', 'exact', ['g_us']],
    ]);
    expect(r.audience_presence).toMatchObject({ fidelity: 'exact', platform_value: 'CURRENT' });
  });

  it('never guesses: an ambiguous city, a missing ZIP in a list, or an unknown place is unresolved', async () => {
    const { adapter, t } = setup();
    const geo = sampleGeo([
      { id: 'amb', mode: 'include', kind: 'city', label: 'Columbia', city: { country: 'US', name: 'Columbia' } },
      { id: 'zip', mode: 'include', kind: 'postal_list', label: 'z', postal_list: { country: 'US', codes: ['59901', '00000'] } },
      { id: 'nope', mode: 'include', kind: 'city', label: 'Nowhere', city: { country: 'US', region: 'MT', name: 'Nowhere' } },
      { id: 'ok', mode: 'include', kind: 'city', label: 'Columbia, MO', city: { country: 'US', region: 'MO', name: 'Columbia' } },
    ]);
    const r = await adapter.resolve(geo, t.ctx);
    expect(Object.fromEntries(r.rules.map((x) => [x.rule_id, x.fidelity]))).toEqual({ amb: 'unresolved', zip: 'unresolved', nope: 'unresolved', ok: 'exact' });
    expect(r.rules.find((x) => x.rule_id === 'zip')!.places).toEqual([]);
  });

  it('a DMA is matched by name and needs a person to approve it; "in or interested" is approximated', async () => {
    const { adapter, t, plan } = setup({ geo: sampleGeo([{ id: 'd', mode: 'include', kind: 'dma', label: 'Missoula', dma: { code: '762' } }], { audience_presence: 'people_in_or_interested' }) });
    const r = await adapter.resolve(plan.geo, t.ctx);
    expect(r.rules[0]).toMatchObject({ fidelity: 'approximated', places: [{ platform_id: 'g_msla' }] });
    expect(r.audience_presence).toMatchObject({ fidelity: 'approximated', platform_value: 'MULTIPLE_SIGNALS' });
    await expect(adapter.create(plan, r, t.ctx)).rejects.toMatchObject({ kind: 'refused' }); // not approved
  });

  it('an exclude becomes a negative target and read back catches a platform that ignored it', async () => {
    const geo = sampleGeo([FLATHEAD_CITY, { ...EXCLUDE_ZIP, postal_list: { country: 'US', codes: ['59904'] } }]);
    const a = await prepared({ geo });
    const [ad] = await a.adapter.create(a.plan, a.resolved, a.t.ctx);
    expect([...a.f.targets.values()].map((t) => [t.negative, t.targetDetails.locationTarget.geoLocation]).sort()).toEqual([[false, 'g_kal'], [true, 'g_59904']]);
    expect(compareStored(ad, a.resolved, await a.adapter.readBack(ad, asReadContext(a.t.ctx)), a.plan).match).toBe(true);

    const b = await prepared({ geo });
    b.f.honorNegative = false;
    const [ad2] = await b.adapter.create(b.plan, b.resolved, b.t.ctx);
    const diff = compareStored(ad2, b.resolved, await b.adapter.readBack(ad2, asReadContext(b.t.ctx)), b.plan);
    expect(diff.match).toBe(false);
    expect(diff.unexpected).toEqual(['include:g_59904']);
  });

  it('a radius is BETA: approximated, needs approval, is made in MILES at create() time, remembered in the ad group comment, and made once', async () => {
    const geo = sampleGeo([HOME_RADIUS]);
    const { f, adapter, plan, resolved, t } = await prepared({ geo });
    expect(resolved.rules[0]).toMatchObject({ fidelity: 'approximated', places: [{ platform_id: radiusToken(HOME_RADIUS.radius), platform_type: 'RADIUS_PENDING' }] });
    expect(f.calls.some((c) => c.path === '/adsApi/v1/create/geoLocations')).toBe(false); // resolve is read-only
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const made = f.calls.filter((c) => c.path === '/adsApi/v1/create/geoLocations');
    expect(made.length).toBe(1);
    expect(made[0].headers['Amazon-Ads-ClientId']).toBe(SECRETS.client_id);
    expect(made[0].body.geoLocations[0].location.radiusLocation).toEqual({ coordinates: { latitude: 48.19, longitude: -114.31 }, pointOfInterestRadius: 15, units: 'MILES' });
    const [group] = [...f.adGroups.values()];
    expect(parseRadiusMap(group.comments).get(radiusToken(HOME_RADIUS.radius))).toMatch(/^rad_/);
    expect(compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), plan).match).toBe(true);
    await adapter.create(plan, resolved, t.ctx); // replay
    expect(f.calls.filter((c) => c.path === '/adsApi/v1/create/geoLocations').length).toBe(1);
    expect(f.radii.size).toBe(1);
  });

  it('radius: km is sent as miles; under 2 mi, over 100 mi and an excluded radius are unsupported; more than 5 is a plan issue', async () => {
    const { adapter, t } = setup();
    const r = (id: string, distance: number, unit: 'mi' | 'km', mode: 'include' | 'exclude' = 'include') => ({ ...HOME_RADIUS, id, mode, radius: { ...HOME_RADIUS.radius, distance, unit } });
    expect(radiusBody({ lat: 1, lng: 2, distance: 160.9344, unit: 'km' }).location.radiusLocation).toMatchObject({ pointOfInterestRadius: 100, units: 'MILES' });
    const sup = adapter.supports(base({ geo: sampleGeo([r('a', 100, 'mi'), r('b', 1.5, 'mi'), r('c', 101, 'mi'), r('d', 10, 'mi', 'exclude')]) }));
    expect(Object.fromEntries(sup.rules.map((x) => [x.rule_id, x.fidelity]))).toEqual({ a: 'approximated', b: 'unsupported', c: 'unsupported', d: 'unsupported' });
    const many = adapter.supports(base({ geo: sampleGeo(Array.from({ length: 6 }, (_, i) => ({ ...HOME_RADIUS, id: `r${i}`, radius: { ...HOME_RADIUS.radius, lat: 48 + i / 10 } }))) }));
    expect(many.plan_issues.map((i) => i.code)).toContain('too_many_radius_rules');
    const res = await adapter.resolve(sampleGeo([r('x', 10, 'mi', 'exclude')]), t.ctx);
    expect(res.rules[0].fidelity).toBe('unsupported');
  });

  it('FINDING: ads-core validatePlan still caps a radius at 50 mi, so a 100 mi radius is declared and resolved here but refused by create()', async () => {
    const { adapter, plan, resolved, t, f } = await prepared({ geo: sampleGeo([{ ...HOME_RADIUS, radius: { ...HOME_RADIUS.radius, distance: 100 } }]) });
    expect(adapter.capabilities.radius.max_mi).toBe(100);
    expect(resolved.rules[0].fidelity).toBe('approximated');
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused', message: expect.stringContaining('radius_out_of_range') });
    expect(f.writes()).toEqual([]);
  });

  it('the radius id map in the comment round-trips and ignores junk', () => {
    const m = new Map([['radius:0123456789', 'rad_55'], ['radius:abcdef0123', 'rad_66']]);
    expect(parseRadiusMap(formatRadiusMap(m))).toEqual(m);
    expect(parseRadiusMap('hello')).toEqual(new Map());
    expect(parseRadiusMap('[fr-geo bad id=zz;ok=0123456789]').size).toBe(1);
    expect(formatRadiusMap(new Map(Array.from({ length: 5 }, (_, i) => [`radius:${String(i).repeat(10)}`, `rad_${'9'.repeat(12)}`] as [string, string]))).length).toBeLessThanOrEqual(255);
  });

  it('replaceGeo adds the new targets, then removes the old ones, and refuses an ACTIVE ad group', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const geo = sampleGeo([MT_REGION, HOME_RADIUS]);
    const plan2 = { ...plan, geo };
    const resolved2 = await adapter.resolve(geo, t.ctx);
    const approved = { ...plan2, approved_resolution_hash: resolved2.resolution_hash };
    const before = f.calls.length;
    await adapter.replaceGeo(ad, approved, resolved2, t.ctx);
    const seq = f.calls.slice(before).filter((c) => c.method === 'POST' && /^\/dsp\/v1\/targets(\/delete)?$|geoLocations$/.test(c.path)).map((c) => c.path);
    expect(seq.indexOf('/dsp/v1/targets')).toBeLessThan(seq.indexOf('/dsp/v1/targets/delete'));
    const diff = compareStored({ ...ad, geo_rule_ids: geo.rules.map((r) => r.id) }, resolved2, await adapter.readBack(ad, asReadContext(t.ctx)), approved);
    expect(diff).toMatchObject({ match: true });
    await adapter.activate(ad, activateContext(t.ctx));
    await expect(adapter.replaceGeo(ad, approved, resolved2, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'not_paused' });
  });
});

describe('Amazon adapter: activate and the kill path', () => {
  it('activate switches the ad group, then the campaign', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const before = f.calls.length;
    await adapter.activate(ad, activateContext(t.ctx));
    const patches = f.calls.slice(before).filter((c) => c.method === 'PATCH').map((c) => c.path);
    expect(patches).toEqual(['/dsp/v1/adGroups', '/dsp/v1/campaigns']);
    expect([...f.campaigns.values()][0].state).toBe('ACTIVE');
  });

  it('pause stops ad groups and campaigns, refuses a ref from another account, reports a missing object, and is not throttled', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    await adapter.activate(ad, activateContext(t.ctx));
    const k = killContext(plan, f.fetch);
    const res = await adapter.pause([...ad.refs, { ...ad.root, platform_id: '999', account_id: 'other' }, { ...ad.root, platform_id: '888' }], k);
    expect(res.paused.map((p) => p.ref_type).sort()).toEqual(['campaign', 'group']);
    expect(res.failed.map((x) => x.platform_id).sort()).toEqual(['888', '999']);
    expect([...f.campaigns.values(), ...f.adGroups.values()].every((x) => x.state === 'INACTIVE')).toBe(true);
  });

  it('pauseAll stops ACTIVE ad groups under campaigns that are already INACTIVE, and works after the local pace is used up', async () => {
    const { f, adapter, plan, t } = setup();
    const camp = f.addActiveCampaign();
    f.campaigns.get(camp)!.state = 'INACTIVE';
    const g = f.addActiveAdGroup(camp);
    for (let i = 0; i < LOCAL_LIMIT.limit; i++) await adapter.resolve(sampleGeo([MT_REGION]), t.ctx); // fills the 60/min window
    await expect(adapter.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'rate', code: 'rate_local' });
    const act = await adapter.listActive(killContext(plan, f.fetch));
    expect(act.map((a) => [a.ref_type, a.platform_id])).toEqual([['group', g]]);
    const res = await adapter.pauseAll(killContext(plan, f.fetch));
    expect(res.foreign_paused.map((x) => x.platform_id)).toEqual([g]);
    expect(f.adGroups.get(g)!.state).toBe('INACTIVE');
  });

  it('pauses more than five campaigns in chunks the API accepts', async () => {
    const { f, adapter, plan } = setup();
    for (let i = 0; i < 12; i++) f.addActiveCampaign(`c${i}`);
    const res = await adapter.pauseAll(killContext(plan, f.fetch));
    expect(res.paused.length).toBe(12);
    expect(res.failed).toEqual([]);
  });
});

describe('Amazon adapter: rate limits and errors', () => {
  it('a 429 carries Retry-After and blocks the next normal call, but not the kill path', async () => {
    const { f, adapter, plan, t } = setup();
    f.addFault({ match: (c) => c.path === '/dsp/geoLocations', status: 429, headers: { 'Retry-After': '17' } });
    await expect(adapter.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'rate', retryAfterS: 17 });
    await expect(adapter.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'rate', code: 'rate_blocked' });
    await expect(adapter.listActive(killContext(plan, f.fetch))).resolves.toEqual([]);
  });

  it('401 and 403 are auth, 400 is permanent, a read 5xx is transient, a network error on a write is unknown; no message carries a secret', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addFault({ match: (c) => c.path === '/dsp/geoLocations', status: 403, body: { message: `Bearer ${f.validToken} refresh_token=${SECRETS.refresh_token}` } });
    const e403: AdsError = await adapter.resolve(plan.geo, t.ctx).catch((e) => e);
    expect(e403.kind).toBe('auth');
    expect(e403.message).not.toContain(f.validToken);
    expect(e403.message).not.toContain('SECRET');
    f.addFault({ match: (c) => c.path === '/dsp/geoLocations', status: 400, body: { message: 'bad' } });
    await expect(adapter.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'permanent' });
    f.addFault({ match: (c) => c.path === '/dsp/geoLocations', status: 503 });
    await expect(adapter.resolve(plan.geo, t.ctx)).rejects.toMatchObject({ kind: 'transient' });
    f.addFault({ match: (c) => c.path === '/dsp/v1/campaigns' && c.method === 'POST', networkError: true });
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'unknown' });
    expect(adapter.classify(new Error(`oops Bearer ${f.validToken}`)).message).not.toContain(f.validToken);
  });
});

describe('Amazon adapter: creative requirements (reflected, not uploaded)', () => {
  it('a plan needs the 16:9 video slot and the adapter states the Amazon encode rules; there is no upload', () => {
    const a = on();
    expect(a.requiredSlots(base())).toEqual(['amazon.dsp_olv.video_16x9']);
    expect(typeof (a as { uploadCreative?: unknown }).uploadCreative).toBe('undefined');
    const r = AMAZON_CREATIVE_REQUIREMENTS;
    expect(r.video.fps).toEqual([23.976, 24, 25, 29.97]);
    expect(r.video.fps).not.toContain(30); // our own Reel encode is 30 fps: Amazon variants need their own encode
    expect(r.video.constant_fps).toBe(true);
    expect(r.video.min_kbps).toBe(4000);
    expect(r.audio.min_kbps).toBe(192);
    expect(r.audio.codecs).toEqual(['aac']);
    expect(r.encode_profile).toBe('amazon2997');
    expect(r.optional_slots).toEqual(['amazon.dsp_olv.video_9x16']);
  });
});
