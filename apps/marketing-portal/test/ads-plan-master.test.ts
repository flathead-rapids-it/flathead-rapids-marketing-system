import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveAdsClient, type AdPlanRow } from '../lib/ads-api';
import { CONTRACT_MASTERS, CONTRACT_VARIANTS } from '../components/creatives/fixtures';
import type { Master, Variant } from '../components/creatives/model';
import { masterLabel, requiredSlotsFor, slotGate, type MasterState } from '../app/ads/_lib/creative-slots';
import { createFixtureClient, fixturePlans } from '../app/ads/_lib/fixtures';
import { planProblems } from '../app/ads/_lib/plans';

const draft = fixturePlans().find((p) => p.status === 'draft') as AdPlanRow;
const master = CONTRACT_MASTERS.reel_clear as unknown as Master;
const valid = CONTRACT_VARIANTS.valid as unknown as Variant; // meta.ig_reels.video, valid, media 2, copy 3
const ready = (variants: Variant[], m: Master = master): MasterState => ({ status: 'ready', master: m, variants });
const NAME = 'Meta (Facebook, Instagram)';

describe('which ad sizes a plan needs', () => {
  it('follows the platform and channels', () => {
    expect(requiredSlotsFor({ platform: 'meta_ads', channels: ['facebook'], objective_type: 'traffic' })).toEqual(['meta.fb_feed.image_4x5']);
    expect(requiredSlotsFor({ platform: 'meta_ads', channels: ['reels', 'facebook'], objective_type: 'traffic' })).toEqual(['meta.fb_feed.image_4x5', 'meta.ig_reels.video']);
    expect(requiredSlotsFor({ platform: 'google_ads', channels: ['demand_gen'], objective_type: 'traffic' })).toHaveLength(3);
    expect(requiredSlotsFor({ platform: 'google_ads', channels: [], objective_type: 'video_views' })).toContain('google.dg.video_16x9');
    expect(requiredSlotsFor({ platform: 'x_ads', channels: [], objective_type: 'traffic' })).toEqual(['x.card.video_16x9']);
    expect(requiredSlotsFor({ platform: 'tiktok_ads', channels: [], objective_type: 'traffic' })).toEqual([]);
  });
  it('a Meta draft with no channels needs every size the adapter builds', () => {
    expect(requiredSlotsFor({ platform: 'meta_ads', channels: [], objective_type: 'traffic' })).toEqual(['meta.fb_feed.image_4x5', 'meta.ig_feed.image_4x5', 'meta.ig_reels.video']);
  });
  it('every slot is one the Creatives pages know, and the adapters still name it (the list is a copy)', () => {
    const src = ['meta', 'google', 'x'].map((a) => readFileSync(join(__dirname, '..', '..', '..', 'services', '13-ads-manager', 'src', 'adapters', a, 'creative.ts'), 'utf8')).join('\n');
    const all = [
      ...requiredSlotsFor({ platform: 'meta_ads', channels: [], objective_type: 'traffic' }),
      ...requiredSlotsFor({ platform: 'google_ads', channels: [], objective_type: 'video_views' }),
      ...requiredSlotsFor({ platform: 'x_ads', channels: [], objective_type: 'traffic' }),
    ];
    for (const s of all) expect(src).toContain(`'${s}'`);
  });
});

describe('the gate for Send for approval', () => {
  const need = ['meta.ig_reels.video'];
  it('is shut with no master, while loading and on an error, each with its own reason', () => {
    expect(slotGate(need, { status: 'none' }, NAME)).toMatchObject({ ok: false, reason: expect.stringContaining('Choose a master') });
    expect(slotGate(need, { status: 'loading' }, NAME).ok).toBe(false);
    expect(slotGate(need, { status: 'error' }, NAME).reason).toMatch(/could not be checked/);
  });
  it('is shut when the platform has no known sizes', () => {
    expect(slotGate([], ready([valid]), NAME)).toMatchObject({ ok: false, reason: expect.stringContaining('No ad sizes are known') });
  });
  it('opens only when every needed size is Valid, and hands back those variant ids', () => {
    const g = slotGate(need, ready([valid]), NAME);
    expect(g).toEqual({ ok: true, reason: '', variantIds: [valid.id] });
  });
  it('names the sizes that are missing, not valid, unverified or out of date', () => {
    expect(slotGate(['meta.ig_reels.video', 'meta.fb_feed.image_4x5'], ready([valid]), NAME).reason).toMatch(/Facebook Feed image 4:5 \(not made\)/);
    expect(slotGate(need, ready([{ ...valid, status: 'invalid' }]), NAME).ok).toBe(false);
    expect(slotGate(need, ready([{ ...valid, status: 'valid_unverified' }]), NAME).ok).toBe(false);
    const edited = slotGate(need, ready([valid], { ...master, media_version: 3 }), NAME);
    expect(edited.ok).toBe(false);
    expect(edited.reason).toMatch(/out of date/);
  });
  it('the editor turns the button off with it and says why', () => {
    const src = readFileSync(join(__dirname, '..', 'app', 'ads', '_components', 'PlanEditor.tsx'), 'utf8');
    expect(src).toMatch(/disabled=\{busy !== null \|\| !gate\.ok\}/);
    expect(src).toContain('{gate.reason}');
  });
});

describe('master creative on the plan', () => {
  it('a new draft has none; the label names kind and version', () => {
    expect(draft.master_creative_id).toBeNull();
    expect(masterLabel(master)).toBe('Spring signups Reel (video, version 2)');
  });
  it('the sample-data client saves and clears it, and refuses once the plan is not a draft', async () => {
    const c = createFixtureClient({ me: { id: 'me', name: 'Me' } });
    const p = await c.createDraft();
    expect((await c.savePlan(p.id, { master_creative_id: master.id })).master_creative_id).toBe(master.id);
    expect((await c.getPlan(p.id))?.plan.master_creative_id).toBe(master.id);
    expect((await c.savePlan(p.id, { master_creative_id: null })).master_creative_id).toBeNull();
    const approved = (await c.listPlans()).find((x) => x.status === 'approved') as AdPlanRow;
    await expect(c.savePlan(approved.id, { master_creative_id: master.id })).rejects.toMatchObject({ status: 409 });
  });
  it('the live client sends it in the PATCH body', async () => {
    const calls: unknown[][] = [];
    const request = (async (m: string, path: string, body?: unknown) => { calls.push([m, path, body]); return { data: draft }; }) as never;
    await liveAdsClient({ request }).savePlan('p1', { master_creative_id: master.id });
    expect(calls).toEqual([['PATCH', '/ads/v1/plans/p1', { master_creative_id: master.id }]]);
  });
  it('the chosen sizes become the plan creative, so the plan has assets', () => {
    const g = slotGate(['meta.ig_reels.video'], ready([valid]), NAME);
    const withSizes = { ...draft, creative: { ...draft.creative, asset_variant_ids: g.variantIds } };
    expect(planProblems(withSizes).some((x) => x.field === 'creative')).toBe(false);
    expect(planProblems({ ...draft, creative: { ...draft.creative, asset_variant_ids: [] } }).some((x) => x.field === 'creative')).toBe(true);
  });
});
