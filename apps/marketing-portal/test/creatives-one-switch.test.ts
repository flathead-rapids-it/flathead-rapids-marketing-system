import { ADS_LIVE } from '../lib/ads-api';
import { USE_LIVE_ROUTES, createFixtureSource, modeMismatch, sourceFor } from '../components/creatives/source';
import { canSend } from '../app/ads/_lib/creative-slots';
import { fixturePlans } from '../app/ads/_lib/fixtures';
import { adsTodayLines } from '../lib/ads-nav';

const api = { request: async () => ({}), reel: async () => ({}), audioTrack: async () => ({}) } as never;

describe('one sample/live switch (H5)', () => {
  it('Creatives follows the Ads switch', () => {
    expect(USE_LIVE_ROUTES).toBe(ADS_LIVE);
    expect(modeMismatch(sourceFor(api))).toBe(false);
  });
  it('a source of the other world is a mismatch, in both directions', () => {
    expect(modeMismatch(createFixtureSource(), true)).toBe(true);
    expect(modeMismatch(sourceFor(api, true), false)).toBe(true);
    expect(modeMismatch(sourceFor(api, true), true)).toBe(false);
    expect(modeMismatch(createFixtureSource(), false)).toBe(false);
  });
});

describe('Today counts only plans whose Send is on (M6)', () => {
  it('a finished draft with no master creative is not waiting for approval', async () => {
    const draft = fixturePlans().find((p) => p.status === 'draft')!;
    const bare = { ...draft, master_creative_id: null };
    const ok = await canSend(bare, createFixtureSource());
    expect(ok).toBe(false);
    expect(adsTodayLines([bare], { ads_enabled: true }, () => ok)).toEqual([]);
  });
  it('a master that cannot be loaded keeps Send off', async () => {
    const draft = fixturePlans().find((p) => p.status === 'draft')!;
    const failing = { get: async () => { throw new Error('down'); } };
    expect(await canSend({ ...draft, master_creative_id: 'x' }, failing)).toBe(false);
  });
});
