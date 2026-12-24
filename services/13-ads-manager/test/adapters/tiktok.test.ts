// TikTok Ads adapter against an in-memory, guess-shaped fixture. No real call, no real credential.
// A pass proves the adapter agrees with tiktok-fixture.ts, NOT that TikTok behaves this way (see ads-tiktok-handover.md).
import { createHash } from 'node:crypto';
import { AdsError, AdsPartialCreateError, compareStored } from '@frys/ads-core';
import type { AdsAdapter, AdPlan, CreativeVariant } from '@frys/ads-core';
import {
  runAdsAdapterContract, samplePlan, sampleGeo, sampleVariant, MT_REGION, FLATHEAD_CITY, HOME_RADIUS, EXCLUDE_ZIP, activateContext, asReadContext, killContext, makeTestContext, uploadContext,
} from '@frys/ads-core/testkit';
import { TikTokAdsAdapter, requestId, tiktokTime } from '../../src/adapters/tiktok/adapter';
import { createAdapter } from '../../src/adapters/tiktok/index';
import { RATE_WINDOWS, TikTokClient } from '../../src/adapters/tiktok/http';
import { multipart } from '../../src/adapters/tiktok/creative';
import { ADVERTISER, HOST, TOKEN, TikTokFixture } from './tiktok-fixture';

const SECRETS = { app_id: 'app_1', secret: 'app_SECRET_0002', access_token: TOKEN };

/** The testkit contexts carry no credentials; give every context the fake ones, like the executor would. */
function withCreds<T extends AdsAdapter>(a: T, creds: Record<string, string> = SECRETS): T {
  return new Proxy(a, {
    get(t, p) {
      const v = (t as any)[p]; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => v.apply(t, args.map((x) => (x && typeof x === 'object' && 'fetch' in x && 'now' in x ? { ...(x as object), credentials: creds } : x)));
    },
  });
}

const IDAHO = { id: 'rule-region-id', mode: 'include' as const, kind: 'region' as const, label: 'Idaho', region: { country: 'US', code: 'ID' } };
const ZIP_IN = { id: 'rule-zip-in', mode: 'include' as const, kind: 'postal_list' as const, label: 'Zips', postal_list: { country: 'US', codes: ['59901', '59904'] } };
const base = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({
  platform: 'tiktok_ads', channels: ['tiktok'], objective_type: 'traffic', account: { platform_account_id: ADVERTISER, env: 'sandbox' },
  geo: sampleGeo([MT_REGION, ZIP_IN]), ...over,
});
const video = (over: Partial<CreativeVariant> = {}) => sampleVariant({
  slot: 'tiktok.in_feed.video_9x16', media: 'video', mime: 'video/mp4', storage_key: 'creatives/m1/1/tiktok.in_feed.video_9x16/v.mp4', size_bytes: 8, width: 1080, height: 1920, duration_ms: 12000, ...over,
});

// --------------------------------------------------------------------------------- the shared contract kit

let fx: TikTokFixture;
runAdsAdapterContract('tiktok_ads', {
  make: () => { fx = new TikTokFixture(); return { adapter: withCreds(new TikTokAdsAdapter()), fetch: fx.fetch }; },
  plan: base(),
  replacementGeo: sampleGeo([IDAHO]),
  addForeignActive: () => fx.addActiveCampaign(),
  upload: { variant: video(), credentials: SECRETS, fetchBytes: (u, i) => fx.fetchBytes(u, i) },
});

// --------------------------------------------------------------------------------- specifics

function setup(over: Partial<AdPlan> = {}) {
  const f = new TikTokFixture();
  const adapter = withCreds(new TikTokAdsAdapter());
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

describe('TikTok adapter: transport', () => {
  it('every call goes to the TikTok host over https with the Access-Token header, and the token is in no body or URL', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    await adapter.create(plan, resolved, t.ctx);
    expect(f.calls.length).toBeGreaterThan(4);
    expect(new Set(f.calls.map((c) => c.host))).toEqual(new Set([HOST]));
    expect(f.calls.every((c) => c.headers['Access-Token'] === TOKEN)).toBe(true);
    expect(JSON.stringify(f.calls.map((c) => [c.query, c.json]))).not.toContain(TOKEN);
  });

  it('a missing access_token is an auth error (the executor turns it into needs_auth), before any call', async () => {
    const f = new TikTokFixture();
    const adapter = new TikTokAdsAdapter();
    const p = base();
    const t = makeTestContext(p, f.fetch);
    await expect(adapter.resolve(p.geo, t.ctx)).rejects.toMatchObject({ kind: 'auth', code: 'missing_credentials' });
    expect(f.calls).toEqual([]);
  });

  it('a revoked token (code 40105 on HTTP 200) is auth, on the kill path too, and carries no token', async () => {
    const f = new TikTokFixture('another_token');
    const adapter = withCreds(new TikTokAdsAdapter());
    const p = base();
    const err = await adapter.pauseAll({ ...killContext(p, f.fetch) }).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ kind: 'auth', code: '40105' });
    expect(String((err as Error).message)).not.toContain(TOKEN);
    // the same on a read the executor makes for truth checks
    await expect(adapter.listActive(killContext(p, f.fetch))).rejects.toMatchObject({ kind: 'auth' });
  });

  it('maps errors: 401/403 auth, 429 and code 40100 rate (and block the next call), 5xx write unknown, 5xx read transient, other codes permanent', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addFault({ match: (c) => c.path === 'campaign/get/', status: 401, body: { code: 40105, message: 'no' } });
    await expect(adapter.findByName(plan, asReadContext(t.ctx))).rejects.toMatchObject({ kind: 'auth', httpStatus: 401 });
    f.addFault({ match: (c) => c.path === 'campaign/get/', status: 429, headers: { 'Retry-After': '17' } });
    await expect(adapter.findByName(plan, asReadContext(t.ctx))).rejects.toMatchObject({ kind: 'rate', retryAfterS: 17 });
    // the platform said wait: the next limited call fails locally without a request
    const before = f.calls.length;
    await expect(adapter.findByName(plan, asReadContext(t.ctx))).rejects.toMatchObject({ kind: 'rate', code: 'rate_blocked' });
    expect(f.calls.length).toBe(before);
    // ...but the kill path ignores that block
    await expect(adapter.listActive(killContext(plan, f.fetch))).resolves.toEqual([]);

    const s2 = await prepared();
    s2.f.addFault({ match: (c) => c.path === 'campaign/get/', status: 200, body: { code: 40100, message: 'Too many requests' } });
    await expect(s2.adapter.findByName(s2.plan, asReadContext(s2.t.ctx))).rejects.toMatchObject({ kind: 'rate', retryAfterS: 60 });

    const s3 = await prepared();
    s3.f.addFault({ match: (c) => c.path === 'campaign/get/', status: 502 });
    await expect(s3.adapter.findByName(s3.plan, asReadContext(s3.t.ctx))).rejects.toMatchObject({ kind: 'transient' });
    s3.f.addFault({ match: (c) => c.path === 'smart_plus/campaign/create/', status: 502 });
    await expect(s3.adapter.create(s3.plan, s3.resolved, s3.t.ctx)).rejects.toMatchObject({ kind: 'unknown' });
    s3.f.addFault({ match: (c) => c.path === 'smart_plus/campaign/create/', networkError: true });
    await expect(s3.adapter.create(s3.plan, s3.resolved, s3.t.ctx)).rejects.toMatchObject({ kind: 'unknown', code: 'network' });

    const s4 = await prepared();
    s4.f.addFault({ match: (c) => c.path === 'smart_plus/campaign/create/', status: 200, body: { code: 40002, message: 'Invalid parameter access_token=abcd1234efgh' } });
    const e = await s4.adapter.create(s4.plan, s4.resolved, s4.t.ctx).then(() => null, (x: unknown) => x as AdsError);
    expect(e).toMatchObject({ kind: 'permanent', code: '40002' });
    expect(e!.message).not.toContain('abcd1234efgh');
  });

  it('local rate limit: reads over the ceiling fail with a wait; the kill path has no local limit', async () => {
    const { adapter, plan, t, f } = await prepared();
    const limit = RATE_WINDOWS.reads.limit;
    let err: unknown;
    for (let i = 0; i < limit + 5 && !err; i++) err = await adapter.findByName(plan, asReadContext(t.ctx)).then(() => null, (e: unknown) => e);
    expect(err).toMatchObject({ kind: 'rate', code: 'rate_local' });
    for (let i = 0; i < limit + 5; i++) await adapter.listActive(killContext(plan, f.fetch));
  });

  it('refuses a non-https base URL', () => {
    expect(() => new TikTokClient({ baseUrl: 'http://business-api.tiktok.com/open_api/v1.3' })).toThrow('https');
  });

  it('createAdapter() builds the registry entry', () => {
    expect(createAdapter().platform).toBe('tiktok_ads');
  });
});

describe('TikTok adapter: geo', () => {
  it('declares only country, region and postal include as supported; DMA, city, radius, every exclude and languages are unsupported with a reason', () => {
    const a = new TikTokAdsAdapter();
    const g = a.capabilities.geo;
    expect([g.country.include, g.region.include, g.postal_list.include]).toEqual(['exact', 'exact', 'approximated']);
    for (const k of ['dma', 'city', 'radius'] as const) expect(g[k]).toMatchObject({ include: 'unsupported', exclude: 'unsupported' });
    for (const k of ['country', 'region', 'postal_list'] as const) expect(g[k]).toMatchObject({ exclude: 'unsupported' });
    expect(a.capabilities.languages.fidelity).toBe('unsupported');
    expect(a.capabilities.audience_presence.people_in_or_interested.fidelity).toBe('unsupported');
  });

  it('resolve: country and region exact (right country picked), ZIP approximated, an ambiguous ZIP unresolved, unsupported kinds not looked up', async () => {
    const { f, adapter, t } = setup();
    const geo = sampleGeo([
      { id: 'c', mode: 'include', kind: 'country', label: 'US', country: { iso2: 'US' } },
      IDAHO,
      ZIP_IN,
      { id: 'amb', mode: 'include', kind: 'postal_list', label: 'amb', postal_list: { country: 'US', codes: ['59902'] } },
      { id: 'miss', mode: 'include', kind: 'postal_list', label: 'miss', postal_list: { country: 'US', codes: ['59901', '00000'] } },
      FLATHEAD_CITY, HOME_RADIUS, { ...MT_REGION, id: 'ex', mode: 'exclude' }, { id: 'dma', mode: 'include', kind: 'dma', label: 'Missoula', dma: { code: '762' } },
    ]);
    const r = await adapter.resolve(geo, t.ctx);
    const by = Object.fromEntries(r.rules.map((x) => [x.rule_id, x]));
    expect(by.c).toMatchObject({ fidelity: 'exact', places: [{ platform_id: '6252001' }] });
    expect(by['rule-region-id']).toMatchObject({ fidelity: 'exact', places: [{ platform_id: '5596512' }] }); // US Idaho, not the Australian one
    expect(by['rule-zip-in']).toMatchObject({ fidelity: 'approximated', places: [{ platform_id: 'zip_59901' }, { platform_id: 'zip_59904' }] });
    expect(by.amb.fidelity).toBe('unresolved');
    expect(by.miss).toMatchObject({ fidelity: 'unresolved', places: [] }); // all or nothing
    for (const id of ['rule-city-kalispell', 'rule-radius-home', 'ex', 'dma']) expect(by[id]).toMatchObject({ fidelity: 'unsupported', places: [] });
    expect(f.calls.filter((c) => c.path === 'tool/region/').length).toBe(1);
  });

  it('create refuses city, DMA, radius, exclude and languages, and makes nothing', async () => {
    const cases: Array<[string, AdPlan['geo']]> = [
      ['city', sampleGeo([MT_REGION, FLATHEAD_CITY])],
      ['radius', sampleGeo([MT_REGION, HOME_RADIUS])],
      ['exclude', sampleGeo([MT_REGION, EXCLUDE_ZIP])],
      ['dma', sampleGeo([MT_REGION, { id: 'dma', mode: 'include', kind: 'dma', label: 'Missoula', dma: { code: '762' } }])],
      ['languages', sampleGeo([MT_REGION], { languages: ['en'] })],
    ];
    for (const [name, geo] of cases) {
      const { f, adapter, t } = setup({ geo });
      const resolved = await adapter.resolve(geo, t.ctx);
      const plan = { ...base({ geo }), approved_resolution_hash: resolved.resolution_hash };
      await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
      expect(f.writes()).toEqual([]);
      expect(adapter.supports(plan).unsupported).toBe(true);
      expect(name).toBeTruthy();
    }
  });

  it('every plan needs the approval hash (audience presence is approximated)', async () => {
    const { adapter, plan, resolved, t } = await prepared();
    const { approved_resolution_hash, ...unapproved } = plan;
    expect(approved_resolution_hash).toBeTruthy();
    await expect(adapter.create(unapproved as AdPlan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
    expect(adapter.supports(plan).needs_ack).toBe(true);
  });
});

describe('TikTok adapter: create', () => {
  it('makes a Smart+ campaign and ad group, both DISABLE, with request_ids, location_ids, a USD budget and UTC times', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    expect(f.writes().map((w) => w.path)).toEqual(['smart_plus/campaign/create/', 'smart_plus/adgroup/create/']);
    const [c, g] = f.writes().map((w) => w.json);
    expect(c).toMatchObject({ advertiser_id: ADVERTISER, objective_type: 'TRAFFIC', budget_mode: 'BUDGET_MODE_INFINITE', operation_status: 'DISABLE' });
    expect(g).toMatchObject({
      operation_status: 'DISABLE', budget_mode: 'BUDGET_MODE_DAY', budget: 5, schedule_type: 'SCHEDULE_START_END',
      schedule_start_time: '2027-03-01 00:00:00', schedule_end_time: '2027-03-03 00:00:00', placements: ['PLACEMENT_TIKTOK'],
      targeting_spec: { location_ids: ['5667009', 'zip_59901', 'zip_59904'] },
    });
    expect(c.request_id).toMatch(/^\d{1,19}$/);
    expect(g.request_id).toMatch(/^\d{1,19}$/);
    expect(c.request_id).not.toBe(g.request_id);
    expect(ad.refs.map((r) => r.ref_type)).toEqual(['campaign', 'group']);
    expect(t.refs.length).toBe(2);
    // nothing but DISABLE was ever sent, and no ad was made
    expect(f.calls.some((x) => /\/ad\/create|ad\/create/.test(x.path))).toBe(false);
    expect(JSON.stringify(f.writes().map((w) => w.json))).not.toContain('ENABLE');
  });

  it('a lifetime budget uses BUDGET_MODE_TOTAL', async () => {
    const { f, adapter, plan, resolved, t } = await prepared({ budget: { kind: 'lifetime', amount_cents: 1250 }, max_total_cents: 2000 });
    await adapter.create(plan, resolved, t.ctx);
    expect(f.writes()[1].json).toMatchObject({ budget_mode: 'BUDGET_MODE_TOTAL', budget: 12.5 });
  });

  it('the same plan, version and geo send the same request_ids every time', async () => {
    const a = await prepared();
    const b = await prepared();
    await a.adapter.create(a.plan, a.resolved, a.t.ctx);
    await b.adapter.create(b.plan, b.resolved, b.t.ctx);
    expect(a.f.writes().map((w) => w.json.request_id)).toEqual(b.f.writes().map((w) => w.json.request_id));
    expect(requestId('0123456789abcdef0123')).toBe(requestId('0123456789abcdef0123'));
    expect(requestId('fffffffffffffffffff')).toMatch(/^\d{1,19}$/);
  });

  it('a failure after the campaign exists throws a partial error with its ref; the replay makes only the ad group', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    f.addFault({ match: (c) => c.path === 'smart_plus/adgroup/create/', status: 200, body: { code: 40002, message: 'bad budget' } });
    const err = await adapter.create(plan, resolved, t.ctx).then(() => null, (e: unknown) => e as AdsPartialCreateError);
    expect(err).toBeInstanceOf(AdsPartialCreateError);
    expect(err!.refs.map((r) => r.ref_type)).toEqual(['campaign']);
    expect(f.campaigns.size).toBe(1);
    const again = await adapter.create(plan, resolved, t.ctx);
    expect(f.campaigns.size).toBe(1);
    expect(f.adgroups.size).toBe(1);
    expect(again[0].newly_created).toBe(true); // the ad group was new
    expect(f.writes().filter((w) => w.path === 'smart_plus/campaign/create/').length).toBe(1);
  });

  it('a replay that finds a wrong location list fixes it with one update and stays paused', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    f.adgroups.get(ad.refs[1].platform_id)!.targeting_spec = { location_ids: ['5667009', 'wider_place'] };
    const [again] = await adapter.create(plan, resolved, t.ctx);
    expect(again.newly_created).toBe(true);
    expect(f.writes().filter((w) => w.path === 'smart_plus/adgroup/update/').length).toBe(1);
    expect(f.adgroups.get(ad.refs[1].platform_id)!.operation_status).toBe('DISABLE');
    const stored = await adapter.readBack(again, asReadContext(t.ctx));
    expect(compareStored(again, resolved, stored, plan)).toMatchObject({ match: true });
  });

  it('refuses a plan over its cap (worst case counts a quarter of daily overspend), special categories, dayparts and an unmapped objective', async () => {
    for (const over of [
      { max_total_cents: 1100 }, // 500 x 2 days x 1.25 = 1250
      { special_ad_categories: ['housing' as const] },
      { schedule: { start_at: '2027-03-01T00:00:00Z', end_at: '2027-03-03T00:00:00Z', dayparts: [{ days: [1], from: '08:00', to: '10:00' }] } },
      { objective_type: 'purchases' },
    ]) {
      const { f, adapter, t, plan: p0 } = setup(over);
      const resolved = await adapter.resolve(p0.geo, t.ctx);
      const plan = { ...p0, approved_resolution_hash: resolved.resolution_hash };
      await expect(adapter.create(plan, resolved, t.ctx)).rejects.toMatchObject({ kind: 'refused' });
      expect(f.writes()).toEqual([]);
    }
  });

  it('read-back flags a wider audience and an ad group that is not paused', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    const g = f.adgroups.get(ad.refs[1].platform_id)!;
    g.targeting_spec = { location_ids: [...g.targeting_spec.location_ids, 'extra'] };
    g.operation_status = 'ENABLE';
    const diff = compareStored(ad, resolved, await adapter.readBack(ad, asReadContext(t.ctx)), plan);
    expect(diff).toMatchObject({ match: false, unexpected: ['include:extra'], not_paused: [`group:${g.adgroup_id}`] });
  });

  it('an ad group the platform no longer returns reads back as unknown, never paused', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    f.adgroups.clear();
    const stored = await adapter.readBack(ad, asReadContext(t.ctx));
    expect(stored.statuses.find((s) => s.ref_type === 'group')!.status).toBe('unknown');
  });
});

describe('TikTok adapter: kill path', () => {
  it('pause() and pauseAll() work with the guard blocked, pause campaigns it did not make, and report ids it cannot find', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    await adapter.activate(ad, activateContext(t.ctx));
    const foreign = f.addActiveCampaign();
    t.guard.block();
    const res = await adapter.pause([ad.root, { ...ad.root, platform_id: '404', ref_type: 'campaign' }, { ...ad.root, account_id: 'other', platform_id: '7' }], killContext(plan, f.fetch));
    expect(res.paused.map((p) => p.platform_id)).toEqual([ad.root.platform_id]);
    expect(res.failed.map((x) => [x.platform_id, x.error.kind]).sort()).toEqual([['404', 'permanent'], ['7', 'refused']]);
    const all = await adapter.pauseAll(killContext(plan, f.fetch));
    expect(all.foreign_paused.map((x) => x.platform_id)).toEqual([foreign]);
    expect(f.campaigns.get(foreign)!.operation_status).toBe('DISABLE');
  });

  it('pauses ad groups too, and a failed status call is reported per id, not thrown', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    await adapter.activate(ad, activateContext(t.ctx));
    f.addFault({ match: (c) => c.path === 'smart_plus/adgroup/status/update/', status: 500 });
    const res = await adapter.pause(ad.refs, killContext(plan, f.fetch));
    expect(res.paused.map((p) => p.ref_type)).toEqual(['campaign']);
    expect(res.failed.map((x) => x.platform_id)).toEqual([ad.refs[1].platform_id]);
    const again = await adapter.pause(ad.refs, killContext(plan, f.fetch));
    expect(again.paused.map((p) => p.ref_type)).toEqual(['group']);
    expect(again.already_paused).toBe(1);
  });

  it('activate switches the ad group, then the campaign, and only with an audit id', async () => {
    const { f, adapter, plan, resolved, t } = await prepared();
    const [ad] = await adapter.create(plan, resolved, t.ctx);
    await expect(adapter.activate(ad, activateContext(t.ctx, ''))).rejects.toMatchObject({ kind: 'refused' });
    const before = f.writes().length;
    await adapter.activate(ad, activateContext(t.ctx));
    expect(f.writes().slice(before).map((w) => w.path)).toEqual(['smart_plus/adgroup/status/update/', 'campaign/status/update/']);
  });
});

describe('TikTok adapter: creative upload', () => {
  function up(bytes = 10) {
    const f = new TikTokFixture();
    const adapter = withCreds(new TikTokAdsAdapter());
    const p = base();
    const t = makeTestContext(p, f.fetch);
    const u = uploadContext(t.ctx, { credentials: SECRETS, readObject: async () => new Uint8Array(bytes).fill(7), fetchBytes: (url, i) => f.fetchBytes(url, i) });
    return { f, adapter, t, u, plan: p };
  }

  it('asks for the 9:16 in-feed video slot only', () => {
    expect(new TikTokAdsAdapter().requiredSlots(base())).toEqual(['tiktok.in_feed.video_9x16']);
  });

  it('uploads one multipart video with an md5 signature and makes no campaign, ad group or ad', async () => {
    const { f, adapter, u, plan } = up();
    const r = await adapter.uploadCreative(plan, video(), u);
    expect(f.writes().map((w) => w.path)).toEqual(['file/video/ad/upload/']);
    const w = f.writes()[0];
    expect(w.json).toMatchObject({ advertiser_id: ADVERTISER, upload_type: 'UPLOAD_BY_FILE', video_signature: createHash('md5').update(new Uint8Array(10).fill(7)).digest('hex'), file_name: r.name, has_file: true });
    expect(w.headers['Access-Token']).toBe(TOKEN);
    expect(r.platform_refs.tiktok_video_id).toBe(r.primary.platform_id);
    expect(r.name.length).toBeLessThanOrEqual(100);
    expect(f.campaigns.size + f.adgroups.size).toBe(0);
  });

  it('refuses another slot, an image, a bad mime and a file over the single-request size, before any call', async () => {
    const { f, adapter, u, plan } = up();
    for (const v of [video({ slot: 'tiktok.in_feed.text' }), video({ media: 'image', mime: 'image/jpeg' }), video({ mime: 'video/webm' }), video({ size_bytes: 101 * 1024 * 1024 })]) {
      await expect(adapter.uploadCreative(plan, v, u)).rejects.toMatchObject({ kind: 'refused' });
    }
    expect(f.calls).toEqual([]);
  });

  it('a failed upload makes no ref; a duplicate name in the library is refused', async () => {
    const { f, adapter, t, u, plan } = up();
    f.addFault({ match: (c) => c.path === 'file/video/ad/upload/', status: 502 });
    await expect(adapter.uploadCreative(plan, video(), u)).rejects.toMatchObject({ kind: 'unknown' });
    expect(t.refs).toEqual([]);
    const r = await adapter.uploadCreative(plan, video(), u);
    f.videos.set('dup', { video_id: 'dup', file_name: r.name });
    await expect(adapter.uploadCreative(plan, video(), u)).rejects.toMatchObject({ kind: 'refused', code: 'duplicate_objects' });
  });

  it('builds a multipart body with the fields first and the file part last', () => {
    const m = multipart({ a: '1' }, { name: 'video_file', filename: 'x"y.mp4', bytes: new Uint8Array([1, 2]), mime: 'video/mp4' }, 'B');
    const s = Buffer.from(m.body).toString('latin1');
    expect(m.contentType).toBe('multipart/form-data; boundary=B');
    expect(s.startsWith('--B\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--B\r\n')).toBe(true);
    expect(s).toContain('filename="x_y.mp4"');
    expect(s.endsWith('\r\n--B--\r\n')).toBe(true);
  });
});

describe('TikTok helpers', () => {
  it('tiktokTime is UTC "YYYY-MM-DD HH:MM:SS"', () => {
    expect(tiktokTime('2027-03-01T05:06:07.890Z')).toBe('2027-03-01 05:06:07');
    expect(tiktokTime('2027-03-01T00:00:00+02:00')).toBe('2027-02-28 22:00:00');
  });
});
