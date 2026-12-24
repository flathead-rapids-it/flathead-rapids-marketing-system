// Google Ads (Demand Gen) adapter: the ads-core contract kit plus the Google-specific rules.
// Every call goes to GoogleFixture. No network, no credentials, no real account.
import { AdsError, compareStored, geoHash, planShortId } from '@frys/ads-core';
import type { AdPlan, KillContext } from '@frys/ads-core';
import { EXCLUDE_ZIP, FLATHEAD_CITY, HOME_RADIUS, MT_REGION, activateContext, killContext, makeTestContext, runAdsAdapterContract, sampleGeo, samplePlan } from '@frys/ads-core/testkit';
import { GoogleAdsAdapter } from '../../src/adapters/google/adapter';
import { createAdapter, MemoryOpsLedger, OpsBudget } from '../../src/adapters/google/index';
import { discoverAdapters } from '../../src/adapters/index';
import { GoogleFixture } from './google-fixture';

const ACCOUNT = { platform_account_id: '1234567890', env: 'sandbox' as const };
const plan = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({ platform: 'google_ads', channels: ['demand_gen'], account: ACCOUNT, ...over });

// ---------------------------------------------------------------- the shared contract

let contractFx = new GoogleFixture();
runAdsAdapterContract('google_ads', {
  make: () => { contractFx = new GoogleFixture(); return { adapter: new GoogleAdsAdapter(), fetch: contractFx.fetch }; },
  plan: plan(),
  addForeignActive: () => contractFx.addCampaign('Manual campaign made in the Google UI'),
});

// ---------------------------------------------------------------- helpers

async function setup(over: Partial<AdPlan> = {}, opts: ConstructorParameters<typeof GoogleAdsAdapter>[0] = {}) {
  const fx = new GoogleFixture();
  const adapter = new GoogleAdsAdapter(opts);
  const p0 = plan(over);
  const t = makeTestContext(p0, fx.fetch);
  const resolved = await adapter.resolve(p0.geo, t.ctx);
  const p = { ...p0, approved_resolution_hash: resolved.resolution_hash };
  return { fx, adapter, t, resolved, plan: p };
}
const kill = (fx: GoogleFixture): KillContext => killContext(plan(), fx.fetch);
const mutateOps = (fx: GoogleFixture, i = 0) => fx.mutateCalls()[i].body.mutateOperations as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---------------------------------------------------------------- capabilities and supports

describe('supports()', () => {
  const a = new GoogleAdsAdapter();
  it('accepts the sample plan and asks for approval, because PRESENCE is not strictly "in the area"', () => {
    const r = a.supports(plan());
    expect(r.unsupported).toBe(false);
    expect(r.audience_presence.fidelity).toBe('approximated');
    expect(r.needs_ack).toBe(true);
    expect(a.supports(plan({ geo: sampleGeo([FLATHEAD_CITY], { audience_presence: 'people_in_or_interested' }) })).needs_ack).toBe(false);
  });
  it('cannot exclude a radius or a DMA', () => {
    const geo = sampleGeo([FLATHEAD_CITY, { ...HOME_RADIUS, id: 'rx', mode: 'exclude' }, { id: 'dx', mode: 'exclude', kind: 'dma', label: 'Missoula MT', dma: { code: '762' } }]);
    const r = a.supports(plan({ geo }));
    expect(r.unsupported).toBe(true);
    expect(r.rules.find((x) => x.rule_id === 'rx')).toMatchObject({ fidelity: 'unsupported', reason: expect.stringContaining('cannot be excluded') });
    expect(r.rules.find((x) => x.rule_id === 'dx')?.fidelity).toBe('unsupported');
  });
  it('refuses languages, other channels (classic YouTube Video is report-only), special categories and a bad customer id', () => {
    expect(a.supports(plan({ geo: sampleGeo([FLATHEAD_CITY], { languages: ['es'] }) })).unsupported).toBe(true);
    const video = a.supports(plan({ channels: ['youtube_video'] }));
    expect(video.plan_issues.map((i) => i.code)).toContain('bad_channel');
    expect(a.supports(plan({ special_ad_categories: ['housing'] })).plan_issues.map((i) => i.code)).toContain('special_ad_category_unsupported');
    expect(a.supports(plan({ account: { platform_account_id: '12345', env: 'sandbox' } })).plan_issues.map((i) => i.code)).toContain('bad_customer_id');
    expect(a.supports(plan({ placements: ['tiktok'] })).plan_issues.map((i) => i.code)).toContain('bad_placement');
  });
  it('costs a daily budget at 2x per day (Google Help: up to twice the average daily budget)', () => {
    const c = a.describeCost(plan());
    expect(c.daily_overspend_factor).toBe(2);
    expect(c.worst_case_total_cents).toBe(500 * 2 * 2); // 500 cents, 2 days, 2x
    expect(c.warnings.join(' ')).toContain('Google Ads API operations');
  });
});

// ---------------------------------------------------------------- resolve

describe('resolve()', () => {
  it('maps city, region, zip codes and country to geo target constants, in one lookup per 25 names', async () => {
    const { fx, resolved } = await setup({ geo: sampleGeo([FLATHEAD_CITY, MT_REGION, EXCLUDE_ZIP, { id: 'c', mode: 'include', kind: 'country', label: 'US', country: { iso2: 'US' } }]) });
    const by = Object.fromEntries(resolved.rules.map((r) => [r.rule_id, r]));
    expect(by['rule-city-kalispell']).toMatchObject({ fidelity: 'exact', places: [{ platform_id: '1026000', platform_type: 'City', platform_label: 'Kalispell,Montana,United States' }] });
    expect(by['rule-region-mt'].places[0].platform_id).toBe('21165');
    expect(by['rule-zip-ex'].places.map((p) => p.platform_id).sort()).toEqual(['9059901', '9059904']);
    expect(by.c.places[0].platform_id).toBe('2840');
    expect(fx.count(/suggest$/)).toBe(1); // all US names in one request
    expect(fx.calls.find((c) => /suggest$/.test(c.path))!.body).toMatchObject({ locale: 'en', countryCode: 'US' });
  });
  it('splits more than 25 names into several lookups', async () => {
    const codes = Array.from({ length: 30 }, (_, i) => String(59000 + i));
    const { fx, resolved } = await setup({ geo: sampleGeo([FLATHEAD_CITY, { id: 'z', mode: 'exclude', kind: 'postal_list', label: 'zips', postal_list: { country: 'US', codes } }]) });
    expect(fx.count(/suggest$/)).toBe(2);
    expect(resolved.rules.find((r) => r.rule_id === 'z')?.fidelity).toBe('unresolved'); // the fixture knows 3 zips only
  });
  it('does not guess: an ambiguous city is unresolved until the state is given', async () => {
    const city = (region?: string) => ({ id: 's', mode: 'include' as const, kind: 'city' as const, label: 'Springfield', city: { country: 'US', ...(region ? { region } : {}), name: 'Springfield' } });
    const a = await setup({ geo: sampleGeo([city()]) });
    expect(a.resolved.rules[0]).toMatchObject({ fidelity: 'unresolved', places: [] });
    expect(a.resolved.rules[0].note).toContain('matches 2 places');
    const b = await setup({ geo: sampleGeo([city('IL')]) });
    expect(b.resolved.rules[0]).toMatchObject({ fidelity: 'exact', places: [{ platform_id: '1015000' }] });
    const c = await setup({ geo: sampleGeo([{ id: 'o', mode: 'include', kind: 'city', label: 'Oldtown', city: { country: 'US', region: 'MT', name: 'Oldtown' } }]) });
    expect(c.resolved.rules[0].fidelity).toBe('unresolved'); // REMOVAL_PLANNED
  });
  it('marks a DMA approximated and a radius exact without any lookup, and a radius exclude unsupported', async () => {
    const geo = sampleGeo([HOME_RADIUS, { id: 'd', mode: 'include', kind: 'dma', label: 'Missoula MT', dma: { code: '762' } }, { ...HOME_RADIUS, id: 'rx', mode: 'exclude', radius: { lat: 47, lng: -114, distance: 5, unit: 'km' } }]);
    const { fx, resolved } = await setup({ geo });
    const by = Object.fromEntries(resolved.rules.map((r) => [r.rule_id, r]));
    expect(by.d).toMatchObject({ fidelity: 'approximated', places: [{ platform_id: '200762', platform_type: 'DMA Region' }] });
    expect(by[HOME_RADIUS.id]).toMatchObject({ fidelity: 'exact', places: [{ platform_id: 'prox:48190000:-114310000:15.00' }] });
    expect(by.rx.fidelity).toBe('unsupported');
    expect(fx.calls.find((c) => /suggest$/.test(c.path))!.body.locationNames.names).toEqual(['Missoula MT']);
  });
  it('maps the presence setting and carries the platform value into the hash', async () => {
    const a = await setup({ geo: sampleGeo([FLATHEAD_CITY]) });
    const b = await setup({ geo: sampleGeo([FLATHEAD_CITY], { audience_presence: 'people_in_or_interested' }) });
    expect(a.resolved.audience_presence).toMatchObject({ platform_value: 'PRESENCE', fidelity: 'approximated' });
    expect(b.resolved.audience_presence).toMatchObject({ platform_value: 'PRESENCE_OR_INTEREST', fidelity: 'exact' });
  });
});

// ---------------------------------------------------------------- create

describe('create()', () => {
  it('sends ONE atomic mutate with a PAUSED campaign and ad group, geo, presence, end date and a non-shared budget', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    expect(fx.mutateCalls().length).toBe(1);
    expect(fx.mutateCalls()[0].body).toMatchObject({ partialFailure: false });
    expect(fx.mutateCalls()[0].path).toBe('/v26/customers/1234567890/googleAds:mutate');
    const ops = mutateOps(fx);
    const budget = ops[0].campaignBudgetOperation.create;
    expect(budget).toMatchObject({ explicitlyShared: false, amountMicros: '5000000' });
    const camp = ops[1].campaignOperation.create;
    expect(camp).toMatchObject({
      status: 'PAUSED', advertisingChannelType: 'DEMAND_GEN',
      geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
      demandGenCampaignSettings: { upgradedTargeting: false },
      // 2027-03-01T00:00Z is Feb 28 in Denver; 2 flight days end on Mar 1.
      startDateTime: '2027-02-28 00:00:00', endDateTime: '2027-03-01 23:59:59',
    });
    expect(camp.name).toBe(ad.name);
    expect(ad.name).toContain(`[fr:${planShortId(p.id)}:u0]`);
    expect(ops[2].adGroupOperation.create).toMatchObject({ status: 'PAUSED', demandGenAdGroupSettings: { channelControls: { selectedChannels: { youtubeInFeed: true, youtubeInStream: true, youtubeShorts: true } } } });
    const crit = ops.slice(3).map((o) => o.campaignCriterionOperation.create);
    expect(crit.filter((c) => c.negative === false).map((c) => c.location.geoTargetConstant)).toEqual(['geoTargetConstants/1026000']);
    expect(crit.filter((c) => c.negative === true).map((c) => c.location.geoTargetConstant).sort()).toEqual(['geoTargetConstants/9059901', 'geoTargetConstants/9059904']);
    expect(JSON.stringify(ops)).not.toMatch(/"status":"ENABLED"/);
    expect(ad.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    expect(t.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
  });

  it('uses PRESENCE_OR_INTEREST only when the plan asks for people_in_or_interested', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup({ geo: sampleGeo([FLATHEAD_CITY], { audience_presence: 'people_in_or_interested' }) });
    await adapter.create(p, resolved, t.ctx);
    expect(mutateOps(fx)[1].campaignOperation.create.geoTargetTypeSetting).toEqual({ positiveGeoTargetType: 'PRESENCE_OR_INTEREST', negativeGeoTargetType: 'PRESENCE' });
  });

  it('puts a lifetime budget in a campaign total budget, and honours placements', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup({ budget: { kind: 'lifetime', amount_cents: 1200 }, placements: ['youtube_shorts'] });
    await adapter.create(p, resolved, t.ctx);
    expect(mutateOps(fx)[0].campaignBudgetOperation.create).toMatchObject({ period: 'CUSTOM_PERIOD', totalAmountMicros: '12000000' });
    expect(mutateOps(fx)[2].adGroupOperation.create.demandGenAdGroupSettings.channelControls.selectedChannels).toEqual({ youtubeShorts: true });
  });

  it('writes geo on the ad group when geoLevel is ad_group', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup({}, { geoLevel: 'ad_group' });
    const [ad] = await adapter.create(p, resolved, t.ctx);
    expect(mutateOps(fx)[1].campaignOperation.create.demandGenCampaignSettings.upgradedTargeting).toBe(true);
    expect(mutateOps(fx).slice(3).every((o) => !!o.adGroupCriterionOperation)).toBe(true);
    expect(compareStored(ad, resolved, await adapter.readBack(ad, t.ctx), p).match).toBe(true);
  });

  it('sends a proximity criterion for a radius and reads it back equal', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup({ geo: sampleGeo([HOME_RADIUS]) });
    const [ad] = await adapter.create(p, resolved, t.ctx);
    expect(mutateOps(fx)[3].campaignCriterionOperation.create).toEqual({
      campaign: expect.any(String), proximity: { geoPoint: { latitudeInMicroDegrees: 48190000, longitudeInMicroDegrees: -114310000 }, radius: 15, radiusUnits: 'MILES' },
    });
    expect(compareStored(ad, resolved, await adapter.readBack(ad, t.ctx), p)).toMatchObject({ match: true, missing: [], unexpected: [] });
  });

  it('refuses before any call: unresolved geo, a classic Video channel, special category', async () => {
    const s = await setup({ geo: sampleGeo([{ id: 'u', mode: 'include', kind: 'city', label: 'Nowhere', city: { country: 'US', region: 'MT', name: 'Nowhere' } }]) });
    await expect(s.adapter.create(s.plan, s.resolved, s.t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    const v = await setup({ channels: ['youtube_video'] });
    await expect(v.adapter.create(v.plan, v.resolved, v.t.ctx)).rejects.toMatchObject({ kind: 'refused', message: expect.stringContaining('unsupported channel') });
    const c = await setup({ special_ad_categories: ['credit'] });
    await expect(c.adapter.create(c.plan, c.resolved, c.t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    for (const x of [s, v, c]) expect(x.fx.mutateCalls()).toEqual([]);
  });

  it('refuses a real Google account in the sandbox lane, a test account in production, and a non-USD account', async () => {
    const real = await setup();
    real.fx.testAccount = false;
    await expect(real.adapter.create(real.plan, real.resolved, real.t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'lane_mismatch' });
    const prod = await setup({ account: { platform_account_id: '1234567890', env: 'production' } });
    await expect(prod.adapter.create(prod.plan, prod.resolved, prod.t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'lane_mismatch' });
    const eur = await setup();
    eur.fx.currency = 'EUR';
    await expect(eur.adapter.create(eur.plan, eur.resolved, eur.t.ctx)).rejects.toMatchObject({ kind: 'refused', code: 'bad_currency' });
    for (const x of [real, prod, eur]) expect(x.fx.mutateCalls()).toEqual([]);
  });

  it('a lost answer after the campaign landed is "unknown", and a replay finds it by name instead of making a second one', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    fx.faults.push({ match: /googleAds:mutate$/, afterApply: true, throwNetwork: true });
    await expect(adapter.create(p, resolved, t.ctx)).rejects.toMatchObject({ kind: 'unknown' });
    expect(fx.campaigns.size).toBe(1);
    const found = await adapter.findByName(p, t.ctx);
    expect(found.length).toBe(1);
    const again = await adapter.create(p, resolved, t.ctx);
    expect(again[0]).toMatchObject({ newly_created: false, root: { platform_id: found[0].root.platform_id } });
    expect(fx.campaigns.size).toBe(1);
    expect(fx.mutateCalls().length).toBe(1);
  });

  it('a 5xx on a create is "unknown", never "transient" (it may have landed)', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    fx.faults.push({ match: /googleAds:mutate$/, status: 503 });
    await expect(adapter.create(p, resolved, t.ctx)).rejects.toMatchObject({ kind: 'unknown', httpStatus: 503 });
  });

  it('a rejected create leaves no refs and maps Google\'s error code', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    fx.faults.push({ match: /googleAds:mutate$/, status: 400, body: { error: { code: 400, message: 'bad', details: [{ errors: [{ errorCode: { campaignError: 'CAMPAIGN_NAME_IS_MANDATORY' }, message: 'bad' }] }] } } });
    await expect(adapter.create(p, resolved, t.ctx)).rejects.toMatchObject({ kind: 'permanent', code: 'CampaignError.CAMPAIGN_NAME_IS_MANDATORY' });
    expect(fx.campaigns.size).toBe(0);
    expect(t.refs).toEqual([]);
  });
});

// ---------------------------------------------------------------- validate (validate_only)

describe('validate()', () => {
  it('runs the whole create as validate_only and changes nothing', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const r = await adapter.validate(p, resolved, t.ctx);
    expect(r).toMatchObject({ ok: true, platform_dry_run: 'passed' });
    expect(fx.mutateCalls().length).toBe(1);
    expect(fx.mutateCalls()[0].body.validateOnly).toBe(true);
    expect(fx.campaigns.size).toBe(0);
  });
  it('reports a platform rejection as a failed dry run with Google\'s error code', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    fx.faults.push({ match: /googleAds:mutate$/, status: 400, body: { error: { code: 400, message: 'too low', details: [{ errors: [{ errorCode: { campaignBudgetError: 'BUDGET_BELOW_PER_DAY_MINIMUM' }, message: 'budget too low' }] }] } } });
    const r = await adapter.validate(p, resolved, t.ctx);
    expect(r.ok).toBe(false);
    expect(r.platform_dry_run).toBe('failed');
    expect(r.issues.find((i) => i.code === 'platform_dry_run_failed')?.message).toContain('CampaignBudgetError.BUDGET_BELOW_PER_DAY_MINIMUM');
  });
  it('makes no platform call when the local check already fails', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup({ special_ad_categories: ['housing'] });
    const r = await adapter.validate(p, resolved, t.ctx);
    expect(r).toMatchObject({ ok: false, platform_dry_run: 'not_available' });
    expect(fx.mutateCalls()).toEqual([]);
  });
  it('does not call a lane mismatch a platform failure', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    fx.testAccount = false;
    const r = await adapter.validate(p, resolved, t.ctx);
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain('lane_mismatch');
    expect(fx.mutateCalls()).toEqual([]);
  });
});

// ---------------------------------------------------------------- read back and replace geo

describe('readBack() and replaceGeo()', () => {
  it('catches geo at the OTHER level (a wider audience) and a changed presence setting', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    const group = ad.refs.find((r) => r.ref_type === 'group')!.platform_id;
    fx.addAdGroupCriterion(group, '2840'); // someone added "United States" on the ad group
    const diff = compareStored(ad, resolved, await adapter.readBack(ad, t.ctx), p);
    expect(diff.match).toBe(false);
    expect(diff.unexpected).toEqual(['include:2840']);
    fx.campaigns.get(ad.root.platform_id)!.geoTargetTypeSetting.positiveGeoTargetType = 'PRESENCE_OR_INTEREST';
    expect(compareStored(ad, resolved, await adapter.readBack(ad, t.ctx), p).presence_mismatch).toBe(true);
    fx.campaigns.get(ad.root.platform_id)!.geoTargetTypeSetting = { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE_OR_INTEREST' };
    expect(compareStored(ad, resolved, await adapter.readBack(ad, t.ctx), p).presence_mismatch).toBe(true);
  });
  it('flags an ENABLED campaign as not paused', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    fx.campaigns.get(ad.root.platform_id)!.status = 'ENABLED';
    expect(compareStored(ad, resolved, await adapter.readBack(ad, t.ctx), p).not_paused).toEqual([`campaign:${ad.root.platform_id}`]);
  });

  it('replaces geo in ONE mutate: adds the new places and leaves shared ones alone', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    const geo2 = sampleGeo([FLATHEAD_CITY, MT_REGION, EXCLUDE_ZIP]); // adds Montana, keeps city and zips
    const res2 = await adapter.resolve(geo2, t.ctx);
    const p2 = { ...p, version: 2, geo: geo2, approved_resolution_hash: res2.resolution_hash };
    fx.calls.length = 0;
    await adapter.replaceGeo(ad, p2, res2, t.ctx);
    expect(fx.mutateCalls().length).toBe(1);
    const ops = mutateOps(fx);
    expect(ops.map((o) => Object.keys(o)[0])).toEqual(['campaignCriterionOperation']);
    expect(ops[0].campaignCriterionOperation.create.location.geoTargetConstant).toBe('geoTargetConstants/21165');
    const updated = { ...ad, geo_rule_ids: geo2.rules.map((r) => r.id) };
    expect(compareStored(updated, res2, await adapter.readBack(updated, t.ctx), p2).match).toBe(true);
  });
  it('replaces a whole geo with removes and creates together, and fixes the presence setting in the same request', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    const geo2 = sampleGeo([MT_REGION], { audience_presence: 'people_in_or_interested' });
    const res2 = await adapter.resolve(geo2, t.ctx);
    const p2 = { ...p, version: 2, geo: geo2, approved_resolution_hash: res2.resolution_hash };
    fx.calls.length = 0;
    await adapter.replaceGeo(ad, p2, res2, t.ctx);
    expect(fx.mutateCalls().length).toBe(1);
    const kinds = mutateOps(fx).map((o) => (o.campaignOperation ? 'setting' : o.campaignCriterionOperation.remove ? 'remove' : 'create'));
    expect(kinds).toEqual(['setting', 'remove', 'remove', 'remove', 'create']);
    expect(fx.campaigns.get(ad.root.platform_id)!.geoTargetTypeSetting).toEqual({ positiveGeoTargetType: 'PRESENCE_OR_INTEREST', negativeGeoTargetType: 'PRESENCE' });
    expect(fx.campaigns.get(ad.root.platform_id)!.status).toBe('PAUSED');
  });
  it('does nothing when the geo is already what was asked', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    fx.calls.length = 0;
    await adapter.replaceGeo(ad, p, resolved, t.ctx);
    expect(fx.mutateCalls()).toEqual([]);
  });
  it('refuses an unapproved approximated geo before touching the platform', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    fx.calls.length = 0;
    await expect(adapter.replaceGeo(ad, { ...p, approved_resolution_hash: undefined }, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    expect(fx.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------- activate, pause, kill

describe('activate(), pause() and pauseAll()', () => {
  it('activates the campaign and its ad group, and only with an audit id', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    await adapter.activate(ad, activateContext(t.ctx));
    expect(fx.campaigns.get(ad.root.platform_id)!.status).toBe('ENABLED');
    expect([...fx.adGroups.values()].map((g) => g.status)).toEqual(['ENABLED']);
    await expect(adapter.activate(ad, activateContext(t.ctx, ''))).rejects.toMatchObject({ kind: 'refused' });
  });
  it('pauses at campaign level with one lookup and one mutate, and tells a failed pause from a paused one', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    await adapter.activate(ad, activateContext(t.ctx));
    const ghost = { ...ad.root, platform_id: '999999' };
    fx.calls.length = 0;
    const r = await adapter.pause([ad.root, ghost], kill(fx));
    expect(r.paused.map((x) => x.platform_id)).toEqual([ad.root.platform_id]);
    expect(r.failed).toEqual([{ platform_id: '999999', error: { kind: 'permanent', message: 'campaign not found' } }]);
    expect(fx.calls.length).toBe(2);
  });
  it('pauseAll() pauses ours and foreign campaigns, and reports the foreign one', async () => {
    const { fx, adapter, t, resolved, plan: p } = await setup();
    const [ad] = await adapter.create(p, resolved, t.ctx);
    await adapter.activate(ad, activateContext(t.ctx));
    const foreign = fx.addCampaign('Made in the UI');
    const r = await adapter.pauseAll(kill(fx));
    expect(r.paused.map((x) => x.platform_id).sort()).toEqual([ad.root.platform_id, foreign].sort());
    expect(r.foreign_paused.map((x) => x.platform_id)).toEqual([foreign]);
    expect(await adapter.listActive(kill(fx))).toEqual([]);
  });
  it('reports one rejected pause without blocking the others (partial failure)', async () => {
    const { fx, adapter } = await setup();
    const a = fx.addCampaign('A');
    const b = fx.addCampaign('B');
    // Remove the second campaign between the list and the mutate so its operation fails.
    const original = fx.fetch;
    const racing: typeof fx.fetch = async (url, init) => { const res = await original(url, init); if (/googleAds:search$/.test(url) && /status = 'ENABLED'/.test(String(init?.body))) fx.campaigns.delete(b); return res; };
    const r = await adapter.pauseAll({ ...kill(fx), fetch: racing });
    expect(r.paused.map((x) => x.platform_id)).toEqual([a]);
    expect(r.failed.map((x) => x.platform_id)).toEqual([b]);
  });
});

// ---------------------------------------------------------------- ops budget (Explorer: 2,880 a day)

describe('daily operations budget', () => {
  it('counts searches as 1 and every mutate item as 1', async () => {
    const budget = new OpsBudget(new MemoryOpsLedger());
    const { fx, adapter, t, resolved, plan: p } = await setup({}, { budget });
    const before = budget.used(t.ctx.now());
    await adapter.create(p, resolved, t.ctx);
    // customer 1 + name lookup 1 + (budget, campaign, ad group, 1 include, 2 excludes) 6
    expect(budget.used(t.ctx.now()) - before).toBe(8);
    expect(fx.mutateCalls().length).toBe(1);
  });
  it('refuses normal calls once only the kill reserve is left, but never the kill path', async () => {
    const ledger = new MemoryOpsLedger();
    const budget = new OpsBudget(ledger, { limits: { sandbox: 100, production: 2880 }, killReserve: 20 });
    const { fx, adapter, t, resolved, plan: p } = await setup({}, { budget });
    ledger.record(75, t.ctx.now()); // 75 + resolve's 1 = 76 used; 80 usable
    const err = await adapter.create(p, resolved, t.ctx).then(() => null, (e: unknown) => e as AdsError);
    expect(err).toMatchObject({ kind: 'rate', code: 'ops_budget' });
    expect((err as AdsError).retryAfterS).toBeGreaterThan(0);
    expect(fx.mutateCalls()).toEqual([]);
    const a = fx.addCampaign('Live');
    const r = await adapter.pauseAll(kill(fx));
    expect(r.paused.map((x) => x.platform_id)).toEqual([a]);
    expect(budget.used(t.ctx.now())).toBe(76 + 2 + 2); // create used 2 lookups before the mutate was refused; the 2 kill calls were counted
  });
  it('frees budget after 24 hours', () => {
    const ledger = new MemoryOpsLedger();
    const t0 = new Date('2027-01-01T00:00:00Z');
    ledger.record(50, t0);
    expect(ledger.secondsUntilFree(60, 100, new Date(t0.getTime() + 1000))).toBe(86_399);
    expect(ledger.used(new Date(t0.getTime() + 86_399_000))).toBe(50);
    expect(ledger.used(new Date(t0.getTime() + 86_401_000))).toBe(0);
  });
});

// ---------------------------------------------------------------- credentials and errors

describe('credentials and error mapping', () => {
  const creds = { client_id: 'cid', client_secret: 'sekrit-value-1234', refresh_token: 'good-refresh', login_customer_id: '111-222-3333' };

  it('exchanges the refresh token once, sends a Bearer token and login-customer-id, and never a developer token', async () => {
    const { fx, adapter, t } = await setup();
    const ctx = { ...t.ctx, credentials: creds };
    fx.calls.length = 0; // drop the unauthenticated lookup made by setup()
    await adapter.findByName(plan(), ctx);
    await adapter.findByName(plan(), ctx);
    expect(fx.tokenCalls).toBe(1);
    const api = fx.calls.filter((c) => c.path.startsWith('/v26'));
    expect(api.every((c) => c.headers.authorization === 'Bearer tok-1' && c.headers['login-customer-id'] === '1112223333')).toBe(true);
    expect(api.every((c) => !('developer-token' in c.headers))).toBe(true);
  });
  it('maps a refused refresh token to auth without leaking the secret', async () => {
    const { adapter, t } = await setup();
    const e = await adapter.findByName(plan(), { ...t.ctx, credentials: { ...creds, refresh_token: 'revoked' } }).then(() => null, (x: unknown) => x as AdsError);
    expect(e).toMatchObject({ kind: 'auth', code: 'invalid_grant' });
    expect(e!.message).not.toContain('revoked');
    expect(e!.message).not.toContain(creds.client_secret);
  });
  it('retries once with a fresh token on 401 (the request never ran), then reports auth', async () => {
    const { fx, adapter, t } = await setup();
    fx.faults.push({ match: /googleAds:search$/, status: 401, body: { error: { code: 401, message: 'expired' } } });
    await adapter.findByName(plan(), { ...t.ctx, credentials: creds });
    expect(fx.tokenCalls).toBe(2);
    fx.faults.push({ match: /googleAds:search$/, status: 401 }, { match: /googleAds:search$/, status: 401 });
    await expect(adapter.findByName(plan(), { ...t.ctx, credentials: creds })).rejects.toMatchObject({ kind: 'auth' });
  });
  it('maps 403 to auth (access level or project not approved), 429 and quota errors to rate with the wait', async () => {
    const { fx, adapter, t } = await setup();
    fx.faults.push({ match: /googleAds:search$/, status: 403, body: { error: { code: 403, message: 'nope', details: [{ errors: [{ errorCode: { authorizationError: 'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION' }, message: 'apply for Explorer' }] }] } } });
    await expect(adapter.findByName(plan(), t.ctx)).rejects.toMatchObject({ kind: 'auth', code: 'AuthorizationError.CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION' });
    fx.faults.push({ match: /googleAds:search$/, status: 429, body: { error: { code: 429, message: 'quota', details: [{ retryDelay: '37s' }, { errors: [{ errorCode: { quotaError: 'RESOURCE_EXHAUSTED' }, message: 'daily ops' }] }] } } });
    await expect(adapter.findByName(plan(), t.ctx)).rejects.toMatchObject({ kind: 'rate', retryAfterS: 37, code: 'QuotaError.RESOURCE_EXHAUSTED' });
  });
  it('treats a read 5xx or network error as transient (safe to retry)', async () => {
    const { fx, adapter, t } = await setup();
    fx.faults.push({ match: /googleAds:search$/, status: 503 });
    await expect(adapter.findByName(plan(), t.ctx)).rejects.toMatchObject({ kind: 'transient' });
    fx.faults.push({ match: /googleAds:search$/, throwNetwork: true });
    await expect(adapter.findByName(plan(), t.ctx)).rejects.toMatchObject({ kind: 'transient' });
  });
  it('classify() keeps the kind and scrubs tokens', () => {
    const a = new GoogleAdsAdapter();
    expect(a.classify(new AdsError('rate', 'slow', { retryAfterS: 9 }))).toMatchObject({ kind: 'rate', retryAfterS: 9 });
    expect(a.classify(new Error('oops ya29.abcdefghijklmnopqrstuvwxyz0123')).message).not.toContain('ya29.abc');
  });
});

// ---------------------------------------------------------------- registry

describe('registry', () => {
  it('createAdapter() is found by the folder registry as google_ads', () => {
    expect(createAdapter().platform).toBe('google_ads');
    expect(discoverAdapters().get('google_ads')?.channels).toEqual(['demand_gen']);
  });
  it('the default sample geo hash equals the plan geo hash', () => {
    expect(geoHash(plan().geo)).toBe(geoHash(sampleGeo()));
  });
});
