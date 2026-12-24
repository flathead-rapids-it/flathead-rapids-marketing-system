/**
 * TikTok Ads adapter (B3). Tree: advertiser -> Smart+ campaign -> Smart+ ad group (carries budget, schedule, location_ids).
 * No ad level in this slice, so nothing here can deliver even if an object were switched on.
 *
 * READ THIS FIRST: the TikTok doc pages could not be read (they render in a browser only) and the sandbox is gone (SECONDARY,
 * 2026-12-01). Every path, field name, enum and error code below is from memory of the public v1.3 docs plus the research
 * notes. Each is UNVERIFIED and listed in ads-tiktok-handover.md. Nothing here has met the real API. Facts that ARE sourced:
 *  - Marketing API v1.3, base https://business-api.tiktok.com/open_api/v1.3/ (research, official snippet).
 *  - From 2027-01-01 legacy /campaign/create/, /adgroup/create/, /ad/create/ stop making Sales, App and Lead Gen campaigns;
 *    use /smart_plus/adgroup/create/, which takes a request_id (official snippet). request_id is the platform idempotency key.
 *  - location_ids on the ad group, max 3,000, from /tool/targeting/search/ or /tool/region/ (official snippet).
 *  - ZIP codes: geo_id from /tool/targeting/search/ with geo_type ZIP_CODE (official snippet).
 * Review 1.7: DMA, city, radius, exclusion and language are "unknown", so they are 'unsupported until verified'.
 */
import {
  AdsError, AdsPartialCreateError, assertCreatable, assertLane, buildAdName, classifyUnknown, evaluateCost, evaluateSupport,
  finishResolved, geoHash, nameBelongsToPlan, parseAdName, validateLocal,
} from '@frys/ads-core';
import type {
  ActiveObject, ActivateContext, AdapterCapabilities, AdPlan, AdsAdapter, BaseContext, CallOp, ClassifiedError, CostEstimate, CreateContext, CreatedAd,
  CreativeVariant, GeoRule, GeoTargeting, GuardedContext, KillContext, ObjectStatus, PauseResult, PlatformRef, ReadContext, ReplaceContext,
  ResolvedGeo, ResolvedPlace, ResolvedRule, SlotSpecRef, StoredCreative, StoredGeo, SupportReport, UploadContext, UploadedCreative, ValidationReport,
} from '@frys/ads-core';
import { TikTokClient } from './http.js';
import type { TikTokClientOptions, TikTokRequest } from './http.js';
import { readBackTikTokCreative, tiktokRequiredSlots, uploadTikTokCreative } from './creative.js';
import type { TikTokCreativeEnv } from './creative.js';

const PLATFORM = 'tiktok_ads' as const;
const NAME_MAX = 100; // UNVERIFIED: TikTok's real name limit is larger; the tag must stay whole either way
const MAX_PAGES = 25; // shortcut: lists stop after 25 pages of 1000; raise if an advertiser holds more campaigns
const STATUS_CHUNK = 20; // UNVERIFIED: ids per status-update call; small on purpose

/** Every endpoint path in one place, so the first real call only has to fix this table. All UNVERIFIED. */
const PATHS = {
  campaignCreate: 'smart_plus/campaign/create/',
  adgroupCreate: 'smart_plus/adgroup/create/',
  adgroupUpdate: 'smart_plus/adgroup/update/',
  adgroupGet: 'smart_plus/adgroup/get/',
  campaignGet: 'campaign/get/', // classic read: used on the kill path too, so a legacy campaign is seen as well
  campaignStatus: 'campaign/status/update/',
  adgroupStatus: 'smart_plus/adgroup/status/update/',
  region: 'tool/region/',
  search: 'tool/targeting/search/',
} as const;

const OBJECTIVES: Record<string, string> = { traffic: 'TRAFFIC', reach: 'REACH', video_views: 'VIDEO_VIEWS' }; // UNVERIFIED enums
const PLACEMENTS = ['PLACEMENT_TIKTOK'] as const; // UNVERIFIED enum
const NOT_VERIFIED = 'TikTok geo support for this is not verified; a person must read the live Audience targeting page first (review 1.7)';

export function tiktokCapabilities(): AdapterCapabilities {
  const un = { include: 'unsupported', exclude: 'unsupported', reason: NOT_VERIFIED } as const;
  return {
    geo: {
      country: { include: 'exact', exclude: 'unsupported', reason: 'exclusion is not verified on TikTok' },
      region: { include: 'exact', exclude: 'unsupported', reason: 'exclusion is not verified on TikTok' },
      dma: un,
      city: un,
      postal_list: { include: 'approximated', exclude: 'unsupported', reason: 'ZIP geo_id lookup is known only from search snippets; a person must approve the resolved ZIPs' },
      radius: { include: 'unsupported', exclude: 'unsupported', reason: 'TikTok radius targeting is not verified' },
    },
    radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: false },
    max_rules: 50,
    max_postal_codes_per_rule: 100, // one lookup call per code; keeps resolve small
    max_fan_out: 1,
    audience_presence: {
      people_in_area: { fidelity: 'approximated', reason: 'TikTok does not state whether location targeting uses home or current location (UNVERIFIED)' },
      people_in_or_interested: { fidelity: 'unsupported', reason: 'no "or interested" mode is known on TikTok' },
    },
    languages: { fidelity: 'unsupported', reason: 'TikTok language targeting is not verified' },
    platform_dry_run: false,
    native_idempotency: true, // Smart+ request_id
    // min_budget_cents stays undefined: the minimum to save a campaign is UNVERIFIED (review 1.18 / 10).
    daily_overspend_factor: 1.25, // UNVERIFIED assumption: a daily budget may be exceeded by up to a quarter on one day
    placements: PLACEMENTS,
  };
}

/** Rows as the fixture and (we assume) the real API shape them. */
interface Row { [k: string]: any } // eslint-disable-line @typescript-eslint/no-explicit-any

const norm = (s: string): string => s.trim().toLowerCase();
const firstSegment = (s: string): string => norm(s.split(',')[0] ?? '');
const listOf = (j: any): Row[] => (Array.isArray(j?.data?.list) ? j.data.list : []); // eslint-disable-line @typescript-eslint/no-explicit-any
const toAdsError = (e: unknown): AdsError => (e instanceof AdsError ? e : new AdsError('unknown', e instanceof Error ? e.message : String(e), { platform: PLATFORM }));

/** TikTok takes 'YYYY-MM-DD HH:MM:SS' in UTC (UNVERIFIED). */
export const tiktokTime = (iso: string): string => new Date(iso).toISOString().replace('T', ' ').slice(0, 19);

/** request_id: a decimal number from 15 hex digits of the executor's idempotency key. Same plan, version, geo and unit give the same id. */
export function requestId(idempotencyKey: string): string {
  return BigInt(`0x${idempotencyKey.slice(0, 15)}`).toString(10);
}

function statusOf(operationStatus: unknown): ObjectStatus {
  if (operationStatus === 'DISABLE') return 'paused';
  if (operationStatus === 'ENABLE') return 'active';
  return 'unknown'; // DELETE and anything new: not proven paused
}

const locationIds = (row: Row | undefined): string[] => {
  const ids = row?.targeting_spec?.location_ids ?? row?.location_ids;
  return Array.isArray(ids) ? ids.map(String) : [];
};

export class TikTokAdsAdapter implements AdsAdapter {
  readonly platform = PLATFORM;
  readonly pausableTypes = ['campaign', 'group'] as const;
  readonly channels = ['tiktok'] as const;
  readonly capabilities: AdapterCapabilities = tiktokCapabilities();
  private readonly client: TikTokClient;

  constructor(opts: TikTokClientOptions = {}) {
    this.client = new TikTokClient(opts);
  }

  // ------------------------------------------------------------------ plumbing

  private async req(ctx: BaseContext, op: CallOp | null, plan_id: string | undefined, r: TikTokRequest): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (op) await (ctx as GuardedContext).guard({ op, platform: PLATFORM, plan_id });
    return this.client.call(ctx, r, { limited: op !== null });
  }

  private adv = (ctx: { account: { platform_account_id: string } }): string => ctx.account.platform_account_id;

  private ref(ctx: { account: { platform_account_id: string } }, type: PlatformRef['ref_type'], id: string, name: string, status: ObjectStatus, unit = 'u0'): PlatformRef {
    return { platform: PLATFORM, account_id: this.adv(ctx), ref_type: type, platform_id: id, name, status, unit_key: unit };
  }

  private get(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id: string | undefined, path: string, query: Record<string, unknown>): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return this.req(ctx, op, plan_id, { method: 'GET', path, query: { advertiser_id: this.adv(ctx), ...query } });
  }

  private post(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id: string | undefined, path: string, json: Record<string, unknown>): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return this.req(ctx, op, plan_id, { method: 'POST', path, json: { advertiser_id: this.adv(ctx), ...json } });
  }

  /** Every page of a list endpoint. */
  private async pages(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id: string | undefined, path: string, filtering?: Record<string, unknown>): Promise<Row[]> {
    const out: Row[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const j = await this.get(ctx, op, plan_id, path, { page, page_size: 1000, ...(filtering ? { filtering } : {}) });
      out.push(...listOf(j));
      if (page >= Number(j?.data?.page_info?.total_page ?? 1)) return out;
    }
    throw new AdsError('permanent', `${path}: more than ${MAX_PAGES} pages; refusing to guess`, { platform: PLATFORM, code: 'too_many_pages' });
  }

  // ------------------------------------------------------------------ creatives (library videos, never attached to an ad)

  requiredSlots(plan: AdPlan): SlotSpecRef[] { return tiktokRequiredSlots(plan); }

  uploadCreative(plan: AdPlan, variant: CreativeVariant, ctx: UploadContext): Promise<UploadedCreative> {
    return uploadTikTokCreative(plan, variant, ctx, this.creativeEnv(ctx));
  }

  readBackCreative(up: UploadedCreative, ctx: ReadContext): Promise<StoredCreative> {
    return readBackTikTokCreative(up, ctx, this.creativeEnv(ctx));
  }

  private creativeEnv(ctx: BaseContext): TikTokCreativeEnv {
    return { call: (op, planId, r) => this.req(ctx, op, planId, r), advertiser: this.adv };
  }

  // ------------------------------------------------------------------ supports / cost / validate

  supports(plan: AdPlan): SupportReport {
    const base = evaluateSupport(plan, this.capabilities, this.channels);
    const issues = [...base.plan_issues, ...this.planIssues(plan)];
    return { ...base, plan_issues: issues, unsupported: base.unsupported || issues.length > base.plan_issues.length };
  }

  /** Plan-level things this adapter cannot express. Pure. */
  private planIssues(plan: AdPlan): Array<{ code: string; message: string }> {
    const out: Array<{ code: string; message: string }> = [];
    if (!OBJECTIVES[plan.objective_type]) out.push({ code: 'bad_objective', message: `objective "${plan.objective_type}" is not mapped to a TikTok objective (${Object.keys(OBJECTIVES).join(', ')})` });
    if (plan.special_ad_categories.length > 0) out.push({ code: 'special_ad_category_unsupported', message: 'the TikTok adapter has no special ad category field yet; such plans are refused' });
    if (plan.schedule.dayparts?.length) out.push({ code: 'dayparts_unsupported', message: 'dayparts are not built for TikTok; they would be dropped silently' });
    return out;
  }

  describeCost(plan: AdPlan, _resolved?: ResolvedGeo): CostEstimate {
    return evaluateCost(plan, this.capabilities);
  }

  async validate(plan: AdPlan, resolved: ResolvedGeo, _ctx: GuardedContext): Promise<ValidationReport> {
    const rep = validateLocal(plan, resolved, this.capabilities, this.channels, 'not_available');
    const issues = [...rep.issues];
    for (const i of this.planIssues(plan)) issues.push({ code: i.code, severity: 'error', message: i.message });
    return { ok: !issues.some((i) => i.severity === 'error'), issues, platform_dry_run: 'not_available' };
  }

  // ------------------------------------------------------------------ resolve

  async resolve(geo: GeoTargeting, ctx: GuardedContext): Promise<ResolvedGeo> {
    let regions: Row[] | undefined;
    const regionRows = async (): Promise<Row[]> => {
      if (!regions) {
        const j = await this.get(ctx, 'resolve', undefined, PATHS.region, { placements: [...PLACEMENTS], level_range: 'TO_PROVINCE' });
        const found: Row[] = Array.isArray(j?.data?.region_info) ? j.data.region_info : [];
        regions = found;
        return found;
      }
      return regions;
    };
    const zipCache = new Map<string, Row[]>();
    const zipRows = async (country: string, code: string): Promise<Row[]> => {
      const k = `${country}|${code}`;
      const hit = zipCache.get(k);
      if (hit) return hit;
      const j = await this.get(ctx, 'resolve', undefined, PATHS.search, { placements: [...PLACEMENTS], scene: 'GEO', keywords: code, geo_types: ['ZIP_CODE'], country_code: country });
      const rows: Row[] = Array.isArray(j?.data?.location_list) ? j.data.location_list : [];
      zipCache.set(k, rows);
      return rows;
    };

    const rules: ResolvedRule[] = [];
    for (const r of geo.rules) rules.push(await this.resolveRule(r, regionRows, zipRows));
    const pv = this.capabilities.audience_presence[geo.audience_presence];
    return finishResolved({
      platform: PLATFORM,
      geo_hash: geoHash(geo),
      rules,
      audience_presence: { value: geo.audience_presence, fidelity: pv.fidelity },
      // Languages are unsupported here: left out, so supports() reports it and create() refuses.
      resolved_at: ctx.now().toISOString(),
    });
  }

  private async resolveRule(r: GeoRule, regionRows: () => Promise<Row[]>, zipRows: (country: string, code: string) => Promise<Row[]>): Promise<ResolvedRule> {
    const unsupported = (why: string): ResolvedRule => ({ rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'unsupported', places: [], note: why });
    const unresolved = (why: string): ResolvedRule => ({ rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'unresolved', places: [], note: why });
    const k = this.capabilities.geo[r.kind];
    if ((r.mode === 'include' ? k.include : k.exclude) === 'unsupported') return unsupported(k.reason ?? NOT_VERIFIED);
    // Zero or several candidates is "unresolved", never a guess: a wrong place changes who sees the ad.
    const one = (c: Row[], what: string): Row | string => (c.length === 1 ? c[0] : c.length === 0 ? `no TikTok place found for ${what}` : `${c.length} TikTok places match ${what}; refusing to pick`);
    const place = (row: Row, idField: string, type: string): ResolvedPlace => ({ platform_id: String(row[idField]), platform_type: String(row.level ?? row.geo_type ?? type), platform_label: String(row.name) });
    const hasId = (row: Row, f: string): boolean => (typeof row[f] === 'string' || typeof row[f] === 'number') && String(row[f]) !== '' && typeof row.name === 'string';

    switch (r.kind) {
      case 'country': {
        const c = (await regionRows()).filter((x) => x.level === 'COUNTRY' && hasId(x, 'location_id') && x.region_code === r.country.iso2);
        const p = one(c, r.country.iso2);
        return typeof p === 'string' ? unresolved(p) : { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'exact', places: [place(p, 'location_id', 'COUNTRY')] };
      }
      case 'region': {
        const rows = await regionRows();
        const countries = rows.filter((x) => x.level === 'COUNTRY' && x.region_code === r.region.country && hasId(x, 'location_id'));
        if (countries.length !== 1) return unresolved(`country ${r.region.country} not found exactly once on TikTok`);
        const want = firstSegment(r.label);
        const c = rows.filter((x) => x.level === 'PROVINCE_STATE' && String(x.parent_id) === String(countries[0].location_id) && hasId(x, 'location_id') && norm(x.name) === want);
        const p = one(c, r.label);
        return typeof p === 'string' ? unresolved(p) : { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'exact', places: [place(p, 'location_id', 'PROVINCE_STATE')] };
      }
      case 'postal_list': {
        const places: ResolvedPlace[] = [];
        const bad: string[] = [];
        for (const code of r.postal_list.codes) {
          const c = (await zipRows(r.postal_list.country, code)).filter((x) => x.geo_type === 'ZIP_CODE' && hasId(x, 'geo_id') && firstSegment(x.name) === norm(code));
          if (c.length === 1) places.push(place(c[0], 'geo_id', 'ZIP_CODE')); else bad.push(code);
        }
        // A partly found list would be narrower than approved: all or nothing.
        return bad.length ? unresolved(`postal codes not found or ambiguous: ${bad.join(', ')}`) : { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'approximated', places, note: 'ZIP geo_id lookup is UNVERIFIED' };
      }
      default:
        return unsupported(NOT_VERIFIED);
    }
  }

  // ------------------------------------------------------------------ create

  /** The location ids one ad group must hold. Pure. Includes only: exclusion is unsupported. */
  private wantedIds(plan: AdPlan, resolved: ResolvedGeo): string[] {
    const byId = new Map(resolved.rules.map((r) => [r.rule_id, r]));
    const ids = new Set<string>();
    for (const rule of plan.geo.rules) for (const p of byId.get(rule.id)?.places ?? []) ids.add(p.platform_id);
    return [...ids];
  }

  private preflight(plan: AdPlan, resolved: ResolvedGeo, ctx: GuardedContext): void {
    assertCreatable(plan, resolved, this.capabilities, this.channels);
    assertLane(plan, ctx.account);
    const refuse = (m: string, code: string) => { throw new AdsError('refused', m, { platform: PLATFORM, code }); };
    const issues = this.planIssues(plan);
    if (issues.length) refuse(issues.map((i) => i.message).join('; '), issues[0].code);
    if ((plan.geo.languages?.length ?? 0) > 0) refuse('TikTok language targeting is not verified; remove languages from the plan', 'language_unsupported');
    if (this.wantedIds(plan, resolved).length === 0) refuse('no location to target', 'no_location');
    if (this.wantedIds(plan, resolved).length > 3000) refuse('TikTok takes at most 3,000 location_ids', 'too_many_locations');
    const cost = this.describeCost(plan, resolved);
    if (cost.worst_case_total_cents > plan.max_total_cents) refuse(`worst case ${cost.worst_case_total_cents} cents is over max_total_cents ${plan.max_total_cents}`, 'over_cap');
  }

  private idOf(j: any, field: string, what: string): string { // eslint-disable-line @typescript-eslint/no-explicit-any
    const id = j?.data?.[field];
    if ((typeof id !== 'string' && typeof id !== 'number') || String(id) === '') throw new AdsError('unknown', `TikTok created a ${what} but the answer had no id; look it up by name`, { platform: PLATFORM, code: 'no_id' });
    return String(id);
  }

  async create(plan: AdPlan, resolved: ResolvedGeo, ctx: CreateContext): Promise<CreatedAd[]> {
    this.preflight(plan, resolved, ctx);
    const refs: PlatformRef[] = [];
    const name = buildAdName(plan, 'u0', NAME_MAX);
    const cost = this.describeCost(plan, resolved);
    const budgetCents = cost.units[0].budget_cents;
    const want = this.wantedIds(plan, resolved);
    let created = false;
    try {
      // Replay: reuse what an earlier try already made (matched by the name tag), make only what is missing.
      const existing = (await this.campaigns(ctx, 'create', plan.id)).find((c) => nameBelongsToPlan(String(c.campaign_name), plan) && parseAdName(String(c.campaign_name))?.unit_key === 'u0' && c.operation_status !== 'DELETE');
      let campaign: PlatformRef;
      if (existing) {
        campaign = this.ref(ctx, 'campaign', String(existing.campaign_id), String(existing.campaign_name), statusOf(existing.operation_status));
      } else {
        const j = await this.post(ctx, 'create', plan.id, PATHS.campaignCreate, {
          request_id: requestId(ctx.idempotencyKey('u0.campaign')), campaign_name: name, objective_type: OBJECTIVES[plan.objective_type],
          budget_mode: 'BUDGET_MODE_INFINITE', operation_status: 'DISABLE',
        });
        campaign = this.ref(ctx, 'campaign', this.idOf(j, 'campaign_id', 'campaign'), name, 'paused');
        refs.push(campaign); created = true;
        await ctx.onRef(campaign);
      }
      let group: PlatformRef | undefined;
      let groupRow: Row | undefined;
      if (existing) {
        groupRow = (await this.pages(ctx, 'create', plan.id, PATHS.adgroupGet, { campaign_ids: [campaign.platform_id] })).find((g) => g.operation_status !== 'DELETE');
        if (groupRow) group = this.ref(ctx, 'group', String(groupRow.adgroup_id), String(groupRow.adgroup_name), statusOf(groupRow.operation_status));
      }
      if (!group) {
        const j = await this.post(ctx, 'create', plan.id, PATHS.adgroupCreate, { request_id: requestId(ctx.idempotencyKey('u0.adgroup')), ...this.adgroupBody(plan, name, campaign.platform_id, budgetCents, want) });
        group = this.ref(ctx, 'group', this.idOf(j, 'adgroup_id', 'ad group'), name, 'paused');
        refs.push(group); created = true;
        await ctx.onRef(group);
      } else if (!sameSet(locationIds(groupRow), want)) {
        // An earlier try left the wrong places: set them in one call, stay paused.
        await this.post(ctx, 'create', plan.id, PATHS.adgroupUpdate, { adgroup_id: group.platform_id, targeting_spec: { location_ids: want } });
        created = true;
      }
      return [{
        plan_id: plan.id, platform: PLATFORM, unit_key: 'u0', name, root: campaign, refs: [campaign, group],
        geo_rule_ids: plan.geo.rules.map((r) => r.id), budget_cents: budgetCents, status: 'paused', newly_created: created,
      }];
    } catch (e) {
      const err = toAdsError(e);
      if (refs.length && !(err instanceof AdsPartialCreateError)) throw new AdsPartialCreateError(err, [], refs);
      throw err;
    }
  }

  /** TikTok budgets are in the advertiser's currency units, not cents. Assumes a USD account (UNVERIFIED: not read from the account). */
  private adgroupBody(plan: AdPlan, name: string, campaignId: string, budgetCents: number, ids: string[]): Record<string, unknown> {
    return {
      campaign_id: campaignId, adgroup_name: name, operation_status: 'DISABLE',
      budget_mode: plan.budget.kind === 'daily' ? 'BUDGET_MODE_DAY' : 'BUDGET_MODE_TOTAL', budget: budgetCents / 100,
      schedule_type: 'SCHEDULE_START_END', schedule_start_time: tiktokTime(plan.schedule.start_at), schedule_end_time: tiktokTime(plan.schedule.end_at),
      placement_type: 'PLACEMENT_TYPE_NORMAL', placements: [...(plan.placements?.length ? plan.placements : PLACEMENTS)],
      targeting_spec: { location_ids: ids },
    };
  }

  private campaigns(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id?: string): Promise<Row[]> {
    return this.pages(ctx, op, plan_id, PATHS.campaignGet);
  }

  // ------------------------------------------------------------------ find / read back / replace

  async findByName(plan: AdPlan, ctx: ReadContext): Promise<CreatedAd[]> {
    const camps = (await this.campaigns(ctx, 'find_by_name', plan.id)).filter((c) => nameBelongsToPlan(String(c.campaign_name), plan) && parseAdName(String(c.campaign_name))?.unit_key === 'u0' && c.operation_status !== 'DELETE');
    const out: CreatedAd[] = [];
    const cost = this.describeCost(plan);
    for (const c of camps) {
      const campaign = this.ref(ctx, 'campaign', String(c.campaign_id), String(c.campaign_name), statusOf(c.operation_status));
      const g = (await this.pages(ctx, 'find_by_name', plan.id, PATHS.adgroupGet, { campaign_ids: [campaign.platform_id] })).find((x) => x.operation_status !== 'DELETE');
      const refs = [campaign, ...(g ? [this.ref(ctx, 'group', String(g.adgroup_id), String(g.adgroup_name), statusOf(g.operation_status))] : [])];
      out.push({ plan_id: plan.id, platform: PLATFORM, unit_key: 'u0', name: String(c.campaign_name), root: campaign, refs, geo_rule_ids: plan.geo.rules.map((r) => r.id), budget_cents: cost.units[0].budget_cents, status: 'paused', newly_created: false });
    }
    return out;
  }

  async readBack(ad: CreatedAd, ctx: ReadContext): Promise<StoredGeo> {
    const camp = (await this.pages(ctx, 'read_back', ad.plan_id, PATHS.campaignGet, { campaign_ids: [ad.root.platform_id] })).find((c) => String(c.campaign_id) === ad.root.platform_id);
    const groupId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    const group = groupId ? (await this.pages(ctx, 'read_back', ad.plan_id, PATHS.adgroupGet, { adgroup_ids: [groupId] })).find((g) => String(g.adgroup_id) === groupId) : undefined;
    // A campaign or ad group the platform does not return is 'unknown', never 'paused'.
    const statuses: StoredGeo['statuses'] = [{ ref_type: 'campaign', platform_id: ad.root.platform_id, status: statusOf(camp?.operation_status) }];
    statuses.push({ ref_type: 'group', platform_id: groupId ?? 'missing', status: group ? statusOf(group.operation_status) : 'unknown' });
    return {
      platform: PLATFORM,
      unit_key: ad.unit_key,
      rules: locationIds(group).map((id) => ({ mode: 'include' as const, platform_id: id, platform_type: 'location_id' })),
      statuses,
    };
  }

  async replaceGeo(ad: CreatedAd, plan: AdPlan, resolved: ResolvedGeo, ctx: ReplaceContext): Promise<void> {
    this.preflight(plan, resolved, ctx);
    const groupId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    if (!groupId) throw new AdsError('refused', 'this unit has no ad group to change', { platform: PLATFORM, code: 'no_adgroup' });
    try {
      // One call replaces the whole list (UNVERIFIED that update takes the full list and nothing else changes).
      await this.post(ctx, 'replace_geo', plan.id, PATHS.adgroupUpdate, { adgroup_id: groupId, targeting_spec: { location_ids: this.wantedIds(plan, resolved) } });
    } catch (e) {
      throw toAdsError(e);
    }
  }

  // ------------------------------------------------------------------ activate / kill path

  async activate(ad: CreatedAd, ctx: ActivateContext): Promise<void> {
    if (!ctx.goLiveAuditId) throw new AdsError('refused', 'activate needs the go-live audit id', { platform: PLATFORM, code: 'no_audit_id' });
    const groupId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    if (!groupId) throw new AdsError('refused', 'this unit has no ad group to activate', { platform: PLATFORM, code: 'no_adgroup' });
    // Ad group first, campaign last: the campaign switch is the one that lets delivery start.
    await this.post(ctx, 'activate', ad.plan_id, PATHS.adgroupStatus, { adgroup_ids: [groupId], operation_status: 'ENABLE' });
    await this.post(ctx, 'activate', ad.plan_id, PATHS.campaignStatus, { campaign_ids: [ad.root.platform_id], operation_status: 'ENABLE' });
  }

  async pause(refs: PlatformRef[], ctx: KillContext): Promise<PauseResult> {
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const fail = (id: string, e: unknown) => res.failed.push({ platform_id: id, error: this.classify(e) });
    const kinds = [
      { kind: 'campaign' as const, get: PATHS.campaignGet, set: PATHS.campaignStatus, idField: 'campaign_id', idsKey: 'campaign_ids' },
      { kind: 'group' as const, get: PATHS.adgroupGet, set: PATHS.adgroupStatus, idField: 'adgroup_id', idsKey: 'adgroup_ids' },
    ];
    for (const k of kinds) {
      const mine = refs.filter((r) => r.ref_type === k.kind);
      for (const r of mine.filter((x) => x.account_id !== this.adv(ctx))) fail(r.platform_id, new AdsError('refused', 'ref belongs to another advertiser', { platform: PLATFORM }));
      const ok = mine.filter((x) => x.account_id === this.adv(ctx));
      for (let i = 0; i < ok.length; i += STATUS_CHUNK) {
        const chunk = ok.slice(i, i + STATUS_CHUNK);
        let rows: Row[];
        try { rows = await this.pages(ctx, null, undefined, k.get, { [k.idsKey]: chunk.map((c) => c.platform_id) }); }
        catch (e) { for (const c of chunk) fail(c.platform_id, e); continue; }
        const byId = new Map(rows.map((x) => [String(x[k.idField]), x]));
        const todo: PlatformRef[] = [];
        for (const c of chunk) {
          const row = byId.get(c.platform_id);
          if (!row || row.operation_status === 'DELETE') fail(c.platform_id, new AdsError('permanent', `${k.kind} ${c.platform_id} not found on TikTok`, { platform: PLATFORM, code: 'not_found' }));
          else if (row.operation_status === 'DISABLE') res.already_paused++;
          else todo.push(c);
        }
        if (!todo.length) continue;
        try {
          await this.post(ctx, null, undefined, k.set, { [k.idsKey]: todo.map((c) => c.platform_id), operation_status: 'DISABLE' });
          for (const c of todo) res.paused.push({ ...c, status: 'paused' });
        } catch (e) { for (const c of todo) fail(c.platform_id, e); }
      }
    }
    return res;
  }

  /** Every ENABLEd campaign of the advertiser, ours or not. Pausing a campaign is assumed to stop its ad groups (UNVERIFIED). */
  async listActive(ctx: KillContext): Promise<ActiveObject[]> {
    const rows = await this.campaigns(ctx, null);
    return rows.filter((c) => c.operation_status === 'ENABLE').map((c) => ({
      platform: PLATFORM, account_id: this.adv(ctx), platform_id: String(c.campaign_id), ref_type: 'campaign' as const, name: String(c.campaign_name),
      plan_short_id: parseAdName(String(c.campaign_name))?.plan_short_id ?? null,
    }));
  }

  async pauseAll(ctx: KillContext): Promise<PauseResult> {
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const active = await this.listActive(ctx);
    for (let i = 0; i < active.length; i += STATUS_CHUNK) {
      const chunk = active.slice(i, i + STATUS_CHUNK);
      try {
        await this.post(ctx, null, undefined, PATHS.campaignStatus, { campaign_ids: chunk.map((a) => a.platform_id), operation_status: 'DISABLE' });
        for (const a of chunk) {
          res.paused.push(this.ref(ctx, 'campaign', a.platform_id, a.name, 'paused', parseAdName(a.name)?.unit_key ?? 'ext'));
          if (a.plan_short_id === null) res.foreign_paused.push(a);
        }
      } catch (e) { for (const a of chunk) res.failed.push({ platform_id: a.platform_id, error: this.classify(e) }); }
    }
    return res;
  }

  classify(err: unknown): ClassifiedError {
    return classifyUnknown(err);
  }
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && new Set([...a, ...b]).size === a.length;
}
