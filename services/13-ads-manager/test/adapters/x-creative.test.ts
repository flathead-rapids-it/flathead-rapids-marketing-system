// X creative upload (U1): contract-kit upload cases plus X specifics. Fixture only, no network, fake credentials.
import type { AdsAdapter, AdPlan, CreativeVariant } from '@frys/ads-core';
import { makeTestContext, runAdsAdapterContract, sampleVariant, samplePlan, sampleGeo, FLATHEAD_CITY, uploadContext } from '@frys/ads-core/testkit';
import { XAdsAdapter } from '../../src/adapters/x/adapter';
import { ACCOUNT } from './x-fixture';
import { XMediaFixture } from './x-media-fixture';

const SECRETS = { client_id: 'cid_test_0001', client_secret: 'csec_test_SECRET_0002', access_token: 'at_test_0003', refresh_token: 'rt_test_SECRET_0004', expires_at: '4102444800000', funding_instrument_id: 'fi_test_1', promotable_user_id: '756201191646691328' };
const MEDIA = 'https://api.x.com';

function withCreds<T extends AdsAdapter>(a: T, creds: Record<string, string> = SECRETS): T {
  return new Proxy(a, {
    get(t, p) {
      const v = (t as any)[p]; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => v.apply(t, args.map((x) => (x && typeof x === 'object' && 'fetch' in x && 'now' in x ? { ...(x as object), credentials: creds } : x)));
    },
  });
}

const plan = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({
  platform: 'x_ads', channels: ['x_promoted_posts'], objective_type: 'traffic', account: { platform_account_id: ACCOUNT, env: 'sandbox' },
  geo: sampleGeo([FLATHEAD_CITY]), ...over,
});
const video = (over: Partial<CreativeVariant> = {}) => sampleVariant({
  slot: 'x.card.video_16x9', media: 'video', mime: 'video/mp4', storage_key: 'creatives/m1/1/x.card.video_16x9/v.mp4', size_bytes: 8, width: 1280, height: 720, duration_ms: 12000,
  copy: { primary_text: 'Spring camp is open', headline: 'Sign up', description: 'Kalispell, MT' }, ...over,
});

let fx: XMediaFixture;
runAdsAdapterContract('x_ads upload (fixture)', {
  make: () => { fx = new XMediaFixture(); return { adapter: withCreds(new XAdsAdapter({ mediaBaseUrl: MEDIA })), fetch: fx.fetch }; },
  plan: plan(),
  upload: { variant: video(), credentials: SECRETS },
});

function setup(p: AdPlan = plan(), opts: ConstructorParameters<typeof XAdsAdapter>[0] = { mediaBaseUrl: MEDIA }, bytes = 10) {
  fx = new XMediaFixture();
  const adapter = withCreds(new XAdsAdapter(opts));
  const t = makeTestContext(p, fx.fetch);
  const u = uploadContext(t.ctx, { credentials: SECRETS, readObject: async () => new Uint8Array(bytes).fill(7) });
  return { adapter, t, u, plan: p };
}

describe('x requiredSlots', () => {
  it('asks for the 16:9 card video only: its core rule is vendor-stated', () => {
    expect(new XAdsAdapter().requiredSlots(plan())).toEqual(['x.card.video_16x9']);
  });
});

describe('x uploadCreative', () => {
  it('uploads, adds to the library, and makes one nullcast Tweet; nothing is promoted', async () => {
    const { adapter, u, plan: p } = setup();
    const up = await adapter.uploadCreative(p, video(), u);
    expect(fx.writes().map((w) => `${w.host}/${w.path}`)).toEqual([
      'api.x.com/2/media/upload/initialize', 'api.x.com/2/media/upload/8001/append', 'api.x.com/2/media/upload/8001/finalize',
      `ads-api-sandbox.x.com/accounts/${ACCOUNT}/media_library`, `ads-api-sandbox.x.com/accounts/${ACCOUNT}/tweet`,
    ]);
    const init = fx.calls.find((c) => c.path.endsWith('initialize'))!;
    expect(init.body).toEqual({ media_category: 'amplify_video', media_type: 'video/mp4', total_bytes: 10, additional_owners: [SECRETS.promotable_user_id] });
    const tw = fx.tweets[0];
    expect(tw.nullcast).toBe(true);
    expect(tw.query).toMatchObject({ as_user_id: SECRETS.promotable_user_id, video_title: 'Sign up', video_description: 'Kalispell, MT', video_cta: 'VISIT_SITE', video_cta_value: 'https://example.org/camp' });
    expect(tw.name.length).toBeLessThanOrEqual(80);
    expect(fx.calls.some((c) => /promoted_tweets|line_items/.test(c.path) && c.method !== 'GET')).toBe(false);
    expect(up.refs.map((r) => r.platform_id)).toEqual(['13_8001', up.primary.platform_id]);
  });

  it('splits a big file into 3 MiB segments, in order', async () => {
    const { adapter, u, plan: p } = setup(plan(), { mediaBaseUrl: MEDIA }, 7 * 1024 * 1024);
    await adapter.uploadCreative(p, video({ size_bytes: 7 * 1024 * 1024 }), u);
    const up = [...fx.uploads.values()][0];
    expect(up.segments).toEqual([3 * 1024 * 1024, 3 * 1024 * 1024, 1024 * 1024]);
  });

  it('replay finds the Tweet by name and uploads nothing', async () => {
    const { adapter, u, plan: p } = setup();
    const first = await adapter.uploadCreative(p, video(), u);
    const n = fx.writes().length;
    const again = await adapter.uploadCreative(p, video(), u);
    expect(again.newly_created).toBe(false);
    expect(again.primary.platform_id).toBe(first.primary.platform_id);
    expect(fx.writes().length).toBe(n);
  });

  it('still processing: transient with the wait X gave; the replay reuses the library media and does not upload again', async () => {
    const { adapter, u, plan: p } = setup();
    fx.processing = 'in_progress';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'transient', code: 'media_processing', retryAfterS: 7 });
    expect(fx.tweets).toEqual([]);
    fx.processing = 'none';
    fx.library[0].media_status = 'TRANSCODE_COMPLETED';
    const uploadsBefore = fx.uploads.size;
    const up = await adapter.uploadCreative(p, video(), u);
    expect(up.newly_created).toBe(true);
    expect(fx.uploads.size).toBe(uploadsBefore);
    expect(fx.tweets.length).toBe(1);
  });

  it('a media failure is permanent', async () => {
    const { adapter, u, plan: p } = setup();
    fx.processing = 'failed';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'permanent', code: 'media_failed' });
  });

  it('read back shows a nullcast Tweet, not attached', async () => {
    const { adapter, t, u, plan: p } = setup();
    const up = await adapter.uploadCreative(p, video(), u);
    expect(await adapter.readBackCreative(up, t.ctx)).toMatchObject({ media: 'video', platform_id: up.primary.platform_id, copy: { primary_text: 'Spring camp is open' } });
    expect((await adapter.readBackCreative(up, t.ctx)).status).toBeUndefined(); // M1: no constant status that can never fail
  });
});

describe('x refusals before any call', () => {
  it.each([
    ['valid_unverified', { status: 'valid_unverified' }, 'variant_unverified'],
    ['an image', { media: 'image', slot: 'x.card.image_191x100' }, 'slot_not_required'],
    ['a slot the plan does not need', { slot: 'x.card.video_1x1' }, 'slot_not_required'],
    ['bad mime', { mime: 'video/webm' }, 'bad_mime'],
  ])('%s', async (_n, over, code) => {
    const { adapter, u, plan: p } = setup();
    await expect(adapter.uploadCreative(p, video(over as Partial<CreativeVariant>), u)).rejects.toMatchObject({ kind: 'refused', code });
    expect(fx.calls).toEqual([]);
  });

  it('no promotable_user_id in the secret', async () => {
    const { t, plan: p } = setup();
    const adapter = withCreds(new XAdsAdapter({ mediaBaseUrl: MEDIA }), { ...SECRETS, promotable_user_id: '' });
    const u = uploadContext(t.ctx, { credentials: { ...SECRETS, promotable_user_id: '' } });
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'refused', code: 'no_promotable_user_id' });
    expect(fx.calls).toEqual([]);
  });

  it('a sandbox account with no media host set is refused, because the default host is the live one', async () => {
    const { adapter, u, plan: p } = setup(plan(), {});
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'refused', code: 'media_lane_unknown' });
    expect(fx.calls).toEqual([]);
  });

  it('refuses a media host that is not https', () => {
    expect(() => new XAdsAdapter({ mediaBaseUrl: 'http://api.x.com' })).toThrow(/https/);
  });
});
