// Meta creative upload (U1): the ads-core contract kit's upload cases, plus Meta-specific behaviour. Fixture only.
import { AdsError } from '@frys/ads-core';
import type { AdPlan, CreativeVariant } from '@frys/ads-core';
import { makeTestContext, runAdsAdapterContract, sampleVariant, samplePlan, uploadContext } from '@frys/ads-core/testkit';
import { MetaAdsAdapter, createAdapter } from '../../../src/adapters/meta/index';
import { multipartBody } from '../../../src/adapters/meta/graph';
import { MetaFixture } from './fixture';

const CREDS = { system_user_token: 'EAAtesttesttesttesttesttesttest1234', page_id: '1122334455', instagram_user_id: '99887766' };
const plan = (over: Partial<AdPlan> = {}): AdPlan => samplePlan({ platform: 'meta_ads', channels: ['facebook', 'reels'], max_total_cents: 5000, ...over });
const image = (over: Partial<CreativeVariant> = {}) => sampleVariant({ slot: 'meta.fb_feed.image_4x5', ...over });
const video = (over: Partial<CreativeVariant> = {}) => sampleVariant({ slot: 'meta.ig_reels.video', media: 'video', mime: 'video/mp4', storage_key: 'creatives/m1/1/meta.ig_reels.video/v.mp4', poster_key: 'creatives/m1/1/meta.ig_reels.video/poster.jpg', size_bytes: 10, duration_ms: 9000, ...over });
const bytes = (n: number) => new Uint8Array(n).map((_, i) => i + 1);

let fx: MetaFixture;
runAdsAdapterContract('meta_ads upload (fixture)', {
  make: () => { fx = new MetaFixture(); return { adapter: createAdapter(), fetch: fx.fetch }; },
  plan: plan(),
  upload: { variant: image({ size_bytes: 8 }), credentials: CREDS, fetchBytes: (u, i) => fx.fetchBytes(u, i) },
});

function setup(p: AdPlan = plan()) {
  fx = new MetaFixture();
  const adapter = new MetaAdsAdapter();
  const t = makeTestContext(p, fx.fetch);
  const reads: string[] = [];
  const u = uploadContext(t.ctx, { credentials: CREDS, fetchBytes: (a, b) => fx.fetchBytes(a, b), readObject: async (k) => { reads.push(k); return bytes(10); } });
  return { adapter, t, u, reads, plan: p };
}

describe('requiredSlots', () => {
  it('lists only slots with vendor-stated rules for the plan placements', () => {
    const a = new MetaAdsAdapter();
    expect(a.requiredSlots(plan({ channels: ['facebook'] }))).toEqual(['meta.fb_feed.image_4x5']);
    expect(a.requiredSlots(plan({ channels: ['reels'] }))).toEqual(['meta.ig_reels.video']);
    expect(a.requiredSlots(plan({ channels: ['facebook', 'instagram', 'reels'] }))).toEqual(['meta.fb_feed.image_4x5', 'meta.ig_feed.image_4x5', 'meta.ig_reels.video']);
    expect(a.requiredSlots(plan({ channels: ['facebook'], placements: ['instagram_reels'] }))).toEqual(['meta.ig_reels.video']);
  });
});

describe('uploadCreative: image', () => {
  it('uploads base64 bytes, then makes an ad creative with link_data, and attaches nothing', async () => {
    const { adapter, u, plan: p } = setup();
    const up = await adapter.uploadCreative(p, image({ copy: { primary_text: 'Join us', headline: 'Spring camp' } }), u);
    const writes = fx.writes();
    expect(writes.map((w) => w.path)).toEqual(['act_1/adimages', 'act_1/adcreatives']);
    expect(Buffer.from(writes[0].form.bytes, 'base64').length).toBe(10);
    const spec = JSON.parse(writes[1].form.object_story_spec);
    expect(spec.page_id).toBe('1122334455');
    expect(spec.instagram_user_id).toBe('99887766');
    expect(spec.link_data).toMatchObject({ message: 'Join us', name: 'Spring camp', link: 'https://example.org/camp', call_to_action: { type: 'LEARN_MORE' } });
    expect(spec.link_data.image_hash).toBe(up.platform_refs.meta_image_hash);
    expect(fx.calls.some((c) => /campaigns|adsets|\/ads$/.test(c.path) && c.method === 'POST')).toBe(false);
    expect(up.primary.status).toBe('paused');
  });

  it('puts utm values on the link', async () => {
    const { adapter, u, plan: p } = setup(plan({ creative: { asset_variant_ids: ['v'], caption: 'c', landing_url: 'https://example.org/camp', utm: { utm_source: 'meta' } } }));
    await adapter.uploadCreative(p, image(), u);
    expect(JSON.parse(fx.writes()[1].form.object_story_spec).link_data.link).toBe('https://example.org/camp?utm_source=meta');
  });

  it('replay finds the creative by name and uploads nothing', async () => {
    const { adapter, u, plan: p } = setup();
    await adapter.uploadCreative(p, image(), u);
    const n = fx.writes().length;
    const again = await adapter.uploadCreative(p, image(), u);
    expect(again.newly_created).toBe(false);
    expect(fx.writes().length).toBe(n);
  });

  it('read back shows the copy and the media kind', async () => {
    const { adapter, t, u, plan: p } = setup();
    const up = await adapter.uploadCreative(p, image({ copy: { primary_text: 'Join us', headline: 'Spring camp' } }), u);
    expect(await adapter.readBackCreative(up, t.ctx)).toMatchObject({ media: 'image', status: 'paused', copy: { primary_text: 'Join us', headline: 'Spring camp' } });
  });
});

describe('uploadCreative: video', () => {
  it('uploads in chunks that follow the offsets Meta returns, then makes a video_data creative with a poster', async () => {
    const { adapter, u, plan: p } = setup();
    const up = await adapter.uploadCreative(p, video(), u);
    expect(fx.chunkSizes).toEqual([4, 4, 2]);
    const phases = fx.writes().filter((w) => w.path === 'act_1/advideos').map((w) => w.form.upload_phase);
    expect(phases).toEqual(['start', 'transfer', 'transfer', 'transfer', 'finish']);
    const spec = JSON.parse(fx.writes().find((w) => w.path === 'act_1/adcreatives')!.form.object_story_spec);
    expect(spec.video_data.video_id).toBe(up.platform_refs.meta_video_id);
    expect(spec.video_data.image_hash).toBe(up.platform_refs.meta_image_hash);
    expect(up.refs.map((r) => r.platform_id)).toContain(up.platform_refs.meta_video_id);
  });

  it('records the video with onRef right after start, so a crash leaves a row', async () => {
    const { adapter, t, u, plan: p } = setup();
    fx.fail((c) => c.form.upload_phase === 'transfer', () => fx.error(400, 100, undefined, 'chunk refused'));
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toBeInstanceOf(AdsError);
    expect(t.refs.map((r) => r.ref_type)).toEqual(['creative']);
  });

  it('still processing: transient with a wait; the replay reuses the video by title and makes the creative', async () => {
    const { adapter, u, plan: p } = setup();
    fx.videoStatus = 'processing';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'transient', code: 'video_processing', retryAfterS: 60 });
    const startsBefore = fx.writes().filter((w) => w.form.upload_phase === 'start').length;
    fx.videoStatus = 'ready';
    fx.objects.find((o) => o.kind === 'video')!.status = { video_status: 'ready' } as unknown as string;
    const up = await adapter.uploadCreative(p, video(), u);
    expect(up.newly_created).toBe(true);
    expect(fx.writes().filter((w) => w.form.upload_phase === 'start').length).toBe(startsBefore);
  });

  it('a video error from Meta is permanent', async () => {
    const { adapter, u, plan: p } = setup();
    fx.videoStatus = 'error';
    await expect(adapter.uploadCreative(p, video(), u)).rejects.toMatchObject({ kind: 'permanent', code: 'video_error' });
  });

  it('refuses a video with no poster before any call', async () => {
    const { adapter, u, plan: p } = setup();
    await expect(adapter.uploadCreative(p, video({ poster_key: undefined }), u)).rejects.toMatchObject({ kind: 'refused', code: 'no_poster' });
    expect(fx.calls).toEqual([]);
  });
});

describe('refusals before any call', () => {
  it.each([
    ['valid_unverified', { status: 'valid_unverified' }, 'variant_unverified'],
    ['consent unknown', { consent_state: 'unknown' }, 'consent_not_clear'],
    ['slot not in the plan', { slot: 'meta.ig_stories.image' }, 'slot_not_required'],
  ])('%s', async (_n, over, code) => {
    const { adapter, u, plan: p } = setup();
    await expect(adapter.uploadCreative(p, image(over as Partial<CreativeVariant>), u)).rejects.toMatchObject({ kind: 'refused', code });
    expect(fx.calls).toEqual([]);
  });
  it('no page_id in the secret', async () => {
    const { adapter, t, plan: p } = setup();
    const u = uploadContext(t.ctx, { credentials: { system_user_token: CREDS.system_user_token } });
    await expect(adapter.uploadCreative(p, image(), u)).rejects.toMatchObject({ kind: 'refused', code: 'no_page_id' });
    expect(fx.calls).toEqual([]);
  });
  it('a lost answer to the creative create is unknown, never retried blind', async () => {
    const { adapter, u, plan: p } = setup();
    fx.fail((c) => c.path === 'act_1/adcreatives' && c.method === 'POST', () => { throw new Error('socket hang up'); });
    await expect(adapter.uploadCreative(p, image(), u)).rejects.toMatchObject({ kind: 'unknown' });
  });
});

describe('multipartBody', () => {
  it('has the fields, then the file bytes untouched, then the closing boundary', () => {
    const body = Buffer.from(multipartBody('B', { a: '1' }, { field: 'f', filename: 'x', bytes: Uint8Array.from([0, 255, 10]) }));
    const text = body.toString('latin1');
    expect(text.startsWith('--B\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--B\r\n')).toBe(true);
    expect(text.endsWith('\x00\xff\n\r\n--B--\r\n')).toBe(true);
  });
});
