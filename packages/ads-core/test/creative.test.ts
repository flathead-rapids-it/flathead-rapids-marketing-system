import { assertUploadable, creativeName, creativeUnitKey, parseAdName, FakeAdsAdapter } from '../src/index';
import { makeTestContext, uploadContext } from '../src/testkit/context';
import { sampleVariant, samplePlan } from '../src/testkit/fixtures';

describe('creative upload helpers', () => {
  const plan = samplePlan();
  const ctx = makeTestContext(plan).ctx;
  const refused = (v: Parameters<typeof assertUploadable>[1], code: string) => {
    try { assertUploadable(plan, v, ctx); } catch (e) { expect((e as { kind: string; code: string }).kind).toBe('refused'); expect((e as { code: string }).code).toBe(code); return; }
    throw new Error('did not refuse');
  };

  it('accepts a valid, consented variant', () => expect(() => assertUploadable(plan, sampleVariant(), ctx)).not.toThrow());
  it('refuses valid_unverified with its own code', () => refused(sampleVariant({ status: 'valid_unverified' }), 'variant_unverified'));
  it('refuses other statuses, unclear consent, bad key and zero size', () => {
    refused(sampleVariant({ status: 'blocked' }), 'variant_not_valid');
    refused(sampleVariant({ consent_state: 'blocked' }), 'consent_not_clear');
    refused(sampleVariant({ storage_key: 'reels/x.mp4' }), 'bad_storage_key');
    refused(sampleVariant({ storage_key: 'creatives/../x' }), 'bad_storage_key');
    refused(sampleVariant({ size_bytes: 0 }), 'bad_size');
  });
  it('refuses a slot the plan does not need', () => {
    expect(() => assertUploadable(plan, sampleVariant(), ctx, ['other.slot'])).toThrow(/not used/);
  });
  it('names carry the plan tag, are stable, and stay within the limit', () => {
    const v = sampleVariant();
    const n = creativeName({ ...plan, name: 'x'.repeat(300) }, v);
    expect(n.length).toBeLessThanOrEqual(100);
    expect(parseAdName(n)).toEqual({ plan_short_id: '3f2a9c1e', unit_key: creativeUnitKey(v) });
    expect(creativeName(plan, v)).toBe(creativeName(plan, v));
    expect(creativeUnitKey(sampleVariant({ spec_hash: 'ffff' }))).not.toBe(creativeUnitKey(v));
  });
  it('fake adapter: a new spec_hash makes a new creative; same one replays', async () => {
    const a = new FakeAdsAdapter();
    const u = uploadContext(makeTestContext(plan).ctx);
    const one = await a.uploadCreative(plan, sampleVariant(), u);
    const again = await a.uploadCreative(plan, sampleVariant(), u);
    const next = await a.uploadCreative(plan, sampleVariant({ spec_hash: 'beefbeefbeefbeef' }), u);
    expect(again.newly_created).toBe(false);
    expect(next.primary.platform_id).not.toBe(one.primary.platform_id);
  });
});
