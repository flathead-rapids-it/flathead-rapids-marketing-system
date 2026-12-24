// Google creative upload (U1): contract-kit upload cases, assets, and the YouTube unlisted upload. Fixture only.
import { AdsError } from '@frys/ads-core';
import type { AdPlan, CreativeVariant } from '@frys/ads-core';
import { makeTestContext, runAdsAdapterContract, sampleVariant, samplePlan, uploadContext } from '@frys/ads-core/testkit';
import { GoogleAdsAdapter } from '../../src/adapters/google/adapter';
import { YouTubeQuota, YouTubeUploader } from '../../src/adapters/google/youtube/index';
import { MemoryOpsLedger } from '../../src/adapters/google/ops';
import { YouTubeFixture } from './google-youtube-fixture';

const ACCOUNT = { platform_account_id: '1234567890', env: 'sandbox' as const };
const CREDS = { youtube_client_id: 'yid', youtube_client_secret: 'ysecret-1234', youtube_refresh_token: 'good-refresh' };
const plan = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({ platform: 'google_ads', channels: ['demand_gen'], account: ACCOUNT, ...over });
const image = (over: Partial<CreativeVariant> = {}) => sampleVariant({ slot: 'google.dg.image_191x100', width: 1200, height: 628, size_bytes: 8, ...over });
const logo = (over: Partial<CreativeVariant> = {}) => sampleVariant({ slot: 'google.dg.logo_1x1', width: 1200, height: 1200, mime: 'image/png', ...over });
const video = (over: Partial<CreativeVariant> = {}) => sampleVariant({ slot: 'google.dg.video_16x9', media: 'video', mime: 'video/mp4', storage_key: 'creatives/m1/1/google.dg.video_16x9/v.mp4', size_bytes: 12, width: 1920, height: 1080, duration_ms: 20000, ...over });

let fx: YouTubeFixture;
runAdsAdapterContract('google_ads upload (fixture)', {
  make: () => { fx = new YouTubeFixture(); return { adapter: new GoogleAdsAdapter(), fetch: fx.fetch }; },
  plan: plan(),
  upload: { variant: image(), credentials: CREDS, fetchBytes: (u, i) => fx.fetchBytes(u, i) },
});

function setup(over: Partial<AdPlan> = {}, opts: ConstructorParameters<typeof GoogleAdsAdapter>[0] = {}, bytes = 12) {
  fx = new YouTubeFixture();
  const adapter = new GoogleAdsAdapter(opts);
  const p = plan(over);
  const t = makeTestContext(p, fx.fetch);
  const u = uploadContext(t.ctx, { credentials: CREDS, fetchBytes: (a, b) => fx.fetchBytes(a, b), readObject: async () => new Uint8Array(bytes).fill(9) });
  return { adapter, t, u, plan: p };
}
const assetOps = () => fx.google.mutateCalls().flatMap((c) => c.body.mutateOperations as any[]); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('google requiredSlots', () => {
  it('two images and the logo; the video only for a video_views plan', () => {
    const a = new GoogleAdsAdapter();
    expect(a.requiredSlots(plan())).toEqual(['google.dg.image_191x100', 'google.dg.image_1x1', 'google.dg.logo_1x1']);
    expect(a.requiredSlots(plan({ objective_type: 'video_views' }))).toContain('google.dg.video_16x9');
  });
});

describe('google uploadCreative: image and logo', () => {
  it('makes one image asset from the bytes, and nothing else', async () => {
    const { adapter, u, plan: p } = setup();
    const up = await adapter.uploadCreative(p, image(), u);
    const ops = assetOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].assetOperation.create.imageAsset.data).toBe(Buffer.from(new Uint8Array(12).fill(9)).toString('base64'));
    expect(ops[0].assetOperation.create.name).toBe(up.name);
    expect(fx.google.mutateCalls()[0].body.partialFailure).toBe(false);
    expect(fx.google.campaigns.size + fx.google.adGroups.size).toBe(0);
    expect(fx.starts).toEqual([]);
  });

  it('the logo is an image asset too', async () => {
    const { adapter, u, plan: p } = setup();
    await adapter.uploadCreative(p, logo(), u);
    expect(assetOps()[0].assetOperation.create.imageAsset).toBeDefined();
  });

  it('replay finds the asset by name and sends no mutate', async () => {
    const { adapter, u, plan: p } = setup();
    const first = await adapter.uploadCreative(p, image(), u);
    const n = fx.google.mutateCalls().length;
    const again = await adapter.uploadCreative(p, image(), u);
    expect(again.newly_created).toBe(false);
    expect(again.primary.platform_id).toBe(first.primary.platform_id);
    expect(fx.google.mutateCalls().length).toBe(n);
  });

  it('a new spec_hash is a new asset', async () => {
    const { adapter, u, plan: p } = setup();
    const a = await adapter.uploadCreative(p, image(), u);
    const b = await adapter.uploadCreative(p, image({ spec_hash: 'ffffffffffffffff' }), u);
    expect(b.newly_created).toBe(true);
    expect(b.primary.platform_id).not.toBe(a.primary.platform_id);
  });

  it('a name with a quote is escaped in the lookup', async () => {
    const { adapter, u, plan: p } = setup({ name: "Kid's camp" });
    await adapter.uploadCreative(p, image(), u);
    const again = await adapter.uploadCreative(p, image(), u);
    expect(again.newly_created).toBe(false);
  });

  it('read back shows an image asset not linked to any ad', async () => {
    const { adapter, t, u, plan: p } = setup();
    const up = await adapter.uploadCreative(p, image(), u);
    expect(await adapter.readBackCreative(up, t.ctx)).toMatchObject({ media: 'image', platform_id: up.primary.platform_id });
  });
});

describe('google uploadCreative: video through YouTube', () => {
  const vp = () => ({ objective_type: 'video_views' });

  it('uploads PRIVATE, makes the YouTube video asset, then switches the video to unlisted', async () => {
    const { adapter, u, plan: p } = setup(vp());
    const up = await adapter.uploadCreative(p, video(), u);
    expect(fx.starts[0].body.status).toEqual({ privacyStatus: 'private', selfDeclaredMadeForKids: false });
    expect(fx.manageCalls).toEqual([{ method: 'PUT', id: fx.videos[0].id, privacyStatus: 'unlisted' }]);
    expect(fx.videos[0].privacyStatus).toBe('unlisted');
    expect(fx.starts[0].headers['x-upload-content-length']).toBe('12');
    expect(fx.starts[0].headers['x-upload-content-type']).toBe('video/mp4');
    expect(fx.puts[0].bytes).toBe(12);
    expect(fx.videos).toHaveLength(1);
    expect(up.platform_refs.youtube_video_id).toBe(fx.videos[0].id);
    expect(assetOps()[0].assetOperation.create.youtubeVideoAsset).toEqual({ youtubeVideoId: fx.videos[0].id });
    expect(up.refs.map((r) => r.name)).toEqual([expect.stringContaining('private'), up.name]);
  });

  it('records the YouTube video with onRef before the asset exists', async () => {
    const { adapter, t, u, plan: p } = setup(vp());
    fx.google.faults.push({ match: /googleAds:mutate$/, status: 400, body: { error: { message: 'nope' } } });
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toBeInstanceOf(AdsError);
    expect(t.refs.map((r) => r.name)).toEqual([expect.stringContaining('private'), expect.stringContaining('(deleted)')]);
  });

  it('M5: a failed asset create deletes the private video and never makes it unlisted', async () => {
    const { adapter, u, plan: p } = setup(vp());
    fx.google.faults.push({ match: /googleAds:mutate$/, status: 400, body: { error: { message: 'nope' } } });
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toBeInstanceOf(AdsError);
    expect(fx.videos).toEqual([]);
    expect(fx.manageCalls.map((c) => c.method)).toEqual(['DELETE']);
  });

  it('M5: when the delete is refused the video stays private and the original error is thrown', async () => {
    const { adapter, u, plan: p } = setup(vp());
    fx.google.faults.push({ match: /googleAds:mutate$/, status: 400, body: { error: { message: 'nope' } } });
    fx.manage = 'forbidden';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'permanent' });
    expect(fx.videos).toHaveLength(1);
    expect(fx.videos[0].privacyStatus).toBe('private');
  });

  it('M5: an asset create whose answer is lost keeps the video (it may be in use) and stays private', async () => {
    const { adapter, u, plan: p } = setup(vp());
    fx.google.faults.push({ match: /googleAds:mutate$/, throwNetwork: true });
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toBeInstanceOf(AdsError);
    expect(fx.manageCalls).toEqual([]);
    expect(fx.videos[0].privacyStatus).toBe('private');
  });

  it('M5: if the switch to unlisted fails the video stays private and the upload fails loudly', async () => {
    const { adapter, u, plan: p } = setup(vp());
    fx.manage = 'forbidden';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toBeInstanceOf(AdsError);
    expect(fx.videos[0].privacyStatus).toBe('private');
  });

  it('reuses the youtube_video_id the variant already carries: no second upload, no quota used', async () => {
    const { adapter, u, plan: p } = setup(vp());
    fx.videos.push({ id: 'abcdefghijk', title: 't', privacyStatus: 'private', bytes: 12 });
    const up = await adapter.uploadCreative(p, video({ platform_refs: { youtube_video_id: 'abcdefghijk' } }), u);
    expect(fx.starts).toEqual([]);
    expect(up.platform_refs.youtube_video_id).toBe('abcdefghijk');
  });

  it('counts videos.insert and refuses with a wait when the day is used up; nothing is sent', async () => {
    const quota = new YouTubeQuota(new MemoryOpsLedger(), 1);
    const { adapter, u, plan: p } = setup(vp(), { youtube: new YouTubeUploader(quota) });
    await adapter.uploadCreative(p, video(), u);
    expect(quota.used(u.now())).toBe(1);
    await expect(adapter.uploadCreative(p, video({ creative: 'other-creative', spec_hash: 'aaaaaaaaaaaaaaaa' }), u)).rejects.toMatchObject({ kind: 'rate', code: 'youtube_quota' });
    expect(fx.starts).toHaveLength(1);
  });

  it('a lost answer to the PUT is unknown, never retried', async () => {
    const { adapter, u, plan: p } = setup(vp());
    fx.next = 'drop';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'unknown', code: 'network_after_send' });
    expect(fx.puts).toHaveLength(1);
    expect(assetOps()).toEqual([]);
  });

  it('a 5xx on the PUT is unknown; a 5xx or quota error on the session start is safe or rate', async () => {
    const { adapter, u, plan: p } = setup(vp());
    fx.next = 'put500';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'unknown' });
    fx.next = 'quota';
    await expect(adapter.uploadCreative(p, video({ creative: 'c2', spec_hash: 'bbbbbbbbbbbbbbbb' }), u)).rejects.toMatchObject({ kind: 'rate', code: 'quotaExceeded' });
  });

  it('refuses a session address on another host', async () => {
    const { adapter, u, plan: p } = setup(vp());
    const orig = fx.fetch;
    const evil = async (url: string, init?: Parameters<typeof orig>[1]) => {
      const r = await orig(url, init);
      return url.includes('/upload/youtube/') ? { ...r, headers: { get: () => 'https://evil.example/upload' } } : r;
    };
    const t = makeTestContext(p, evil);
    const u2 = uploadContext(t.ctx, { credentials: CREDS, fetchBytes: fx.fetchBytes, readObject: async () => new Uint8Array(12) });
    await expect(adapter.uploadCreative(p, video(), u2)).rejects.toMatchObject({ code: 'bad_session_uri' });
    expect(fx.puts).toEqual([]);
  });

  it('refuses without the YouTube secret, before any request', async () => {
    const { adapter, t, plan: p } = setup(vp());
    const u = uploadContext(t.ctx, { credentials: {}, fetchBytes: fx.fetchBytes, readObject: async () => new Uint8Array(12) });
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'refused', code: 'no_youtube_credentials' });
    expect(fx.starts).toEqual([]);
  });

  it('a refused refresh token is auth', async () => {
    const { adapter, t, plan: p } = setup(vp());
    const u = uploadContext(t.ctx, { credentials: { ...CREDS, youtube_refresh_token: 'revoked' }, fetchBytes: fx.fetchBytes, readObject: async () => new Uint8Array(12) });
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('google refusals before any call', () => {
  it.each([
    ['valid_unverified', { status: 'valid_unverified' }, 'variant_unverified'],
    ['consent not clear', { consent_state: 'blocked' }, 'consent_not_clear'],
    ['a slot this plan does not need', { slot: 'google.dg.image_4x5' }, 'slot_not_required'],
    ['a bad image type', { mime: 'image/webp' }, 'bad_mime'],
  ])('%s', async (_n, over, code) => {
    const { adapter, u, plan: p } = setup();
    await expect(adapter.uploadCreative(p, image(over as Partial<CreativeVariant>), u)).rejects.toMatchObject({ kind: 'refused', code });
    expect(fx.google.calls).toEqual([]);
  });

  it('the Ads lane check applies: a real account on a sandbox plan is refused after the customer lookup, with no asset made', async () => {
    const { adapter, u, plan: p } = setup();
    fx.google.testAccount = false;
    await expect(adapter.uploadCreative(p, image(), u)).rejects.toMatchObject({ kind: 'refused', code: 'lane_mismatch' });
    expect(fx.google.assets.size).toBe(0);
  });
});
