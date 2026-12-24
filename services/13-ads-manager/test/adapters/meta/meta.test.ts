// Meta adapter: the ads-core contract kit plus Meta-specific behaviour. Injected fetch only, no network, no secrets.
import { AdsError, AdsPartialCreateError, compareStored, geoHash } from '@frys/ads-core';
import type { AdPlan, CreatedAd, GeoTargeting } from '@frys/ads-core';
import { EXCLUDE_ZIP, FLATHEAD_CITY, HOME_RADIUS, MT_REGION, activateContext, asReadContext, killContext, makeTestContext, runAdsAdapterContract, sampleGeo, samplePlan } from '@frys/ads-core/testkit';
import { MetaAdsAdapter, createAdapter } from '../../../src/adapters/meta/index';
import { mapMetaError } from '../../../src/adapters/meta/graph';
import { MetaFixture } from './fixture';

const TOKEN = 'EAAtesttesttesttesttesttesttest1234';
const plan = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({ platform: 'meta_ads', channels: ['facebook'], max_total_cents: 5000, ...over });
const radius = (id: string, lat: number): GeoTargeting['rules'][number] => ({ ...HOME_RADIUS, id, label: id, radius: { lat, lng: -114.3, distance: 10, unit: 'mi' } });

let fx: MetaFixture;
const setup = (p: AdPlan = plan()) => {
  fx = new MetaFixture();
  const adapter = new MetaAdsAdapter();
  const t = makeTestContext(p, fx.fetch);
  return { adapter, t, fx };
};
async function ready(p: AdPlan = plan()) {
  const s = setup(p);
  const resolved = await s.adapter.resolve(p.geo, s.t.ctx);
  return { ...s, resolved, plan: { ...p, approved_resolution_hash: resolved.resolution_hash } as AdPlan };
}

runAdsAdapterContract('meta_ads (fixture)', {
  make: () => { fx = new MetaFixture(); return { adapter: createAdapter(), fetch: fx.fetch }; },
  plan: plan(),
  replacementGeo: sampleGeo([MT_REGION]),
  addForeignActive: (_a, accountId) => fx.addActiveCampaign(accountId),
});

describe('capabilities', () => {
  const caps = new MetaAdsAdapter().capabilities;
  it('says what Meta cannot do exactly', () => {
    expect(caps.geo.dma.include).toBe('approximated');
    expect(caps.geo.radius.exclude).toBe('unsupported');
    expect(caps.audience_presence.people_in_or_interested.fidelity).toBe('unsupported');
    expect(caps.languages.fidelity).toBe('unsupported');
    expect(caps.platform_dry_run).toBe(false);
    expect(caps.radius.fan_out_per_rule).toBe(true);
    expect(caps.daily_overspend_factor).toBeGreaterThanOrEqual(1.25);
  });
  it('refuses plans Meta cannot express', () => {
    const a = new MetaAdsAdapter();
    expect(a.supports(plan({ objective_type: 'leads' })).plan_issues.map((i) => i.code)).toContain('unsupported_objective');
    const housing = a.supports(plan({ special_ad_categories: ['housing'], geo: sampleGeo([FLATHEAD_CITY, EXCLUDE_ZIP, radius('small', 48.1)]) }));
    expect(housing.plan_issues.map((i) => i.code)).toEqual(expect.arrayContaining(['special_category_no_exclusion', 'special_category_no_zips', 'special_category_min_radius']));
    const mixed = a.supports(plan({ geo: sampleGeo([HOME_RADIUS, FLATHEAD_CITY]) }));
    expect(mixed.plan_issues.map((i) => i.code)).toContain('radius_with_other_locations');
    expect(mixed.unsupported).toBe(true);
  });
});

describe('resolve', () => {
  it('searches by type and builds zip keys without a search per code', async () => {
    const { adapter, t, resolved } = await ready();
    const searches = fx.calls.filter((c) => c.path === 'search').map((c) => JSON.parse(c.query.location_types)[0]);
    expect(searches).toEqual(['city']);
    const ids = resolved.rules.flatMap((r) => r.places.map((p) => p.platform_id));
    expect(ids).toEqual(['cities:2418956', 'zips:US:59901', 'zips:US:59904']);
    expect(resolved.audience_presence).toMatchObject({ fidelity: 'exact', platform_value: 'home,recent' });
    expect(t.guard.calls.every((c) => c.op === 'resolve')).toBe(true);
    expect(adapter.platform).toBe('meta_ads');
  });
  it('does not guess: an ambiguous city or a bad zip is unresolved', async () => {
    const amb = { ...FLATHEAD_CITY, city: { country: 'US', name: 'Kalispell' } } as GeoTargeting['rules'][number];
    const bad = { ...EXCLUDE_ZIP, postal_list: { country: 'US', codes: ['5990'] } } as GeoTargeting['rules'][number];
    const { resolved } = await ready(plan({ geo: sampleGeo([amb, bad]) }));
    expect(resolved.rules.map((r) => r.fidelity)).toEqual(['unresolved', 'unresolved']);
  });
  it('a subcity is not a city, and a DMA is only ever approximated', async () => {
    const whitefish = { ...FLATHEAD_CITY, id: 'w', city: { country: 'US', region: 'MT', name: 'Whitefish' } } as GeoTargeting['rules'][number];
    const dma = { id: 'd', mode: 'include', kind: 'dma', label: 'Missoula', dma: { code: '762' } } as GeoTargeting['rules'][number];
    const { resolved } = await ready(plan({ geo: sampleGeo([whitefish, dma]) }));
    expect(resolved.rules[0]).toMatchObject({ fidelity: 'exact', places: [{ platform_id: 'cities:2418958' }] });
    expect(resolved.rules[1]).toMatchObject({ fidelity: 'approximated', places: [{ platform_id: 'geo_markets:COMSCORE_MARKET:2400' }] });
  });
  it('an approximated DMA needs the approved hash before create', async () => {
    const dma = { id: 'd', mode: 'include', kind: 'dma', label: 'Missoula', dma: { code: '762' } } as GeoTargeting['rules'][number];
    const p = plan({ geo: sampleGeo([dma]) });
    const { adapter, t, resolved } = await ready(p);
    await expect(adapter.create(p, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    expect(fx.writes()).toEqual([]);
    await expect(adapter.create({ ...p, approved_resolution_hash: resolved.resolution_hash }, resolved, t.ctx)).resolves.toHaveLength(1);
  });
});

describe('create on the wire', () => {
  it('sends PAUSED objects, special_ad_categories, a hard end time, and the token only in a header', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    const ctx = { ...t.ctx, credentials: { system_user_token: TOKEN } };
    const seen = fx.calls.length;
    await adapter.create(p, resolved, ctx);
    const [camp, set] = fx.writes();
    expect(camp.path).toBe('act_1/campaigns');
    expect(camp.form).toMatchObject({ status: 'PAUSED', objective: 'OUTCOME_TRAFFIC', special_ad_categories: '[]', is_adset_budget_sharing_enabled: '0' });
    expect(camp.form.special_ad_category_country).toBeUndefined();
    expect(set.path).toBe('act_1/adsets');
    expect(set.form).toMatchObject({ status: 'PAUSED', daily_budget: '500', end_time: p.schedule.end_at, billing_event: 'IMPRESSIONS', optimization_goal: 'LINK_CLICKS' });
    expect(set.form.lifetime_budget).toBeUndefined();
    expect(JSON.parse(set.form.targeting)).toEqual({
      geo_locations: { cities: [{ key: '2418956' }], location_types: ['home', 'recent'] },
      excluded_geo_locations: { zips: [{ key: 'US:59901' }, { key: 'US:59904' }] },
      publisher_platforms: ['facebook'], facebook_positions: ['feed'], targeting_automation: { advantage_audience: 0 },
    });
    for (const c of fx.calls.slice(seen)) {
      expect(c.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(JSON.stringify(c)).not.toContain('access_token');
    }
    expect(fx.writes().some((c) => c.form.status === 'ACTIVE')).toBe(false);
  });
  it('a lifetime budget is sent as lifetime_budget', async () => {
    const p = plan({ budget: { kind: 'lifetime', amount_cents: 1200 } });
    const { adapter, t, resolved, plan: ap } = await ready(p);
    await adapter.create(ap, resolved, t.ctx);
    expect(fx.writes()[1].form).toMatchObject({ lifetime_budget: '1200' });
  });
  it('special ad categories are mapped and need a country; read back maps them home', async () => {
    const p = plan({ special_ad_categories: ['housing'], geo: sampleGeo([FLATHEAD_CITY]) });
    const { adapter, t, resolved, plan: ap } = await ready(p);
    const [ad] = await adapter.create(ap, resolved, t.ctx);
    expect(fx.writes()[0].form).toMatchObject({ special_ad_categories: '["HOUSING"]', special_ad_category_country: '["US"]' });
    const stored = await adapter.readBack(ad, asReadContext(t.ctx));
    expect(stored.special_ad_categories).toEqual(['housing']);
    expect(compareStored(ad, resolved, stored, ap).match).toBe(true);
    expect(compareStored(ad, resolved, stored, { special_ad_categories: [] }).special_ad_categories_mismatch).toBe(true);
  });
  it('refuses a worst case above max_total_cents, a bad account id, and an unsupported plan, before any call', async () => {
    const small = await ready(plan({ max_total_cents: 1000 }));
    await expect(small.adapter.create(small.plan, small.resolved, small.t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'over_max_total' });
    const mixed = await ready(plan({ geo: sampleGeo([HOME_RADIUS, FLATHEAD_CITY]) }));
    await expect(mixed.adapter.create(mixed.plan, mixed.resolved, mixed.t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'radius_with_other_locations' });
    const p = plan({ account: { platform_account_id: 'act_1/../x', env: 'sandbox' } });
    const s = setup(p);
    await expect(s.adapter.resolve(p.geo, s.t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'bad_account_id' });
    expect(fx.writes()).toEqual([]);
  });
  it('refuses to reuse an object that is no longer PAUSED', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    fx.get(ad.root.platform_id).status = 'ACTIVE';
    await expect(adapter.create(p, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'existing_not_paused' });
  });
});

describe('fan-out per radius', () => {
  const geo = sampleGeo([radius('r-a', 48.1), radius('r-b', 48.2), radius('r-c', 48.3)], { audience_presence: 'people_in_area' });
  it('makes one campaign and ad set per radius, splits the budget, one location each', async () => {
    const p = plan({ geo, budget: { kind: 'daily', amount_cents: 500 }, max_total_cents: 9000 });
    const { adapter, t, resolved, plan: ap } = await ready(p);
    const made = await adapter.create(ap, resolved, t.ctx);
    expect(made.map((m) => m.unit_key)).toEqual(['r1', 'r2', 'r3']);
    expect(made.map((m) => m.budget_cents)).toEqual([167, 167, 166]);
    const sets = fx.objects.filter((o) => o.kind === 'adset');
    expect(sets).toHaveLength(3);
    for (const s of sets) expect((s.targeting as any).geo_locations.custom_locations).toHaveLength(1); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(adapter.describeCost(ap, resolved).worst_case_total_cents).toBe(Math.ceil(167 * 2 * 1.75) * 2 + Math.ceil(166 * 2 * 1.75));
  });
  it('refuses more units than the cap', () => {
    const many = sampleGeo(Array.from({ length: 6 }, (_, i) => radius(`r${i}`, 48 + i / 100)));
    expect(new MetaAdsAdapter().supports(plan({ geo: many })).plan_issues.map((i) => i.code)).toContain('fan_out_too_large');
  });
  it('a crash mid-create leaves PAUSED refs, and the replay finishes only what is missing', async () => {
    const p = plan({ geo, max_total_cents: 9000 });
    const { adapter, t, resolved, plan: ap } = await ready(p);
    let sets = 0;
    fx.fail((c) => c.method === 'POST' && c.path === 'act_1/adsets' && ++sets === 2, () => fx.error(500, 2, undefined, 'Service temporarily unavailable'));
    const err = await adapter.create(ap, resolved, t.ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdsPartialCreateError);
    const partial = err as AdsPartialCreateError;
    expect(partial.cause_kind).toBe('unknown'); // a POST that errored after sending may have landed
    expect(partial.created).toHaveLength(1);
    expect(partial.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group', 'campaign']);
    expect(t.refs).toHaveLength(3);
    expect((await adapter.findByName(ap, t.ctx)).map((a) => a.unit_key)).toEqual(['r1', 'r2']);
    const writesBefore = fx.writes().length;
    const made = await adapter.create(ap, resolved, t.ctx);
    expect(made.map((m) => [m.unit_key, m.newly_created])).toEqual([['r1', false], ['r2', true], ['r3', true]]);
    expect(fx.writes().length - writesBefore).toBe(1 + 2); // r2 ad set, r3 campaign + ad set
    expect(fx.objects.filter((o) => o.kind === 'campaign')).toHaveLength(3);
  });
});

describe('read back and replace', () => {
  it('sees a place Meta added that we did not ask for', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    fx.rewriteTargeting = (tg) => ({ ...tg, geo_locations: { ...tg.geo_locations, countries: ['US'] } });
    const [ad] = await adapter.create(p, resolved, t.ctx);
    const diff = compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), p);
    expect(diff).toMatchObject({ match: false, unexpected: ['include:countries:US'] });
  });
  it('sees a radius Meta put around a city, and a dropped exclusion', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    fx.rewriteTargeting = (tg) => ({ geo_locations: { ...tg.geo_locations, cities: [{ key: '2418956', radius: 10, distance_unit: 'mile' }] } });
    const [ad] = await adapter.create(p, resolved, t.ctx);
    const diff = compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), p);
    expect(diff.unexpected).toEqual(['include:cities:2418956@10mi']);
    expect(diff.missing).toEqual(['include:cities:2418956', 'exclude:zips:US:59901', 'exclude:zips:US:59904']);
  });
  it('reads kilometres as miles so a radius round-trips', async () => {
    const km = { ...HOME_RADIUS, radius: { lat: 48.19, lng: -114.31, distance: 16.09, unit: 'km' as const } };
    const { adapter, t, resolved, plan: p } = await ready(plan({ geo: sampleGeo([km]) }));
    fx.rewriteTargeting = (tg) => ({ ...tg, geo_locations: { ...tg.geo_locations, custom_locations: [{ latitude: 48.19, longitude: -114.31, radius: 16.09, distance_unit: 'kilometer' }] } });
    const [ad] = await adapter.create(p, resolved, t.ctx);
    expect(compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), p).match).toBe(true);
  });
  it('replaceGeo sends only targeting, and not while the ad set is live', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    const geo2 = sampleGeo([MT_REGION]);
    const p2: AdPlan = { ...p, version: 2, geo: geo2 };
    const res2 = await adapter.resolve(geo2, t.ctx);
    const ap2 = { ...p2, approved_resolution_hash: res2.resolution_hash };
    await adapter.replaceGeo(ad, ap2, res2, t.ctx);
    const edit = fx.writes().at(-1)!;
    expect(Object.keys(edit.form)).toEqual(['targeting']);
    expect(geoHash(geo2)).toBe(res2.geo_hash);
    const set = ad.refs.find((r) => r.ref_type === 'group')!;
    fx.get(set.platform_id).status = 'ACTIVE';
    await expect(adapter.replaceGeo(ad, ap2, res2, t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'not_paused' });
  });
});

describe('kill path and rate policy', () => {
  async function live() {
    const r = await ready();
    const made = await r.adapter.create(r.plan, r.resolved, r.t.ctx);
    for (const m of made) await r.adapter.activate(m, activateContext(r.t.ctx));
    return { ...r, made };
  }
  it('activate flips the ad set, then the campaign, and only with an audit id', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    await expect(adapter.activate(ad, activateContext(t.ctx, ''))).rejects.toMatchObject({ code: 'no_audit' });
    const before = fx.writes().length;
    await adapter.activate(ad, activateContext(t.ctx));
    expect(fx.writes().slice(before).map((c) => c.path)).toEqual([ad.refs[1].platform_id, ad.root.platform_id]);
  });
  it('pauseAll works with the guard blocked, no Retry-After wait and heavy usage headers, at campaign level', async () => {
    const { adapter, t, plan: p, made } = await live();
    t.guard.block();
    fx.headers['x-ad-account-usage'] = JSON.stringify({ acc_id_util_pct: 99, reset_time_duration: 300 });
    const res = await adapter.pauseAll(killContext(p, fx.fetch));
    expect(res.failed).toEqual([]);
    expect(res.paused.map((r) => r.platform_id)).toEqual(made.map((m) => m.root.platform_id));
    expect(fx.writes().at(-1)).toMatchObject({ path: made[0].root.platform_id, form: { status: 'PAUSED' } });
    expect(t.guard.calls.length).toBeGreaterThan(0); // calls from before the block only
  });
  it('listActive reads every page and never follows paging.next', async () => {
    const { adapter, plan: p } = await ready();
    fx.pageSize = 2;
    for (let i = 0; i < 5; i++) fx.addActiveCampaign('act_1', `manual ${i}`);
    const active = await adapter.listActive(killContext(p, fx.fetch));
    expect(active).toHaveLength(5);
    expect(active.every((a) => a.plan_short_id === null)).toBe(true);
    expect(fx.calls.every((c) => !JSON.stringify(c).includes('SHOULD_NOT_BE_FOLLOWED'))).toBe(true);
  });
  it('pause reports a failure instead of throwing, and counts already-paused objects', async () => {
    const { adapter, plan: p, made } = await live();
    fx.fail((c) => c.method === 'POST' && c.form.status === 'PAUSED', () => fx.error(500, 1, undefined, 'boom'));
    const res = await adapter.pause(made.map((m) => m.root), killContext(p, fx.fetch));
    expect(res.paused).toEqual([]);
    expect(res.failed[0].error.kind).toBe('unknown');
    const again = await adapter.pause(made.map((m) => m.root), killContext(p, fx.fetch));
    expect(again.paused).toHaveLength(1);
    expect((await adapter.pause(made.map((m) => m.root), killContext(p, fx.fetch))).already_paused).toBe(1);
  });
  it('backs off guarded calls once Meta reports more than a third used, then recovers', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    let now = new Date('2027-01-01T00:00:00Z');
    const ctx = { ...t.ctx, now: () => now };
    await adapter.create(p, resolved, ctx);
    fx.headers['x-ad-account-usage'] = JSON.stringify({ acc_id_util_pct: 50, reset_time_duration: 120 });
    // The first call is let through and its answer carries the usage; every guarded call after it waits.
    await expect(adapter.findByName(p, ctx)).rejects.toMatchObject({ kind: 'rate', code: 'self_throttle' });
    const blocked = await adapter.findByName(p, ctx).catch((e: unknown) => e);
    expect(blocked).toBeInstanceOf(AdsError);
    expect(blocked).toMatchObject({ kind: 'rate', code: 'self_throttle' });
    expect((blocked as AdsError).retryAfterS).toBeGreaterThan(0);
    delete fx.headers['x-ad-account-usage'];
    now = new Date(now.getTime() + 121_000);
    await expect(adapter.findByName(p, ctx)).resolves.toHaveLength(1);
  });
});

describe('error mapping', () => {
  const h = (m: Record<string, string> = {}) => ({ get: (n: string) => m[n] ?? null });
  const map = (method: 'GET' | 'POST', status: number, code: number, sub?: number, headers = {}) =>
    mapMetaError(method, status, { error: { message: 'm', code, ...(sub ? { error_subcode: sub } : {}) } }, h(headers));
  it('names the radius error and says what to do', () => {
    const e = map('POST', 400, 100, 1815946);
    expect(e).toMatchObject({ kind: 'permanent', code: 'radius_multiple_locations' });
    expect(e.message).toContain('one ad set per location');
  });
  it('maps documented rate limits to waits', () => {
    expect(map('POST', 400, 613, 1487632)).toMatchObject({ kind: 'rate', retryAfterS: 3600 });
    expect(map('POST', 400, 613, 4841018)).toMatchObject({ kind: 'rate', retryAfterS: 35 });
    expect(map('POST', 400, 17, 1885172)).toMatchObject({ kind: 'rate', retryAfterS: 86_400 });
    expect(map('GET', 400, 80004)).toMatchObject({ kind: 'rate', retryAfterS: 300 });
    expect(map('GET', 400, 4, undefined, { 'x-business-use-case-usage': JSON.stringify({ '1': [{ estimated_time_to_regain_access: 7 }] }) })).toMatchObject({ kind: 'rate', retryAfterS: 420 });
    expect(map('GET', 429, 0, undefined, { 'retry-after': '12' })).toMatchObject({ kind: 'rate', retryAfterS: 12 });
  });
  it('maps auth, permission, transient and unknown', () => {
    expect(map('GET', 401, 190).kind).toBe('auth');
    expect(map('POST', 403, 200).kind).toBe('auth');
    expect(map('GET', 500, 2).kind).toBe('transient');
    expect(map('POST', 500, 2).kind).toBe('unknown');
    expect(map('POST', 400, 100).kind).toBe('permanent');
  });
  it('a lost POST is unknown, a lost GET is transient, and tokens never reach the message', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    fx.fail((c) => c.method === 'POST', () => { throw new Error(`socket hang up Bearer ${TOKEN}`); });
    const err = await adapter.create(p, resolved, t.ctx).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'unknown' });
    expect((err as Error).message).not.toContain(TOKEN);
    fx.fail((c) => c.method === 'GET', () => { throw new Error('timeout'); });
    await expect(adapter.findByName(p, t.ctx)).rejects.toMatchObject({ kind: 'transient' });
  });
  it('a create answered without an id is unknown, never retried blind', async () => {
    const { adapter, t, resolved, plan: p } = await ready();
    fx.fail((c) => c.method === 'POST', () => fx.reply(200, {}));
    await expect(adapter.create(p, resolved, t.ctx)).rejects.toMatchObject({ kind: 'unknown' });
  });
});

describe('it is registry-ready', () => {
  it('createAdapter returns a fresh Meta adapter', () => {
    const a = createAdapter() as CreatedAd | MetaAdsAdapter;
    expect((a as MetaAdsAdapter).platform).toBe('meta_ads');
    expect((a as MetaAdsAdapter).channels).toEqual(['facebook', 'instagram', 'reels']);
  });
});
