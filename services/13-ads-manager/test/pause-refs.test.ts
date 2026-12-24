// H1: pausePlanRefs counts only the ref types an adapter pauses. Real adapter instances (their pausableTypes) and the ref shapes
// each real adapter records; the pause call itself is a stand-in that pauses exactly what the real adapter code pauses (see REAL_PAUSE).
import type { AdsAdapter, PauseResult, PlatformRef } from '@frys/ads-core';
import { AmazonAdsAdapter } from '../src/adapters/amazon/adapter';
import { GoogleAdsAdapter } from '../src/adapters/google/adapter';
import { MetaAdsAdapter } from '../src/adapters/meta/adapter';
import { TikTokAdsAdapter } from '../src/adapters/tiktok/adapter';
import { XAdsAdapter } from '../src/adapters/x/adapter';
import { pausePlanRefs, type AccountRow, type KillDeps } from '../src/core/killswitch-logic';

/** What each adapter's pause() filters on today (adapters/<p>/adapter.ts: ref_type === 'campaign' | 'group'; Google: campaign only). */
const REAL_PAUSE: Record<string, string[]> = {
  meta_ads: ['campaign', 'group'], tiktok_ads: ['campaign', 'group'], x_ads: ['campaign', 'group'], amazon_ads: ['campaign', 'group'], google_ads: ['campaign'],
};
const adapters: AdsAdapter[] = [new MetaAdsAdapter(), new TikTokAdsAdapter(), new XAdsAdapter(), new AmazonAdsAdapter({ enabled: true }), new GoogleAdsAdapter()];

function setup(a: AdsAdapter) {
  const rows = [
    { ref_type: 'campaign', platform_id: '111', name: 'c', unit_key: 'u0' },
    ...(a.platform === 'google_ads' ? [] : [{ ref_type: 'group', platform_id: '222', name: 'g', unit_key: 'u0' }]),
    { ref_type: 'creative', platform_id: '333', name: 'cr', unit_key: 'cr1234567890' },
    { ref_type: 'creative', platform_id: 'abcdefghijk', name: 'YouTube abcdefghijk (private)', unit_key: 'cr1234567890' },
  ];
  if (a.platform === 'google_ads') rows.push({ ref_type: 'group', platform_id: '444', name: 'ag', unit_key: 'u0' });
  const updated: string[] = [];
  const sent: PlatformRef[][] = [];
  const stand: AdsAdapter = Object.create(a);
  stand.pause = async (refs: PlatformRef[]): Promise<PauseResult> => {
    sent.push(refs);
    return { paused: refs.filter((r) => REAL_PAUSE[a.platform]!.includes(r.ref_type)).map((r) => ({ ...r, status: 'paused' as const })), already_paused: 0, failed: [], foreign_paused: [] };
  };
  const db = { query: async (t: string, p: unknown[] = []) => {
    if (t.includes('FROM ad_platform_refs')) return { rows };
    if (t.startsWith("UPDATE ad_platform_refs SET state = 'paused'")) updated.push(String(p[1]));
    return { rows: [] };
  }, transaction: async (fn: any) => fn(db) };
  const deps = { db, adapters: { get: () => stand }, credentials: async () => ({}), fetch: async () => { throw new Error('no http'); }, now: () => new Date('2027-01-01T00:00:00Z') } as unknown as KillDeps;
  const account = { id: 'a', platform: a.platform, platform_account_id: 'pa', env: 'sandbox', credential_ref: null, status: 'active', daily_cap_cents: 1, monthly_cap_cents: 1 } as AccountRow;
  return { deps, account, sent, updated };
}

describe('pausePlanRefs counts only pausable refs (H1)', () => {
  test.each(adapters.map((a) => [a.platform, a] as const))('%s: the hint matches what the adapter pauses', (platform, a) => {
    expect([...(a.pausableTypes ?? [])]).toEqual(REAL_PAUSE[platform]);
  });

  test.each(adapters.map((a) => [a.platform, a] as const))('%s: creative refs do not make a confirmed pause fail', async (_p, a) => {
    const { deps, account, sent, updated } = setup(a);
    const r = await pausePlanRefs(deps, account, 'plan-1', { actor: 'system', actor_type: 'system' });
    expect(r).toMatchObject({ ok: true, unconfirmed: 0, failed: [] });
    expect(sent[0]!.some((x) => x.ref_type === 'creative')).toBe(false); // never sent to the adapter
    expect(updated).toContain('111');
    if (a.platform === 'google_ads') expect(updated).toContain('444'); // the ad group is paused through its campaign
  });

  test('a Google plan whose ad groups have no campaign ref is not confirmed', async () => {
    const a = new GoogleAdsAdapter();
    const { deps, account } = setup(a);
    const db = deps.db as any;
    const real = db.query;
    db.query = async (t: string, p: unknown[]) => (t.includes('FROM ad_platform_refs') ? { rows: [{ ref_type: 'group', platform_id: '444', name: 'ag', unit_key: 'u0' }] } : real(t, p));
    const r = await pausePlanRefs(deps, account, 'plan-1', { actor: 'system', actor_type: 'system' });
    expect(r.ok).toBe(false);
    expect(r.unconfirmed).toBe(1);
  });

  test('a plan with only creative refs has nothing to pause: ok', async () => {
    const a = new XAdsAdapter();
    const { deps, account, sent } = setup(a);
    const db = deps.db as any;
    const real = db.query;
    db.query = async (t: string, p: unknown[]) => (t.includes('FROM ad_platform_refs') ? { rows: [{ ref_type: 'creative', platform_id: '333', name: 'cr', unit_key: 'cr1' }] } : real(t, p));
    expect((await pausePlanRefs(deps, account, 'plan-1', { actor: 'system', actor_type: 'system' })).ok).toBe(true);
    expect(sent).toEqual([]);
  });
});
