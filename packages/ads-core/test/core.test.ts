import {
  AdsError, AdsPartialCreateError, FakeAdsAdapter, assertCreatable, buildAdName, classifyHttp, defaultFakeCapabilities, evaluateCost, evaluateSupport, geoHash,
  groupGeoDrift, parseAdName, planFanOut, planShortId, scrub, summarizeGeo, validateGeo, validatePlan,
} from '../src/index';
import { activateContext, killContext, makeTestContext } from '../src/testkit/context';
import { EXCLUDE_ZIP, FLATHEAD_CITY, HOME_RADIUS, MT_REGION, SAMPLE_PLAN_ID, sampleGeo, samplePlan } from '../src/testkit/fixtures';

const codes = (xs: Array<{ code: string }>) => xs.map((x) => x.code);

describe('validateGeo', () => {
  it('accepts a normal geo', () => expect(validateGeo(sampleGeo())).toEqual([]));
  it('needs an include', () => expect(codes(validateGeo(sampleGeo([{ ...FLATHEAD_CITY, mode: 'exclude' }])))).toContain('no_include'));
  it('rejects same area both ways', () => {
    const c = codes(validateGeo(sampleGeo([FLATHEAD_CITY, { ...FLATHEAD_CITY, id: 'dup', mode: 'exclude' }])));
    expect(c).toContain('conflict');
  });
  it('rejects duplicate ids, excluded countries, bad radius, bad language', () => {
    const geo = sampleGeo([FLATHEAD_CITY, { ...FLATHEAD_CITY, name: 'x' } as never, { id: 'c', mode: 'exclude', kind: 'country', label: 'US', country: { iso2: 'US' } },
      { ...HOME_RADIUS, id: 'r', radius: { ...HOME_RADIUS.radius, distance: 0.5 } }], { languages: ['EN'] });
    const c = codes(validateGeo(geo));
    expect(c).toEqual(expect.arrayContaining(['duplicate_id', 'exclude_country', 'radius_out_of_range', 'bad_language']));
  });
  it('converts km for the radius range', () => {
    const km = (d: number) => sampleGeo([{ ...HOME_RADIUS, radius: { ...HOME_RADIUS.radius, unit: 'km', distance: d } }]);
    expect(validateGeo(km(80))).toEqual([]);
    expect(codes(validateGeo(km(81)))).toContain('radius_out_of_range');
  });
  it('needs the owner ack for non-US includes', () => {
    const ca = sampleGeo([{ id: 'ca', mode: 'include', kind: 'country', label: 'Canada', country: { iso2: 'CA' } }]);
    expect(codes(validateGeo(ca))).toContain('international_needs_ack');
    expect(validateGeo(ca, { ownerAckInternational: true })).toEqual([]);
  });
  it('allows a radius exclude in the neutral model (adapters decide)', () => {
    expect(validateGeo(sampleGeo([MT_REGION, { ...HOME_RADIUS, id: 'rx', mode: 'exclude' }]))).toEqual([]);
  });
  it('one postal_list rule holds many codes; the cap is per list, not per rule count', () => {
    const codesList = Array.from({ length: 500 }, (_, i) => String(10000 + i));
    expect(validateGeo(sampleGeo([MT_REGION, { ...EXCLUDE_ZIP, postal_list: { country: 'US', codes: codesList } }]))).toEqual([]);
  });
  it('geoHash ignores rule and code order', () => {
    const a = sampleGeo([FLATHEAD_CITY, EXCLUDE_ZIP]);
    const b = sampleGeo([{ ...EXCLUDE_ZIP, postal_list: { country: 'US', codes: ['59904', '59901'] } }, FLATHEAD_CITY]);
    expect(geoHash(a)).toBe(geoHash(b));
    expect(geoHash(a)).not.toBe(geoHash(sampleGeo([FLATHEAD_CITY])));
  });
  it('summarizes in English', () => expect(summarizeGeo(sampleGeo([HOME_RADIUS, EXCLUDE_ZIP]))).toBe('15 mi around Home field excluding Excluded ZIPs'));
});

describe('validatePlan', () => {
  it('accepts the sample', () => expect(validatePlan(samplePlan())).toEqual([]));
  it('requires special_ad_categories, max total and https', () => {
    const c = codes(validatePlan({ ...samplePlan(), special_ad_categories: undefined as never, max_total_cents: 0, creative: { ...samplePlan().creative, landing_url: 'http://x' } }));
    expect(c).toEqual(expect.arrayContaining(['special_ad_categories_required', 'no_max_total', 'bad_landing_url']));
  });
  it('detects geo drift inside a plan group', () => {
    const g = '11111111-1111-4111-8111-111111111111';
    const a = samplePlan({ plan_group_id: g });
    const b = samplePlan({ plan_group_id: g, id: '22222222-2222-4222-8222-222222222222', platform: 'google_ads', geo: sampleGeo([MT_REGION]) });
    expect(groupGeoDrift([a, b]).map((p) => p.platform)).toEqual(['google_ads']);
    expect(groupGeoDrift([a, { ...b, geo: a.geo }])).toEqual([]);
  });
});

describe('support, fan-out and cost', () => {
  const meta = defaultFakeCapabilities({ radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: true }, max_fan_out: 3, daily_overspend_factor: 2 });
  const radii = (n: number) => Array.from({ length: n }, (_, i) => ({ ...HOME_RADIUS, id: `r${i}` }));
  it('fans out one unit per include radius, excludes in every unit', () => {
    const plan = samplePlan({ geo: sampleGeo([...radii(2).map((r, i) => ({ ...r, radius: { ...r.radius, lat: 48 + i } })), FLATHEAD_CITY, EXCLUDE_ZIP]) });
    const units = planFanOut(plan, meta);
    expect(units.map((u) => u.unit_key)).toEqual(['u0', 'r1', 'r2']);
    for (const u of units) expect(u.rules.map((r) => r.id)).toContain(EXCLUDE_ZIP.id);
  });
  it('refuses a fan-out above the adapter limit', () => {
    const plan = samplePlan({ geo: sampleGeo(radii(4).map((r, i) => ({ ...r, radius: { ...r.radius, lat: 48 + i } }))) });
    const s = evaluateSupport(plan, meta, ['facebook']);
    expect(s.unsupported).toBe(true);
    expect(codes(s.plan_issues)).toContain('fan_out_too_large');
  });
  it('splits budget across units without losing a cent, and doubles daily worst case', () => {
    const plan = samplePlan({ geo: sampleGeo(radii(3).map((r, i) => ({ ...r, radius: { ...r.radius, lat: 48 + i } }))), budget: { kind: 'daily', amount_cents: 1000 } });
    const c = evaluateCost(plan, meta);
    expect(c.units.map((u) => u.budget_cents)).toEqual([334, 333, 333]);
    expect(c.worst_case_total_cents).toBe(1000 * 2 * 2); // 2 days, factor 2
    expect(c.warnings.join(' ')).toMatch(/exceeds max_total_cents/);
  });
  it('flags unsupported radius exclude, out-of-range radius and big postal lists', () => {
    const caps = defaultFakeCapabilities({ max_postal_codes_per_rule: 1 });
    const plan = samplePlan({ geo: sampleGeo([MT_REGION, { ...HOME_RADIUS, id: 'rx', mode: 'exclude' }, EXCLUDE_ZIP]) });
    const s = evaluateSupport(plan, caps, ['facebook']);
    expect(s.rules.filter((r) => r.fidelity === 'unsupported').map((r) => r.rule_id).sort()).toEqual(['rule-zip-ex', 'rx']);
  });
  it('reports audience presence and language fidelity', () => {
    const caps = defaultFakeCapabilities({ audience_presence: { people_in_area: { fidelity: 'approximated', reason: 'home+recent' }, people_in_or_interested: { fidelity: 'exact' } }, languages: { fidelity: 'unsupported', reason: 'no language' } });
    const s = evaluateSupport(samplePlan({ geo: sampleGeo(undefined, { languages: ['es'] }) }), caps, ['facebook']);
    expect(s.audience_presence.fidelity).toBe('approximated');
    expect(s.needs_ack).toBe(true);
    expect(s.unsupported).toBe(true);
  });
});

describe('errors, names', () => {
  it('scrubs credentials from messages', () => {
    const e = new AdsError('permanent', 'failed with Bearer abcdefghijklmnop and client_secret=supersecret1 and EAAB1234567890123456789012');
    expect(e.message).not.toMatch(/abcdefghijklmnop|supersecret1|EAAB1234/);
    expect(scrub('plain text')).toBe('plain text');
  });
  it('maps http statuses', () => {
    expect(classifyHttp(401).kind).toBe('auth');
    expect(classifyHttp(429, '12')).toEqual({ kind: 'rate', retryAfterS: 12 });
    expect(classifyHttp(503).kind).toBe('transient');
    expect(classifyHttp(400).kind).toBe('permanent');
  });
  it('round-trips the short id tag and keeps it when the name is long', () => {
    const plan = samplePlan({ name: 'x'.repeat(300) });
    const n = buildAdName(plan, 'r2', 60);
    expect(n.length).toBeLessThanOrEqual(60);
    expect(parseAdName(n)).toEqual({ plan_short_id: planShortId(SAMPLE_PLAN_ID), unit_key: 'r2' });
    expect(parseAdName('made by hand')).toBeNull();
  });
});

describe('FakeAdsAdapter behavior', () => {
  async function setup(adapter = new FakeAdsAdapter(), planOver = {}) {
    const plan0 = samplePlan(planOver);
    const t = makeTestContext(plan0);
    const resolved = await adapter.resolve(plan0.geo, t.ctx);
    const plan = { ...plan0, approved_resolution_hash: resolved.resolution_hash };
    return { adapter, t, resolved, plan };
  }

  it('a failure after the first object throws a partial error naming what exists, all PAUSED', async () => {
    const adapter = new FakeAdsAdapter({ faults: [{ op: 'create', after: 1, kind: 'permanent' }] });
    const { t, resolved, plan } = await setup(adapter);
    const err = await adapter.create(plan, resolved, t.ctx).catch((e) => e);
    expect(err).toBeInstanceOf(AdsPartialCreateError);
    expect(err.refs).toHaveLength(1);
    expect(t.refs).toHaveLength(1);
    expect(adapter.snapshot().every((o) => o.status === 'paused')).toBe(true);
  });

  it('after an unknown result the object exists; findByName + replay finishes without duplicates', async () => {
    const adapter = new FakeAdsAdapter({ faults: [{ op: 'create', after: 1, kind: 'unknown', landed: true }] });
    const { t, resolved, plan } = await setup(adapter);
    await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'unknown' });
    expect(adapter.snapshot()).toHaveLength(2); // campaign + the group that landed
    const again = await adapter.create(plan, resolved, t.ctx);
    expect(again).toHaveLength(1);
    expect(adapter.snapshot()).toHaveLength(3); // exactly one campaign, group, ad
    expect(again[0].newly_created).toBe(true);
  });

  it('readBack sees a platform that stored a wider audience', async () => {
    const { adapter, t, resolved, plan } = await setup();
    const [m] = await adapter.create(plan, resolved, t.ctx);
    adapter.distortReadBack = (s) => ({ ...s, rules: [...s.rules, { mode: 'include', platform_id: 'extra', platform_type: 'x' }] });
    const stored = await adapter.readBack(m, t.ctx);
    expect(stored.rules.some((r) => r.platform_id === 'extra')).toBe(true);
  });

  it('a failed pause is reported, not thrown away; pauseAll catches an object set ACTIVE outside', async () => {
    const { adapter, t, resolved, plan } = await setup();
    const [m] = await adapter.create(plan, resolved, t.ctx);
    adapter.activateExternally(m.root.platform_id);
    const res = await adapter.pauseAll(killContext(plan));
    expect(res.paused.map((p) => p.platform_id)).toEqual([m.root.platform_id]);
    const bad = await adapter.pause([{ ...m.root, platform_id: 'nope' }], killContext(plan));
    expect(bad.failed).toHaveLength(1);
  });

  it('activate then pause leaves nothing active; activation needs the audit id', async () => {
    const { adapter, t, resolved, plan } = await setup();
    const [m] = await adapter.create(plan, resolved, t.ctx);
    await adapter.activate(m, activateContext(t.ctx));
    expect(adapter.statusOf(m.root.platform_id)).toBe('active');
    await adapter.pause([m.root], killContext(plan));
    expect(adapter.statusOf(m.root.platform_id)).toBe('paused');
  });

  it('assertCreatable refuses an unapproved approximated include and an unexact exclude', async () => {
    const adapter = new FakeAdsAdapter({ resolveFidelity: { region: 'approximated' }, capabilities: { geo: { ...defaultFakeCapabilities().geo, region: { include: 'approximated', exclude: 'approximated' } } } });
    const plan0 = samplePlan({ geo: sampleGeo([FLATHEAD_CITY, MT_REGION, { ...MT_REGION, id: 'ex-region', mode: 'exclude', region: { country: 'US', code: 'WA' }, label: 'Washington' }]) });
    const t = makeTestContext(plan0);
    const resolved = await adapter.resolve(plan0.geo, t.ctx);
    expect(() => assertCreatable({ ...plan0, approved_resolution_hash: resolved.resolution_hash }, resolved, adapter.capabilities, adapter.channels)).toThrow(/excludes must be exact/);
  });
});
