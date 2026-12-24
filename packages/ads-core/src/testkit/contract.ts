/**
 * Contract test kit. Every adapter (B slices) runs this against its own fixture-backed
 * HTTP layer; the fake adapter runs it here.
 *
 *   import { runAdsAdapterContract } from '@frys/ads-core/testkit';
 *   runAdsAdapterContract('meta_ads', {
 *     make: () => { const fx = new MetaFixtureServer(); return { adapter: new MetaAdsAdapter(), fetch: fx.fetch }; },
 *     plan: samplePlan({ channels: ['facebook'] }),
 *   });
 *
 * Needs jest globals (describe, it, expect). Makes no real calls: whatever `fetch` the
 * harness supplies is the only network there is.
 */
import type { AdsAdapter, CreatedAd, FetchFn, ResolvedGeo } from '../adapter.js';
import { AdsError, AdsPartialCreateError } from '../errors.js';
import { geoHash } from '../geo.js';
import type { GeoRule } from '../geo.js';
import { idempotencyKey, nameBelongsToPlan, parseAdName } from '../naming.js';
import type { AdPlan } from '../plan.js';
import { planShortId } from '../plan.js';
import { compareStored, finishResolved, planFanOut, resolutionHash } from '../support.js';
import { activateContext, asReadContext, killContext, makeTestContext, uploadContext } from './context.js';
import type { CreativeVariant, UploadContext } from '../creative.js';
import { creativeName } from '../creative.js';
import { MT_REGION, sampleGeo } from './fixtures.js';

export interface ContractHarness {
  /** A fresh adapter over EMPTY platform state, per test. `fetch` is what ctx.fetch will be. */
  make(): { adapter: AdsAdapter; fetch?: FetchFn };
  /** A valid plan this adapter can create. Account env should be 'sandbox'. */
  plan: AdPlan;
  /** Geo to switch to in the replaceGeo test. Must be supported and use no radius fan-out. Default: Montana. */
  replacementGeo?: AdPlan['geo'];
  /** Make a foreign (not ours) ACTIVE object in the platform account; returns its id. Optional. */
  /**
   * Creative upload (optional). When the adapter has uploadCreative, give a VALID variant its
   * fixture server accepts, and the byte reader / byte fetch for it. Without it, the upload cases are skipped.
   */
  upload?: { variant: CreativeVariant; readObject?: UploadContext['readObject']; fetchBytes?: UploadContext['fetchBytes']; credentials?: Record<string, string> };
  addForeignActive?: (adapter: AdsAdapter, accountId: string) => string | Promise<string>;
}

const VALID_KINDS = ['auth', 'rate', 'transient', 'permanent', 'unknown', 'disabled', 'refused'];

export function runAdsAdapterContract(name: string, h: ContractHarness): void {
  describe(`AdsAdapter contract: ${name}`, () => {
    /** Resolve and, when anything is approximated, record the human approval. */
    async function prepare(adapter: AdsAdapter, fetch: FetchFn | undefined, planIn: AdPlan = h.plan) {
      const t = makeTestContext(planIn, fetch);
      const resolved = await adapter.resolve(planIn.geo, t.ctx);
      const plan: AdPlan = { ...planIn, approved_resolution_hash: resolved.resolution_hash };
      return { t, resolved, plan };
    }

    it('declares platform, channels and capabilities', () => {
      const { adapter } = h.make();
      expect(adapter.platform).toBe(h.plan.platform);
      expect(adapter.channels.length).toBeGreaterThan(0);
      for (const c of h.plan.channels) expect(adapter.channels).toContain(c);
      const c = adapter.capabilities;
      for (const k of ['country', 'region', 'dma', 'city', 'postal_list', 'radius'] as const) expect(c.geo[k]).toBeDefined();
      expect(c.max_fan_out).toBeGreaterThanOrEqual(1);
      expect(c.daily_overspend_factor).toBeGreaterThanOrEqual(1);
      expect(c.audience_presence.people_in_area).toBeDefined();
      expect(c.audience_presence.people_in_or_interested).toBeDefined();
    });

    it('supports() is pure, deterministic and covers every rule', () => {
      const { adapter } = h.make();
      const a = adapter.supports(h.plan);
      expect(JSON.stringify(adapter.supports(h.plan))).toBe(JSON.stringify(a));
      expect(a.rules.map((r) => r.rule_id).sort()).toEqual(h.plan.geo.rules.map((r) => r.id).sort());
      expect(a.unsupported).toBe(false);
      expect(a.fan_out_count).toBe(planFanOut(h.plan, adapter.capabilities).length);
      for (const r of a.rules) if (r.fidelity === 'unsupported') expect(r.reason).toBeTruthy();
    });

    it('supports() reports, never drops, a rule it cannot do', () => {
      const { adapter } = h.make();
      const unsupportedKinds = (['country', 'region', 'dma', 'city', 'postal_list', 'radius'] as const).filter((k) => adapter.capabilities.geo[k].exclude === 'unsupported');
      for (const k of unsupportedKinds) {
        const rule = { ...(h.plan.geo.rules.find((r) => r.kind === k) ?? exampleRule(k)), id: `x-${k}`, mode: 'exclude' } as GeoRule;
        const rep = adapter.supports({ ...h.plan, geo: { ...h.plan.geo, rules: [...h.plan.geo.rules, rule] } });
        expect(rep.rules.find((r) => r.rule_id === rule.id)?.fidelity).toBe('unsupported');
        expect(rep.unsupported).toBe(true);
      }
    });

    it('resolve() covers every rule, with platform id and label, and a stable hash', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved } = await prepare(adapter, fetch);
      expect(resolved.platform).toBe(h.plan.platform);
      expect(resolved.geo_hash).toBe(geoHash(h.plan.geo));
      expect(resolved.rules.map((r) => r.rule_id).sort()).toEqual(h.plan.geo.rules.map((r) => r.id).sort());
      for (const r of resolved.rules) {
        expect(['exact', 'approximated', 'unresolved', 'unsupported']).toContain(r.fidelity);
        if (r.fidelity === 'exact' || r.fidelity === 'approximated') {
          expect(r.places.length).toBeGreaterThan(0);
          for (const p of r.places) { expect(p.platform_id).toBeTruthy(); expect(p.platform_label).toBeTruthy(); expect(p.platform_type).toBeTruthy(); }
        }
      }
      expect(resolved.resolution_hash).toBe(resolutionHash(resolved));
      const again = await adapter.resolve(h.plan.geo, t.ctx);
      expect(again.resolution_hash).toBe(resolved.resolution_hash);
      expect(t.guard.calls.every((c) => c.op === 'resolve')).toBe(true);
    });

    it('validate() is ok for a good plan and not ok for a plan with no include', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const before = t.guard.calls.length;
      const ok = await adapter.validate(plan, resolved, t.ctx);
      expect(ok.ok).toBe(true);
      if (!adapter.capabilities.platform_dry_run) {
        expect(ok.platform_dry_run).toBe('not_available');
        expect(t.guard.calls.length).toBe(before); // local only: no platform call
      }
      const badPlan: AdPlan = { ...plan, geo: { ...plan.geo, rules: plan.geo.rules.map((r) => ({ ...r, mode: 'exclude' as const })) } };
      expect((await adapter.validate(badPlan, resolved, t.ctx)).ok).toBe(false);
    });

    it('create() returns PAUSED units named with the plan short id, one onRef per object', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const made = await adapter.create(plan, resolved, t.ctx);
      expect(made.length).toBe(adapter.supports(plan).fan_out_count);
      expect(new Set(made.map((m) => m.unit_key)).size).toBe(made.length);
      for (const m of made) {
        expect(m.status).toBe('paused');
        expect(m.newly_created).toBe(true);
        expect(nameBelongsToPlan(m.name, plan)).toBe(true);
        expect(parseAdName(m.name)?.unit_key).toBe(m.unit_key);
        expect(m.name).toContain(planShortId(plan.id));
        expect(m.refs.length).toBeGreaterThan(0);
        for (const r of m.refs) expect(r.status).toBe('paused');
        expect(m.refs.map((r) => r.platform_id)).toContain(m.root.platform_id);
      }
      const all = made.flatMap((m) => m.refs.map((r) => r.platform_id)).sort();
      expect(t.refs.map((r) => r.platform_id).sort()).toEqual(all);
      expect(made.reduce((s, m) => s + m.budget_cents, 0)).toBe(plan.budget.amount_cents);
      const found = await adapter.findByName(plan, t.ctx);
      expect(found.map((f) => f.unit_key).sort()).toEqual(made.map((m) => m.unit_key).sort());
      expect(idempotencyKey(plan, 'u0')).toBe(t.ctx.idempotencyKey('u0'));
    });

    it('create() is idempotent: a replay makes nothing new', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const first = await adapter.create(plan, resolved, t.ctx);
      const second = await adapter.create(plan, resolved, t.ctx);
      expect(second.map((s) => s.root.platform_id).sort()).toEqual(first.map((s) => s.root.platform_id).sort());
      expect(second.every((s) => s.newly_created === false)).toBe(true);
      expect((await adapter.findByName(plan, t.ctx)).length).toBe(first.length);
    });

    it('readBack() matches what was resolved, and everything is PAUSED', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const made = await adapter.create(plan, resolved, t.ctx);
      for (const m of made) {
        const stored = await adapter.readBack(m, asReadContext(t.ctx));
        const diff = compareStored(m, resolved, stored, plan);
        expect(diff).toMatchObject({ match: true, missing: [], unexpected: [], not_paused: [] });
        expect(stored.statuses.length).toBeGreaterThan(0);
      }
    });

    it('compareStored() flags a wider audience', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const [m] = await adapter.create(plan, resolved, t.ctx);
      const stored = await adapter.readBack(m, asReadContext(t.ctx));
      const wider = { ...stored, rules: [...stored.rules, { mode: 'include' as const, platform_id: 'some-other-place', platform_type: 'x' }] };
      expect(compareStored(m, resolved, wider, plan)).toMatchObject({ match: false, unexpected: ['include:some-other-place'] });
    });

    it('replaceGeo() swaps geo, keeps PAUSED, and reads back equal', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const made = await adapter.create(plan, resolved, t.ctx);
      const geo2 = h.replacementGeo ?? sampleGeo([MT_REGION]);
      const plan2: AdPlan = { ...plan, version: 2, geo: geo2, approved_resolution_hash: undefined };
      const res2 = await adapter.resolve(geo2, t.ctx);
      const approved2: AdPlan = { ...plan2, approved_resolution_hash: res2.resolution_hash };
      const units = planFanOut(approved2, adapter.capabilities);
      const target = made.find((m) => units.some((u) => u.unit_key === m.unit_key));
      expect(target).toBeDefined();
      const unit = units.find((u) => u.unit_key === target!.unit_key)!;
      await adapter.replaceGeo(target!, approved2, res2, t.ctx);
      const updated: CreatedAd = { ...target!, geo_rule_ids: unit.rules.map((r) => r.id) };
      const diff = compareStored(updated, res2, await adapter.readBack(updated, asReadContext(t.ctx)), approved2);
      expect(diff).toMatchObject({ match: true, not_paused: [] });
    });

    it('create() refuses unsafe input and makes nothing', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const refused = async (p: AdPlan, r: ResolvedGeo, ctx = t.ctx) => {
        await expect(adapter.create(p, r, ctx)).rejects.toMatchObject({ kind: 'refused' });
      };
      // missing special_ad_categories
      await refused({ ...plan, special_ad_categories: undefined as unknown as [] }, resolved);
      // unresolved rule (hash recomputed so only the unresolved state is wrong)
      const unresolved = finishResolved({ ...resolved, rules: resolved.rules.map((r, i) => (i === 0 ? { ...r, fidelity: 'unresolved' as const, places: [] } : r)) });
      await refused({ ...plan, approved_resolution_hash: unresolved.resolution_hash }, unresolved);
      // altered resolution (hash does not match content)
      await refused(plan, { ...resolved, rules: resolved.rules.map((r, i) => (i === 0 ? { ...r, places: r.places.map((p) => ({ ...p, platform_id: 'tampered' })) } : r)) });
      // stale resolution for other geo
      await refused({ ...plan, geo: { ...plan.geo, languages: ['zz'] } }, resolved);
      // approximated include without approval
      const approx = finishResolved({ ...resolved, rules: resolved.rules.map((r, i) => (i === 0 && r.mode === 'include' ? { ...r, fidelity: 'approximated' as const } : r)) });
      await refused({ ...plan, approved_resolution_hash: undefined }, approx);
      // approximated exclude, even with approval
      const exIdx = resolved.rules.findIndex((r) => r.mode === 'exclude');
      if (exIdx >= 0) {
        const approxEx = finishResolved({ ...resolved, rules: resolved.rules.map((r, i) => (i === exIdx ? { ...r, fidelity: 'approximated' as const } : r)) });
        await refused({ ...plan, approved_resolution_hash: approxEx.resolution_hash }, approxEx);
      }
      // wrong lane
      await refused(plan, resolved, { ...t.ctx, account: { ...plan.account, env: plan.account.env === 'sandbox' ? 'production' : 'sandbox' } });
      expect(t.refs).toEqual([]);
      expect((await adapter.findByName(plan, t.ctx)).length).toBe(0);
    });

    it('checks the guard before every platform call, and stops when it says no', async () => {
      const probe = h.make();
      const p0 = await prepare(probe.adapter, probe.fetch);
      const base = p0.t.guard.calls.length;
      await probe.adapter.create(p0.plan, p0.resolved, p0.t.ctx);
      const used = p0.t.guard.calls.length - base;
      expect(used).toBeGreaterThanOrEqual(1);
      expect(p0.t.guard.calls.slice(base).every((c) => c.op === 'create')).toBe(true);
      if (used < 2) return; // one-call adapters have nothing to interrupt
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      t.guard.blockAfter(1);
      const err = await adapter.create(plan, resolved, t.ctx).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(AdsError);
      expect((err as AdsError).kind === 'disabled' || (err as AdsPartialCreateError).cause_kind === 'disabled').toBe(true);
      expect(t.refs.length).toBeLessThanOrEqual(1);
      t.guard.allow();
      for (const r of t.refs) expect(r.status).toBe('paused');
    });

    it('activate() needs a go-live audit id; pause() and pauseAll() need no guard and are idempotent', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const made = await adapter.create(plan, resolved, t.ctx);
      await expect(adapter.activate(made[0], activateContext(t.ctx, ''))).rejects.toMatchObject({ kind: 'refused' });
      expect(await adapter.listActive(killContext(plan, fetch))).toEqual([]);
      for (const m of made) await adapter.activate(m, activateContext(t.ctx));
      const active = await adapter.listActive(killContext(plan, fetch));
      expect(active.length).toBeGreaterThan(0);
      expect(active.every((a) => a.plan_short_id === planShortId(plan.id))).toBe(true);
      t.guard.block(); // the kill path must not care
      const r1 = await adapter.pauseAll(killContext(plan, fetch));
      expect(r1.failed).toEqual([]);
      expect(r1.paused.length).toBeGreaterThan(0);
      expect(await adapter.listActive(killContext(plan, fetch))).toEqual([]);
      const r2 = await adapter.pauseAll(killContext(plan, fetch));
      expect(r2.paused).toEqual([]);
      const r3 = await adapter.pause(made.map((m) => m.root), killContext(plan, fetch));
      expect(r3.paused).toEqual([]);
      expect(r3.failed).toEqual([]);
      expect(r3.already_paused).toBe(made.length);
    });

    it('pauseAll() also pauses ACTIVE objects it did not create', async () => {
      if (!h.addForeignActive) return;
      const { adapter, fetch } = h.make();
      const plan = h.plan;
      const id = await h.addForeignActive(adapter, plan.account.platform_account_id);
      const res = await adapter.pauseAll(killContext(plan, fetch));
      expect(res.foreign_paused.map((f) => f.platform_id)).toContain(id);
      expect(await adapter.listActive(killContext(plan, fetch))).toEqual([]);
    });

    it('describeCost() is worst case, includes fan-out, and matches what create() makes', async () => {
      const { adapter, fetch } = h.make();
      const { t, resolved, plan } = await prepare(adapter, fetch);
      const cost = adapter.describeCost(plan, resolved);
      const made = await adapter.create(plan, resolved, t.ctx);
      expect(cost.fan_out_count).toBe(made.length);
      expect(cost.units.map((u) => u.unit_key).sort()).toEqual(made.map((m) => m.unit_key).sort());
      expect(cost.units.reduce((s, u) => s + u.worst_case_cents, 0)).toBe(cost.worst_case_total_cents);
      for (const u of cost.units) expect(made.find((m) => m.unit_key === u.unit_key)!.budget_cents).toBe(u.budget_cents);
      const days = Math.ceil((Date.parse(plan.schedule.end_at) - Date.parse(plan.schedule.start_at)) / 86_400_000);
      const floor = plan.budget.kind === 'daily' ? plan.budget.amount_cents * days : plan.budget.amount_cents;
      expect(cost.worst_case_total_cents).toBeGreaterThanOrEqual(floor);
    });

    describe('creative upload (only when the adapter has uploadCreative)', () => {
      const up = h.upload;
      const on = (adapter: AdsAdapter) => typeof adapter.uploadCreative === 'function' && !!up;
      async function ready() {
        const { adapter, fetch } = h.make();
        const { t, plan } = await prepare(adapter, fetch);
        return { adapter, t, plan, uctx: uploadContext(t.ctx, { readObject: up?.readObject, fetchBytes: up?.fetchBytes, credentials: up?.credentials }) };
      }

      it('requiredSlots() is pure, deterministic and includes the variant slot', () => {
        const { adapter } = h.make();
        if (!on(adapter)) return;
        expect(typeof adapter.requiredSlots).toBe('function');
        const a = adapter.requiredSlots!(h.plan);
        expect(JSON.stringify(adapter.requiredSlots!(h.plan))).toBe(JSON.stringify(a));
        expect(a.length).toBeGreaterThan(0);
        for (const s of a) expect(typeof s).toBe('string');
        expect(a).toContain(up!.variant.slot);
      });

      it('uploadCreative() makes a PAUSED, named creative, one onRef per object, guarded', async () => {
        const { adapter, t, plan, uctx } = await ready();
        if (!on(adapter)) return;
        const before = t.guard.calls.length;
        const r = await adapter.uploadCreative!(plan, up!.variant, uctx);
        expect(r.newly_created).toBe(true);
        expect(r.creative).toBe(up!.variant.creative);
        expect(r.slot).toBe(up!.variant.slot);
        expect(r.name).toBe(creativeName(plan, up!.variant));
        expect(nameBelongsToPlan(r.name, plan)).toBe(true);
        expect(r.refs.length).toBeGreaterThan(0);
        for (const x of r.refs) { expect(x.ref_type).toBe('creative'); expect(x.status).toBe('paused'); }
        expect(r.refs.map((x) => x.platform_id)).toContain(r.primary.platform_id);
        expect(t.refs.map((x) => x.platform_id).sort()).toEqual(r.refs.map((x) => x.platform_id).sort());
        const ops = t.guard.calls.slice(before).map((c) => c.op);
        expect(ops.length).toBeGreaterThan(0);
        expect(ops.every((o) => o === 'upload_creative')).toBe(true);
      });

      it('uploadCreative() is idempotent: a replay makes nothing new', async () => {
        const { adapter, t, plan, uctx } = await ready();
        if (!on(adapter)) return;
        const first = await adapter.uploadCreative!(plan, up!.variant, uctx);
        const n = t.refs.length;
        const second = await adapter.uploadCreative!(plan, up!.variant, uctx);
        expect(second.newly_created).toBe(false);
        expect(second.primary.platform_id).toBe(first.primary.platform_id);
        expect(t.refs.length).toBe(n);
      });

      it('uploadCreative() refuses anything but a valid, consented variant in the right lane, and makes nothing', async () => {
        const { adapter, t, plan, uctx } = await ready();
        if (!on(adapter)) return;
        const bad = async (v: CreativeVariant, c: UploadContext = uctx) => {
          await expect(adapter.uploadCreative!(plan, v, c)).rejects.toMatchObject({ kind: 'refused' });
        };
        const v = up!.variant;
        await bad({ ...v, status: 'valid_unverified' });
        await bad({ ...v, status: 'blocked' });
        await bad({ ...v, status: 'stale' });
        await bad({ ...v, consent_state: 'unknown' });
        await bad({ ...v, storage_key: '../secret' });
        await bad({ ...v, slot: 'not.a.slot.of.this.plan' });
        await bad(v, { ...uctx, account: { ...plan.account, env: plan.account.env === 'sandbox' ? 'production' : 'sandbox' } });
        expect(t.refs).toEqual([]);
        expect(t.guard.calls.filter((c) => c.op === 'upload_creative')).toEqual([]);
      });

      it('uploadCreative() stops when the guard says no', async () => {
        const { adapter, t, plan, uctx } = await ready();
        if (!on(adapter)) return;
        t.guard.block();
        const err = await adapter.uploadCreative!(plan, up!.variant, uctx).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(AdsError);
        expect((err as AdsError).kind).toBe('disabled');
        expect(t.refs).toEqual([]);
      });

      it('readBackCreative() shows the creative PAUSED with the same slot and media', async () => {
        const { adapter, t, plan, uctx } = await ready();
        if (!on(adapter)) return;
        expect(typeof adapter.readBackCreative).toBe('function');
        const r = await adapter.uploadCreative!(plan, up!.variant, uctx);
        const s = await adapter.readBackCreative!(r, asReadContext(t.ctx));
        expect(s).toMatchObject({ creative: up!.variant.creative, slot: up!.variant.slot, media: up!.variant.media });
        expect(s.status === undefined || s.status === 'paused').toBe(true); // real adapters leave it out (not attached by construction)
        expect(s.platform_id).toBe(r.primary.platform_id);
      });
    });

    it('classify() maps errors to a known kind and never leaks a credential', () => {
      const { adapter } = h.make();
      const rate = adapter.classify(new AdsError('rate', 'slow down', { retryAfterS: 7 }));
      expect(rate).toMatchObject({ kind: 'rate', retryAfterS: 7 });
      const odd = adapter.classify(new Error('boom Bearer abcdefghijklmnopqrstuvwxyz access_token=abc123456789'));
      expect(VALID_KINDS).toContain(odd.kind);
      expect(odd.message).not.toMatch(/abcdefghijklmnopqrstuvwxyz|abc123456789/);
    });
  });
}

function exampleRule(k: GeoRule['kind']): GeoRule {
  const base = { id: 'ex', mode: 'include' as const, label: 'example' };
  switch (k) {
    case 'country': return { ...base, kind: 'country', country: { iso2: 'US' } };
    case 'region': return { ...base, kind: 'region', region: { country: 'US', code: 'MT' } };
    case 'dma': return { ...base, kind: 'dma', dma: { code: '756' } };
    case 'city': return { ...base, kind: 'city', city: { country: 'US', region: 'MT', name: 'Kalispell' } };
    case 'postal_list': return { ...base, kind: 'postal_list', postal_list: { country: 'US', codes: ['59901'] } };
    case 'radius': return { ...base, kind: 'radius', radius: { lat: 48.19, lng: -114.31, distance: 10, unit: 'mi' } };
  }
}
