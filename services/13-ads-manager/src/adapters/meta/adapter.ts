/**
 * Meta paid adapter (Facebook, Instagram, Reels). PAUSED objects only.
 *
 * Shape per fan-out unit: ONE campaign holding ONE ad set, both named "<plan name> [fr:<short id>:<unit>]".
 * The ad set carries the targeting and the budget (is_adset_budget_sharing_enabled = 0), so the kill switch
 * pauses the campaign and Meta cascades to the ad set and its ads. No ad and no creative yet (later slice).
 * Every guarded call goes through MetaGraph.send({ctx, op}), which runs ctx.guard() first.
 */
import {
  AdsError, AdsPartialCreateError, assertCreatable, assertLane, buildAdName, classifyUnknown, evaluateCost, evaluateSupport,
  nameBelongsToPlan, parseAdName, planFanOut, planShortId, radiusMi, validateLocal,
} from '@frys/ads-core';
import type {
  ActivateContext, ActiveObject, AdPlan, AdsAdapter, BaseContext, CallOp, ClassifiedError, CostEstimate, CreateContext, CreatedAd, FanOutUnit,
  GuardedContext, KillContext, ObjectStatus, PauseResult, PlatformRef, ReadContext, ReplaceContext, ResolveContext, ResolvedGeo, StoredGeo,
  SupportReport, ValidateContext, ValidationReport, CreativeVariant, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative,
} from '@frys/ads-core';
import {
  DEFAULT_PLACEMENTS, META_API_VERSION, META_CAPABILITIES, META_CHANNELS, META_TO_SPECIAL_CATEGORY, NAME_MAX, OBJECTIVES, PLACEMENTS,
  RESTRICTED_CATEGORIES, RESTRICTED_MIN_RADIUS_MI, SPECIAL_CATEGORY_TO_META,
} from './constants.js';
import type { PlacementName } from './constants.js';
import { buildGeoSpec, parseStoredTargeting, resolveGeo } from './geo.js';
import { MetaGraph, accountPath, objectPath } from './graph.js';
import type { Json } from './graph.js';
import { UsageGate } from './rate.js';
import { metaRequiredSlots, readBackMetaCreative, uploadMetaCreative } from './creative.js';

const PLATFORM = 'meta_ads' as const;
const toStatus = (s: unknown): ObjectStatus => (s === 'PAUSED' ? 'paused' : s === 'ACTIVE' ? 'active' : 'unknown');
const asError = (e: unknown): AdsError => (e instanceof AdsError ? e : new AdsError('unknown', e instanceof Error ? e.message : String(e), { platform: PLATFORM }));
const chunks = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

interface Found { campaign?: { id: string; name: string; status: string }; adset?: { id: string; name: string; status: string; budget?: number } }

/** Meta-only plan problems that evaluateSupport() cannot see. Used by supports(), validate() and create(). */
export function metaPlanIssues(plan: AdPlan): Array<{ code: string; message: string }> {
  const out: Array<{ code: string; message: string }> = [];
  if (!(plan.objective_type in OBJECTIVES)) out.push({ code: 'unsupported_objective', message: `objective "${plan.objective_type}" is not built for Meta yet (only: ${Object.keys(OBJECTIVES).join(', ')})` });
  if (plan.special_ad_categories.some((c) => RESTRICTED_CATEGORIES.includes(c))) {
    // Meta: housing, employment and credit ads allow no location exclusion, no zips, and radius of at least 15 mi.
    if (plan.geo.rules.some((r) => r.mode === 'exclude')) out.push({ code: 'special_category_no_exclusion', message: 'housing, employment and credit ads cannot exclude locations on Meta' });
    if (plan.geo.rules.some((r) => r.kind === 'postal_list')) out.push({ code: 'special_category_no_zips', message: 'housing, employment and credit ads cannot target zip codes on Meta' });
    if (plan.geo.rules.some((r) => r.kind === 'radius' && radiusMi(r.radius) < RESTRICTED_MIN_RADIUS_MI)) out.push({ code: 'special_category_min_radius', message: `housing, employment and credit ads need a radius of at least ${RESTRICTED_MIN_RADIUS_MI} mi on Meta` });
  }
  // Meta warns that a radius together with other locations can fail (error 100 / subcode 1815946). planFanOut() gives
  // every extra radius its own unit, but one radius plus other includes stays together: refuse until a real test shows it works.
  for (const u of planFanOut(plan, META_CAPABILITIES)) {
    const inc = u.rules.filter((r) => r.mode === 'include');
    if (inc.length > 1 && inc.some((r) => r.kind === 'radius')) {
      out.push({ code: 'radius_with_other_locations', message: 'Meta can reject a radius combined with other locations (error 100/1815946); make the radius its own plan' });
      break;
    }
  }
  return out;
}

export interface MetaAdapterOptions { version?: string; gate?: UsageGate }

export class MetaAdsAdapter implements AdsAdapter {
  readonly platform = PLATFORM;
  readonly pausableTypes = ['campaign', 'group'] as const;
  readonly channels = META_CHANNELS;
  readonly capabilities = META_CAPABILITIES;
  private readonly gate: UsageGate;
  private readonly version: string;

  constructor(opts: MetaAdapterOptions = {}) {
    this.gate = opts.gate ?? new UsageGate();
    this.version = opts.version ?? META_API_VERSION;
  }

  private graph(ctx: BaseContext & { account: { platform_account_id: string } }): MetaGraph {
    return new MetaGraph(ctx, this.gate, accountPath(ctx.account.platform_account_id), this.version);
  }

  // ------------------------------------------------------------ pure

  supports(plan: AdPlan): SupportReport {
    const sup = evaluateSupport(plan, this.capabilities, this.channels);
    const extra = metaPlanIssues(plan);
    return extra.length ? { ...sup, plan_issues: [...sup.plan_issues, ...extra], unsupported: true } : sup;
  }

  describeCost(plan: AdPlan, _resolved?: ResolvedGeo): CostEstimate {
    return evaluateCost(plan, this.capabilities);
  }

  classify(err: unknown): ClassifiedError {
    return classifyUnknown(err);
  }

  requiredSlots(plan: AdPlan): SlotSpecRef[] { return metaRequiredSlots(plan); }

  // ------------------------------------------------------------ creatives (inert objects, never attached to an ad)

  uploadCreative(plan: AdPlan, variant: CreativeVariant, ctx: UploadContext): Promise<UploadedCreative> {
    return uploadMetaCreative(plan, variant, ctx, this.graph(ctx));
  }

  readBackCreative(up: UploadedCreative, ctx: ReadContext): Promise<StoredCreative> {
    return readBackMetaCreative(up, ctx, this.graph(ctx));
  }

  // ------------------------------------------------------------ reads

  async resolve(geo: AdPlan['geo'], ctx: ResolveContext): Promise<ResolvedGeo> {
    return resolveGeo(geo, ctx, this.graph(ctx));
  }

  async validate(plan: AdPlan, resolved: ResolvedGeo, _ctx: ValidateContext): Promise<ValidationReport> {
    const rep = validateLocal(plan, resolved, this.capabilities, this.channels, 'not_available'); // Meta has no validate-only mode
    for (const i of metaPlanIssues(plan)) rep.issues.push({ code: i.code, severity: 'error', message: i.message });
    return { ...rep, ok: !rep.issues.some((i) => i.severity === 'error') };
  }

  async findByName(plan: AdPlan, ctx: ReadContext): Promise<CreatedAd[]> {
    const found = await this.lookup(plan, ctx, this.graph(ctx), 'find_by_name');
    const cost = this.describeCost(plan);
    const units = planFanOut(plan, this.capabilities);
    return [...found.entries()].filter(([, f]) => f.campaign).map(([unitKey, f]) => this.toCreated(plan, unitKey, f, units, cost, false, ctx.account.platform_account_id));
  }

  async readBack(ad: CreatedAd, ctx: ReadContext): Promise<StoredGeo> {
    const g = this.graph(ctx);
    const adset = ad.refs.find((r) => r.ref_type === 'group');
    if (!adset) throw new AdsError('permanent', 'this unit has no ad set to read', { platform: PLATFORM });
    const campaign = await g.send<Json>({ method: 'GET', path: objectPath(ad.root.platform_id), query: { fields: 'id,name,status,effective_status,special_ad_categories' } }, { ctx, op: 'read_back', plan_id: ad.plan_id });
    const set = await g.send<Json>({ method: 'GET', path: objectPath(adset.platform_id), query: { fields: 'id,name,status,effective_status,targeting,daily_budget,lifetime_budget' } }, { ctx, op: 'read_back', plan_id: ad.plan_id });
    // shortcut: ads under the ad set are not read yet (this slice makes none); read them when creative methods land.
    const t = parseStoredTargeting(set.targeting);
    const cats = (Array.isArray(campaign.special_ad_categories) ? (campaign.special_ad_categories as string[]) : []).filter((c) => c !== 'NONE').map((c) => META_TO_SPECIAL_CATEGORY[c] ?? c.toLowerCase());
    const budget = Number(set.daily_budget ?? set.lifetime_budget);
    return {
      platform: PLATFORM, unit_key: ad.unit_key, rules: t.rules, audience_presence: t.presence, special_ad_categories: cats,
      statuses: [
        { ref_type: 'campaign', platform_id: ad.root.platform_id, status: toStatus(campaign.status) },
        { ref_type: 'group', platform_id: adset.platform_id, status: toStatus(set.status) },
      ],
      ...(Number.isFinite(budget) ? { budget_cents: budget } : {}),
    };
  }

  // ------------------------------------------------------------ writes (PAUSED)

  async create(plan: AdPlan, resolved: ResolvedGeo, ctx: CreateContext): Promise<CreatedAd[]> {
    this.assertSafe(plan, resolved, ctx);
    const cost = this.describeCost(plan, resolved);
    if (cost.worst_case_total_cents > plan.max_total_cents) {
      throw new AdsError('refused', `worst-case spend ${cost.worst_case_total_cents} cents is above max_total_cents ${plan.max_total_cents}`, { platform: PLATFORM, code: 'over_max_total' });
    }
    const g = this.graph(ctx);
    const acct = accountPath(ctx.account.platform_account_id);
    const units = planFanOut(plan, this.capabilities);
    const made: CreatedAd[] = [];
    const refs: PlatformRef[] = [];
    const newRef = async (type: 'campaign' | 'group', id: string, name: string, unitKey: string): Promise<PlatformRef> => {
      const ref: PlatformRef = { platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: type, platform_id: id, name, status: 'paused', unit_key: unitKey };
      refs.push(ref);
      await ctx.onRef(ref); // at once, so a crash leaves a row
      return ref;
    };
    try {
      const existing = await this.lookup(plan, ctx, g, 'create');
      for (const u of units) {
        const cu = cost.units.find((c) => c.unit_key === u.unit_key)!;
        const name = buildAdName(plan, u.unit_key, NAME_MAX);
        const found: Found = { ...(existing.get(u.unit_key) ?? {}) };
        let fresh = false;
        for (const o of [found.campaign, found.adset]) {
          if (o && o.status !== 'PAUSED') throw new AdsError('refused', `existing object ${o.id} for unit ${u.unit_key} is ${o.status}, not PAUSED`, { platform: PLATFORM, code: 'existing_not_paused' });
        }
        if (!found.campaign) {
          const res = await g.send<Json>({ method: 'POST', path: `${acct}/campaigns`, form: this.campaignForm(plan, name) }, { ctx, op: 'create', plan_id: plan.id });
          found.campaign = { id: this.newId(res), name, status: 'PAUSED' };
          fresh = true;
          await newRef('campaign', found.campaign.id, name, u.unit_key);
        }
        if (!found.adset) {
          const res = await g.send<Json>({ method: 'POST', path: `${acct}/adsets`, form: this.adSetForm(plan, u, resolved, name, found.campaign.id, cu.budget_cents) }, { ctx, op: 'create', plan_id: plan.id });
          found.adset = { id: this.newId(res), name, status: 'PAUSED', budget: cu.budget_cents };
          fresh = true;
          await newRef('group', found.adset.id, name, u.unit_key);
        }
        made.push(this.toCreated(plan, u.unit_key, found, units, cost, fresh, ctx.account.platform_account_id));
      }
    } catch (e) {
      const err = asError(e);
      throw refs.length ? new AdsPartialCreateError(err, made, refs) : err;
    }
    return made;
  }

  async replaceGeo(ad: CreatedAd, plan: AdPlan, resolved: ResolvedGeo, ctx: ReplaceContext): Promise<void> {
    this.assertSafe(plan, resolved, ctx);
    const unit = planFanOut(plan, this.capabilities).find((u) => u.unit_key === ad.unit_key);
    const adset = ad.refs.find((r) => r.ref_type === 'group');
    if (!unit || !adset) throw new AdsError('refused', `unit ${ad.unit_key} does not exist in this plan`, { platform: PLATFORM, code: 'unknown_unit' });
    const g = this.graph(ctx);
    const now = await g.send<Json>({ method: 'GET', path: objectPath(adset.platform_id), query: { fields: 'status' } }, { ctx, op: 'replace_geo', plan_id: plan.id });
    if (now.status !== 'PAUSED') throw new AdsError('refused', `ad set ${adset.platform_id} is ${String(now.status)}; geo is only replaced while PAUSED`, { platform: PLATFORM, code: 'not_paused' });
    // Only targeting changes; status and budget are not sent. Meta allows one edit per object per 30 s.
    await g.send({ method: 'POST', path: objectPath(adset.platform_id), form: { targeting: JSON.stringify(this.targeting(plan, unit, resolved)) } }, { ctx, op: 'replace_geo', plan_id: plan.id });
  }

  async activate(ad: CreatedAd, ctx: ActivateContext): Promise<void> {
    if (!ctx.goLiveAuditId) throw new AdsError('refused', 'activate needs a go-live audit id', { platform: PLATFORM, code: 'no_audit' });
    const g = this.graph(ctx);
    const adset = ad.refs.find((r) => r.ref_type === 'group');
    if (!adset) throw new AdsError('refused', 'this unit has no ad set', { platform: PLATFORM });
    // Ad set first, campaign last: nothing can deliver until the campaign flips.
    await g.send({ method: 'POST', path: objectPath(adset.platform_id), form: { status: 'ACTIVE' } }, { ctx, op: 'activate', plan_id: ad.plan_id });
    await g.send({ method: 'POST', path: objectPath(ad.root.platform_id), form: { status: 'ACTIVE' } }, { ctx, op: 'activate', plan_id: ad.plan_id });
  }

  // ------------------------------------------------------------ kill path: no guard, no gate, no throttle

  async pause(refs: PlatformRef[], ctx: KillContext): Promise<PauseResult> {
    const g = this.graph(ctx);
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const unique = [...new Map(refs.map((r) => [r.platform_id, r])).values()];
    for (const batch of chunks(unique, 4)) {
      await Promise.all(batch.map(async (ref) => {
        try {
          const cur = await g.send<Json>({ method: 'GET', path: objectPath(ref.platform_id), query: { fields: 'status' } });
          if (cur.status !== 'ACTIVE') { res.already_paused += 1; return; }
          await g.send({ method: 'POST', path: objectPath(ref.platform_id), form: { status: 'PAUSED' } });
          res.paused.push({ ...ref, status: 'paused' });
        } catch (e) {
          res.failed.push({ platform_id: ref.platform_id, error: this.classify(e) });
        }
      }));
    }
    return res;
  }

  async pauseAll(ctx: KillContext): Promise<PauseResult> {
    const g = this.graph(ctx);
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    let active: ActiveObject[];
    try { active = await this.listActive(ctx); } catch (e) {
      throw asError(e); // nothing could be listed: the caller must see this, not an empty success
    }
    for (const batch of chunks(active, 4)) {
      await Promise.all(batch.map(async (a) => {
        try {
          await g.send({ method: 'POST', path: objectPath(a.platform_id), form: { status: 'PAUSED' } }); // campaign level: Meta cascades
          res.paused.push({ platform: PLATFORM, account_id: a.account_id, ref_type: a.ref_type, platform_id: a.platform_id, name: a.name, status: 'paused', unit_key: parseAdName(a.name)?.unit_key ?? '' });
          if (a.plan_short_id === null) res.foreign_paused.push(a);
        } catch (e) {
          res.failed.push({ platform_id: a.platform_id, error: this.classify(e) });
        }
      }));
    }
    return res;
  }

  async listActive(ctx: KillContext): Promise<ActiveObject[]> {
    const g = this.graph(ctx);
    // No server-side status filter: effective_status can hide an ACTIVE campaign that is WITH_ISSUES. Read all, keep status ACTIVE.
    const rows = await this.pages(g, `${accountPath(ctx.account.platform_account_id)}/campaigns`, { fields: 'id,name,status,effective_status' });
    return rows
      .filter((c) => c.status === 'ACTIVE')
      .map((c) => ({ platform: PLATFORM, account_id: ctx.account.platform_account_id, platform_id: String(c.id), ref_type: 'campaign' as const, name: String(c.name ?? ''), plan_short_id: parseAdName(String(c.name ?? ''))?.plan_short_id ?? null }));
  }

  // ------------------------------------------------------------ helpers

  private assertSafe(plan: AdPlan, resolved: ResolvedGeo, ctx: GuardedContext): void {
    assertCreatable(plan, resolved, this.capabilities, this.channels);
    assertLane(plan, ctx.account);
    const extra = metaPlanIssues(plan);
    if (extra.length) throw new AdsError('refused', `plan cannot be made on Meta: ${extra.map((i) => i.message).join('; ')}`, { platform: PLATFORM, code: extra[0].code });
  }

  private newId(res: Json): string {
    // A 200 without an id means we cannot tell what was made: never retry blind.
    if (typeof res.id !== 'string' || !/^\d+$/.test(res.id)) throw new AdsError('unknown', 'Meta answered a create without an object id', { platform: PLATFORM });
    return res.id;
  }

  private campaignForm(plan: AdPlan, name: string): Record<string, string> {
    const cats = plan.special_ad_categories.map((c) => SPECIAL_CATEGORY_TO_META[c]);
    const countries = [...new Set(plan.geo.rules.map((r) => (r.kind === 'country' ? r.country.iso2 : r.kind === 'region' ? r.region.country : r.kind === 'city' ? r.city.country : r.kind === 'postal_list' ? r.postal_list.country : 'US')))];
    return {
      name,
      objective: OBJECTIVES.traffic.objective,
      status: 'PAUSED',
      buying_type: 'AUCTION',
      special_ad_categories: JSON.stringify(cats), // required on every campaign, [] when none
      ...(cats.length ? { special_ad_category_country: JSON.stringify(countries) } : {}),
      is_adset_budget_sharing_enabled: '0',
    };
  }

  private targeting(plan: AdPlan, unit: FanOutUnit, resolved: ResolvedGeo): Json {
    const names: PlacementName[] = (plan.placements?.length ? (plan.placements as PlacementName[]) : plan.channels.flatMap((c) => DEFAULT_PLACEMENTS[c as keyof typeof DEFAULT_PLACEMENTS] ?? []));
    const out: Json = { ...buildGeoSpec(unit.rules.map((r) => r.id), resolved), publisher_platforms: [...new Set(names.map((n) => PLACEMENTS[n].platform))] };
    for (const n of names) {
      const p = PLACEMENTS[n];
      out[p.field] = [...new Set([...(out[p.field] ?? []), p.value])];
    }
    out.targeting_automation = { advantage_audience: 0 }; // explicit, required since v23.0; location is never expanded either way
    return out;
  }

  private adSetForm(plan: AdPlan, unit: FanOutUnit, resolved: ResolvedGeo, name: string, campaignId: string, budgetCents: number): Record<string, string> {
    const o = OBJECTIVES.traffic;
    return {
      name,
      campaign_id: campaignId,
      status: 'PAUSED',
      billing_event: o.billing_event,
      optimization_goal: o.optimization_goal,
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      [plan.budget.kind === 'daily' ? 'daily_budget' : 'lifetime_budget']: String(budgetCents),
      start_time: plan.schedule.start_at,
      end_time: plan.schedule.end_at, // a hard stop at the platform, for both budget kinds
      targeting: JSON.stringify(this.targeting(plan, unit, resolved)),
    };
  }

  /** GET with Meta's cursor paging (never follows paging.next: that URL carries a token). */
  private async pages(g: MetaGraph, path: string, query: Record<string, string>, guarded?: Parameters<MetaGraph['send']>[1]): Promise<Json[]> {
    const rows: Json[] = [];
    let after: string | undefined;
    // shortcut: 100 pages x 100 rows; a larger account needs a different strategy.
    for (let i = 0; i < 100; i++) {
      const res = await g.send<Json>({ method: 'GET', path, query: { ...query, limit: '100', ...(after ? { after } : {}) } }, guarded);
      rows.push(...(Array.isArray(res.data) ? res.data : []));
      after = res.paging?.next ? res.paging?.cursors?.after : undefined;
      if (!after) return rows;
    }
    throw new AdsError('transient', 'too many pages of campaigns', { platform: PLATFORM });
  }

  /** Objects this plan already made, by name tag. Meta has no idempotency key, so replay and orphan search are by name. */
  private async lookup(plan: AdPlan, ctx: GuardedContext, g: MetaGraph, op: CallOp): Promise<Map<string, Found>> {
    const acct = accountPath(ctx.account.platform_account_id);
    const guarded = { ctx, op, plan_id: plan.id };
    const rows = await this.pages(g, `${acct}/campaigns`, {
      fields: 'id,name,status',
      // UNVERIFIED that Meta honours a name filter here; the result is re-checked by name below either way.
      filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: `[fr:${planShortId(plan.id)}:` }]),
    }, guarded);
    const out = new Map<string, Found>();
    for (const c of rows) {
      const name = String(c.name ?? '');
      if (!nameBelongsToPlan(name, plan)) continue;
      const unit = parseAdName(name)!.unit_key;
      if (out.get(unit)?.campaign) throw new AdsError('refused', `more than one campaign carries the tag for unit ${unit}; resolve by hand`, { platform: PLATFORM, code: 'duplicate_objects' });
      const sets = (await this.pages(g, `${objectPath(String(c.id))}/adsets`, { fields: 'id,name,status,daily_budget,lifetime_budget' }, guarded)).filter((s) => nameBelongsToPlan(String(s.name ?? ''), plan));
      if (sets.length > 1) throw new AdsError('refused', `more than one ad set carries the tag for unit ${unit}; resolve by hand`, { platform: PLATFORM, code: 'duplicate_objects' });
      const s = sets[0];
      out.set(unit, {
        campaign: { id: String(c.id), name, status: String(c.status) },
        ...(s ? { adset: { id: String(s.id), name: String(s.name), status: String(s.status), budget: Number(s.daily_budget ?? s.lifetime_budget) } } : {}),
      });
    }
    return out;
  }

  private toCreated(plan: AdPlan, unitKey: string, f: Found, units: FanOutUnit[], cost: CostEstimate, fresh: boolean, accountId: string): CreatedAd {
    const mk = (type: 'campaign' | 'group', o: { id: string; name: string; status: string }): PlatformRef => ({ platform: PLATFORM, account_id: accountId, ref_type: type, platform_id: o.id, name: o.name, status: toStatus(o.status), unit_key: unitKey });
    const refs = [...(f.campaign ? [mk('campaign', f.campaign)] : []), ...(f.adset ? [mk('group', f.adset)] : [])];
    const cu = cost.units.find((c) => c.unit_key === unitKey);
    return {
      plan_id: plan.id, platform: PLATFORM, unit_key: unitKey, name: f.campaign?.name ?? f.adset?.name ?? '',
      root: refs[0], refs,
      geo_rule_ids: (units.find((u) => u.unit_key === unitKey)?.rules ?? []).map((r) => r.id),
      budget_cents: f.adset?.budget !== undefined && Number.isFinite(f.adset.budget) ? f.adset.budget : cu?.budget_cents ?? 0,
      status: 'paused', // by type; findByName() may return objects someone activated: look at refs[].status
      newly_created: fresh,
    };
  }
}
