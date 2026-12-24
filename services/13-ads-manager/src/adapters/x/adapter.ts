/**
 * X Ads adapter (B4). Tree: account -> campaign -> line item -> targeting criteria (LOCATION, LANGUAGE).
 * Facts and their status (docs.x.com, read 2026-12-24; UNVERIFIED = needs a sandbox call, see ads-B4-handover.md):
 *  - API v12. Sandbox host ads-api-sandbox.x.com; campaigns there never serve.
 *  - Campaign and line item `entity_status` default to ACTIVE, so create sends PAUSED explicitly at both levels.
 *  - Locations: GET targeting_criteria/locations?location_type=COUNTRIES|REGIONS|METROS|CITIES|POSTAL_CODES.
 *  - Criteria: POST batch/accounts/:id/targeting_criteria, up to 500, "fail or succeed together", Create and Delete mix.
 *  - Exclusion: operator_type=NE exists for criteria; its use on LOCATION is UNVERIFIED -> exclude is 'approximated'
 *    and create() refuses it until options.exclusionVerified is set after a sandbox test.
 *  - No radius targeting found -> unsupported. No platform dry-run found -> validate() is local only.
 *  - DMA code to X metro: no code field is documented; matched by name only -> 'approximated'.
 *  - Home vs current location of the audience is not documented -> audience_presence 'approximated'.
 */
import {
  AdsError, AdsPartialCreateError, assertCreatable, assertLane, buildAdName, classifyUnknown, compareStored, evaluateCost, evaluateSupport,
  finishResolved, geoHash, nameBelongsToPlan, parseAdName, validateLocal,
} from '@frys/ads-core';
import type {
  ActiveObject, ActivateContext, AdapterCapabilities, AdPlan, AdsAdapter, BaseContext, CallOp, ClassifiedError, CostEstimate, CreateContext, CreatedAd,
  GeoMode, GeoRule, GeoTargeting, GuardedContext, KillContext, ObjectStatus, PauseResult, PlatformRef, ReadContext, ReplaceContext,
  ResolvedGeo, ResolvedPlace, ResolvedRule, StoredGeo, SupportReport, ValidationReport, Fidelity, CreativeVariant, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative,
} from '@frys/ads-core';
import { XClient } from './http.js';
import { readBackXCreative, uploadXCreative, xRequiredSlots } from './creative.js';
import type { XCreativeEnv } from './creative.js';
import type { RateCategory, XClientOptions, XRequest } from './http.js';

export interface XAdapterOptions extends XClientOptions {
  /**
   * Set only after a sandbox test showed that operator_type=NE on a LOCATION criterion works and read back as NE.
   * Until then excludes resolve as 'approximated' and create() refuses them.
   */
  exclusionVerified?: boolean;
  /**
   * Origin of the media upload API. Default https://api.x.com (the servers entry of the v2 media OpenAPI, read 2026-12-24).
   * UNVERIFIED: whether sandbox accounts upload there or elsewhere. Must be https.
   */
  mediaBaseUrl?: string;
}

const PLATFORM = 'x_ads' as const;
const NAME_MAX = 255; // campaign and line item name limit (docs)
const MICRO_PER_CENT = 10_000; // 1 cent = 10,000 micro (USD 5.50 = 5,500,000)
const LANG_TTL_MS = 24 * 3600 * 1000;
const MAX_PAGES = 25; // shortcut: lists stop after 25 pages of 1000; raise if an account holds more campaigns

const OBJECTIVES: Record<string, string> = { traffic: 'WEBSITE_CLICKS', reach: 'REACH', engagement: 'ENGAGEMENTS', video_views: 'VIDEO_VIEWS' };
const PLACEMENTS = ['ALL_ON_TWITTER', 'TWITTER_TIMELINE', 'TWITTER_PROFILE', 'TWITTER_REPLIES', 'TWITTER_SEARCH'] as const;

const NO_RADIUS = 'X has no radius targeting in the Ads API docs (UNVERIFIED); use a city, metro or postal list';
const NE_UNVERIFIED = 'operator_type=NE on LOCATION is not documented; needs a sandbox test (UNVERIFIED)';

export function xCapabilities(exclusionVerified: boolean): AdapterCapabilities {
  const exclude: Fidelity = exclusionVerified ? 'exact' : 'approximated';
  const ex = exclusionVerified ? {} : { reason: NE_UNVERIFIED };
  return {
    geo: {
      country: { include: 'exact', exclude, ...ex },
      region: { include: 'exact', exclude, ...ex },
      dma: { include: 'approximated', exclude: 'approximated', reason: 'X metros carry no DMA code in the docs; matched by name, a person must approve' },
      city: { include: 'exact', exclude, ...ex },
      postal_list: { include: 'exact', exclude, ...ex },
      radius: { include: 'unsupported', exclude: 'unsupported', reason: NO_RADIUS },
    },
    radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: false },
    max_rules: 50,
    // One lookup call per code, and lookups count against 400 per 15 min (we use a third). Keep a list small.
    max_postal_codes_per_rule: 100,
    max_fan_out: 1,
    audience_presence: {
      people_in_area: { fidelity: 'approximated', reason: 'X does not document whether location targeting uses home or current location (UNVERIFIED)' },
      people_in_or_interested: { fidelity: 'unsupported', reason: 'X location targeting has no "or interested" mode' },
    },
    languages: { fidelity: 'exact' },
    platform_dry_run: false,
    native_idempotency: false,
    daily_overspend_factor: 1, // UNVERIFIED: X may overspend a daily budget; the campaign total cap below bounds it
    placements: PLACEMENTS,
  };
}

interface XLoc { name: string; country_code?: string; location_type?: string; targeting_value: string }
interface XCriterion { id: string; line_item_id?: string; targeting_type: string; targeting_value: string; operator_type?: string; name?: string; location_type?: string; deleted?: boolean }
interface WantedCriterion { targeting_type: 'LOCATION' | 'LANGUAGE'; targeting_value: string; operator_type: 'EQ' | 'NE'; label: string; location_type?: string }

const norm = (s: string): string => s.trim().toLowerCase();
const firstSegment = (name: string): string => norm(name.split(',')[0] ?? '');
const tokens = (name: string): string[] => name.split(',').map(norm);
const asArray = (j: any): any[] => (Array.isArray(j?.data) ? j.data : []);
const critKey = (type: string, op: string, value: string): string => `${type}|${op}|${value}`;

function toAdsError(e: unknown): AdsError {
  return e instanceof AdsError ? e : new AdsError('unknown', e instanceof Error ? e.message : String(e), { platform: PLATFORM });
}

function statusOf(entityStatus: unknown, deleted: unknown): ObjectStatus {
  if (deleted === true) return 'unknown';
  if (entityStatus === 'PAUSED') return 'paused';
  if (entityStatus === 'ACTIVE') return 'active';
  return 'unknown'; // DRAFT and anything new: not proven paused
}

export class XAdsAdapter implements AdsAdapter {
  readonly platform = PLATFORM;
  readonly pausableTypes = ['campaign', 'group'] as const;
  readonly channels = ['x_promoted_posts'] as const;
  readonly capabilities: AdapterCapabilities;
  private readonly client: XClient;
  private readonly exclusionVerified: boolean;
  private readonly mediaOrigin: string;
  private readonly mediaExplicit: boolean;
  private languages?: { at: number; byValue: Map<string, string> };

  constructor(opts: XAdapterOptions = {}) {
    this.exclusionVerified = opts.exclusionVerified === true;
    this.mediaExplicit = opts.mediaBaseUrl !== undefined;
    this.mediaOrigin = (opts.mediaBaseUrl ?? 'https://api.x.com').replace(/\/+$/, '');
    if (!/^https:\/\//.test(this.mediaOrigin)) throw new RangeError('media base URL must be https');
    this.capabilities = xCapabilities(this.exclusionVerified);
    this.client = new XClient(opts);
  }

  // ------------------------------------------------------------------ creatives (nullcast Tweets, never attached to a line item)

  requiredSlots(plan: AdPlan): SlotSpecRef[] { return xRequiredSlots(plan); }

  uploadCreative(plan: AdPlan, variant: CreativeVariant, ctx: UploadContext): Promise<UploadedCreative> {
    return uploadXCreative(plan, variant, ctx, this.creativeEnv(ctx));
  }

  readBackCreative(up: UploadedCreative, ctx: ReadContext): Promise<StoredCreative> {
    return readBackXCreative(up, ctx, this.creativeEnv(ctx));
  }

  private creativeEnv(ctx: BaseContext & { account: { platform_account_id: string; env: 'sandbox' | 'production' } }): XCreativeEnv {
    return { call: (op, planId, r) => this.req(ctx, op, planId, r), mediaOrigin: this.mediaOrigin, mediaLaneOk: ctx.account.env === 'production' || this.mediaExplicit, account: this.acct };
  }

  // ------------------------------------------------------------------ plumbing

  private async req(ctx: BaseContext & { account: { platform_account_id: string; env: 'sandbox' | 'production' } }, op: CallOp | null, plan_id: string | undefined, r: XRequest): Promise<any> {
    if (op) await (ctx as GuardedContext).guard({ op, platform: PLATFORM, plan_id });
    return this.client.call(ctx, r, { limited: op !== null });
  }

  private acct = (ctx: { account: { platform_account_id: string } }): string => `accounts/${encodeURIComponent(ctx.account.platform_account_id)}`;

  private ref(ctx: { account: { platform_account_id: string } }, type: PlatformRef['ref_type'], id: string, name: string, status: ObjectStatus, unit = 'u0'): PlatformRef {
    return { platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: type, platform_id: id, name, status, unit_key: unit };
  }

  /** Every page of a list endpoint. */
  private async pages(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id: string | undefined, path: string, query: Record<string, string | number | boolean>, category: RateCategory): Promise<any[]> {
    const out: any[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const j = await this.req(ctx, op, plan_id, { method: 'GET', path, query: { ...query, count: 1000, ...(cursor ? { cursor } : {}) }, category });
      out.push(...asArray(j));
      cursor = typeof j?.next_cursor === 'string' && j.next_cursor ? j.next_cursor : undefined;
      if (!cursor) return out;
    }
    throw new AdsError('permanent', `${path}: more than ${MAX_PAGES} pages; refusing to guess`, { platform: PLATFORM, code: 'too_many_pages' });
  }

  // ------------------------------------------------------------------ supports / cost / validate

  supports(plan: AdPlan): SupportReport {
    const base = evaluateSupport(plan, this.capabilities, this.channels);
    const issues = [...base.plan_issues, ...this.planIssues(plan)];
    return { ...base, plan_issues: issues, unsupported: base.unsupported || issues.length > base.plan_issues.length };
  }

  /** Plan-level things X cannot express. Pure. */
  private planIssues(plan: AdPlan): Array<{ code: string; message: string }> {
    const out: Array<{ code: string; message: string }> = [];
    if (!OBJECTIVES[plan.objective_type]) out.push({ code: 'bad_objective', message: `objective "${plan.objective_type}" is not mapped to an X objective (${Object.keys(OBJECTIVES).join(', ')})` });
    if (plan.special_ad_categories.length > 0) out.push({ code: 'special_ad_category_unsupported', message: 'the X adapter has no special ad category field; such plans are refused' });
    return out;
  }

  describeCost(plan: AdPlan, _resolved?: ResolvedGeo): CostEstimate {
    return evaluateCost(plan, this.capabilities);
  }

  async validate(plan: AdPlan, resolved: ResolvedGeo, ctx: GuardedContext): Promise<ValidationReport> {
    const rep = validateLocal(plan, resolved, this.capabilities, this.channels, 'not_available');
    const issues = [...rep.issues];
    for (const i of this.planIssues(plan)) issues.push({ code: i.code, severity: 'error', message: i.message });
    if (resolved.languages && resolved.languages.fidelity !== 'exact') issues.push({ code: 'unresolved_languages', severity: 'error', message: 'a language was not found in the X language list', field: 'geo.languages' });
    if (ctx.credentials && !ctx.credentials.funding_instrument_id) issues.push({ code: 'no_funding_instrument', severity: 'error', message: 'credentials need funding_instrument_id' });
    return { ok: !issues.some((i) => i.severity === 'error'), issues, platform_dry_run: 'not_available' };
  }

  // ------------------------------------------------------------------ resolve

  async resolve(geo: GeoTargeting, ctx: GuardedContext): Promise<ResolvedGeo> {
    const cache = new Map<string, XLoc[]>();
    const lookup = async (type: string, country: string | undefined, q: string | undefined): Promise<XLoc[]> => {
      const key = `${type}|${country ?? ''}|${q ?? ''}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const j = await this.req(ctx, 'resolve', undefined, { method: 'GET', path: 'targeting_criteria/locations', query: { location_type: type, country_code: country, q, count: 200 }, category: 'targeting' });
      const rows = asArray(j).filter((r) => r && typeof r.targeting_value === 'string' && typeof r.name === 'string') as XLoc[];
      cache.set(key, rows);
      return rows;
    };
    const place = (l: XLoc): ResolvedPlace => ({ platform_id: l.targeting_value, platform_type: l.location_type ?? 'LOCATION', platform_label: l.name });

    const rules: ResolvedRule[] = [];
    for (const r of geo.rules) rules.push(await this.resolveRule(r, lookup, place));

    const pv = this.capabilities.audience_presence[geo.audience_presence];
    const resolved: Omit<ResolvedGeo, 'resolution_hash'> = {
      platform: PLATFORM,
      geo_hash: geoHash(geo),
      rules,
      audience_presence: { value: geo.audience_presence, fidelity: pv.fidelity },
      ...(geo.languages?.length ? { languages: await this.resolveLanguages(geo.languages, ctx) } : {}),
      resolved_at: ctx.now().toISOString(),
    };
    return finishResolved(resolved);
  }

  private async resolveRule(r: GeoRule, lookup: (t: string, c?: string, q?: string) => Promise<XLoc[]>, place: (l: XLoc) => ResolvedPlace): Promise<ResolvedRule> {
    const done = (fidelity: Fidelity, places: ResolvedPlace[], note?: string): ResolvedRule => {
      // An exclude is never better than the unverified NE operator (see header comment).
      const f: Fidelity = r.mode === 'exclude' && fidelity === 'exact' && !this.exclusionVerified ? 'approximated' : fidelity;
      const n = r.mode === 'exclude' && f !== fidelity ? [note, NE_UNVERIFIED].filter(Boolean).join('; ') : note;
      return { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: f, places, ...(n ? { note: n } : {}) };
    };
    const unresolved = (why: string): ResolvedRule => ({ rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'unresolved', places: [], note: why });
    // Zero or several candidates is "unresolved", never a guess: a wrong place changes who sees the ad.
    const one = (c: XLoc[], what: string): XLoc | string => (c.length === 1 ? c[0] : c.length === 0 ? `no X place found for ${what}` : `${c.length} X places match ${what}; refusing to pick`);

    switch (r.kind) {
      case 'radius':
        return { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'unsupported', places: [], note: NO_RADIUS };
      case 'country': {
        const c = (await lookup('COUNTRIES', r.country.iso2, undefined)).filter((l) => l.country_code === undefined || l.country_code === r.country.iso2);
        const p = one(c, r.country.iso2);
        return typeof p === 'string' ? unresolved(p) : done('exact', [place(p)]);
      }
      case 'region': {
        const want = firstSegment(r.label);
        const c = (await lookup('REGIONS', r.region.country, r.label.split(',')[0].trim())).filter((l) => firstSegment(l.name) === want);
        const p = one(c, r.label);
        return typeof p === 'string' ? unresolved(p) : done('exact', [place(p)]);
      }
      case 'city': {
        const want = norm(r.city.name);
        const region = r.city.region ? norm(r.city.region) : undefined;
        const c = (await lookup('CITIES', r.city.country, r.city.name)).filter((l) => firstSegment(l.name) === want && (!region || tokens(l.name).includes(region)));
        const p = one(c, `${r.city.name}${r.city.region ? `, ${r.city.region}` : ''}`);
        return typeof p === 'string' ? unresolved(p) : done('exact', [place(p)]);
      }
      case 'dma': {
        const want = firstSegment(r.label).replace(/\s+dma$/, '');
        const c = (await lookup('METROS', 'US', r.label.split(',')[0].trim())).filter((l) => firstSegment(l.name).startsWith(want) || want.startsWith(firstSegment(l.name)));
        const p = one(c, r.label);
        return typeof p === 'string' ? unresolved(p) : done('approximated', [place(p)], `matched by name "${p.name}"; DMA code ${r.dma.code} cannot be checked on X`);
      }
      case 'postal_list': {
        const places: ResolvedPlace[] = [];
        const bad: string[] = [];
        for (const code of r.postal_list.codes) {
          const c = (await lookup('POSTAL_CODES', r.postal_list.country, code)).filter((l) => firstSegment(l.name) === norm(code));
          if (c.length === 1) places.push(place(c[0])); else bad.push(code);
        }
        // A partly found list would be narrower (include) or wider (exclude) than approved: all or nothing.
        return bad.length ? { ...unresolved(`postal codes not found or ambiguous: ${bad.join(', ')}`), places: [] } : done('exact', places);
      }
    }
  }

  private async resolveLanguages(values: string[], ctx: GuardedContext): Promise<NonNullable<ResolvedGeo['languages']>> {
    const nowMs = ctx.now().getTime();
    if (!this.languages || nowMs - this.languages.at > LANG_TTL_MS) {
      const j = await this.req(ctx, 'resolve', undefined, { method: 'GET', path: 'targeting_criteria/languages', query: { count: 1000 }, category: 'targeting' });
      const byValue = new Map<string, string>();
      for (const l of asArray(j)) if (typeof l?.targeting_value === 'string') byValue.set(norm(l.targeting_value), l.targeting_value);
      this.languages = { at: nowMs, byValue };
    }
    const found = values.map((v) => this.languages!.byValue.get(norm(v)));
    const ids = found.filter((x): x is string => x !== undefined);
    return { values, fidelity: ids.length === values.length ? 'exact' : 'unresolved', platform_ids: ids };
  }

  // ------------------------------------------------------------------ create

  /** The criteria one line item must hold. Pure. */
  private wanted(plan: AdPlan, resolved: ResolvedGeo): WantedCriterion[] {
    const byId = new Map(resolved.rules.map((r) => [r.rule_id, r]));
    const seen = new Set<string>();
    const out: WantedCriterion[] = [];
    const add = (w: WantedCriterion) => { const k = critKey(w.targeting_type, w.operator_type, w.targeting_value); if (!seen.has(k)) { seen.add(k); out.push(w); } };
    for (const rule of plan.geo.rules) {
      const rr = byId.get(rule.id);
      for (const p of rr?.places ?? []) add({ targeting_type: 'LOCATION', targeting_value: p.platform_id, operator_type: rule.mode === 'include' ? 'EQ' : 'NE', label: p.platform_label, location_type: p.platform_type });
    }
    for (const id of resolved.languages?.platform_ids ?? []) add({ targeting_type: 'LANGUAGE', targeting_value: id, operator_type: 'EQ', label: id });
    return out;
  }

  private preflight(plan: AdPlan, resolved: ResolvedGeo, ctx: GuardedContext): void {
    assertCreatable(plan, resolved, this.capabilities, this.channels);
    assertLane(plan, ctx.account);
    const refuse = (m: string, code: string) => { throw new AdsError('refused', m, { platform: PLATFORM, code }); };
    const issues = this.planIssues(plan);
    if (issues.length) refuse(issues.map((i) => i.message).join('; '), issues[0].code);
    if (resolved.languages && resolved.languages.fidelity !== 'exact') refuse('a requested language was not found in the X language list', 'language_unresolved');
    if (!ctx.credentials?.funding_instrument_id) refuse('credentials need funding_instrument_id to create a campaign', 'no_funding_instrument');
    const cost = this.describeCost(plan, resolved);
    if (cost.worst_case_total_cents > plan.max_total_cents) refuse(`worst case ${cost.worst_case_total_cents} cents is over max_total_cents ${plan.max_total_cents}`, 'over_cap');
  }

  async create(plan: AdPlan, resolved: ResolvedGeo, ctx: CreateContext): Promise<CreatedAd[]> {
    this.preflight(plan, resolved, ctx);
    const refs: PlatformRef[] = [];
    const A = this.acct(ctx);
    const name = buildAdName(plan, 'u0', NAME_MAX);
    const cost = this.describeCost(plan, resolved);
    const budgetCents = cost.units[0].budget_cents;
    const wanted = this.wanted(plan, resolved);
    let created = false;
    try {
      // Replay: reuse what an earlier try already made (matched by the name tag), make only what is missing.
      const existing = (await this.listCampaigns(ctx, 'create', plan.id)).find((c) => nameBelongsToPlan(String(c.name), plan) && parseAdName(String(c.name))?.unit_key === 'u0');
      let campaign: PlatformRef;
      let campaignExisted = existing !== undefined;
      if (existing) {
        campaign = this.ref(ctx, 'campaign', String(existing.id), String(existing.name), statusOf(existing.entity_status, existing.deleted));
      } else {
        const j = await this.req(ctx, 'create', plan.id, { method: 'POST', path: `${A}/campaigns`, query: this.campaignParams(plan, name, cost, ctx.credentials!.funding_instrument_id), category: 'reads' });
        campaign = this.ref(ctx, 'campaign', this.idOf(j, 'campaign'), name, 'paused');
        refs.push(campaign); created = true;
        await ctx.onRef(campaign);
      }
      let line: PlatformRef | undefined;
      let lineExisted = false;
      if (campaignExisted) {
        const li = (await this.pages(ctx, 'create', plan.id, `${A}/line_items`, { campaign_ids: campaign.platform_id }, 'reads'))[0];
        if (li) { line = this.ref(ctx, 'group', String(li.id), String(li.name), statusOf(li.entity_status, li.deleted)); lineExisted = true; }
      }
      if (!line) {
        const j = await this.req(ctx, 'create', plan.id, { method: 'POST', path: `${A}/line_items`, query: this.lineItemParams(plan, name, campaign.platform_id), category: 'reads' });
        line = this.ref(ctx, 'group', this.idOf(j, 'line item'), name, 'paused');
        refs.push(line); created = true;
        await ctx.onRef(line);
      }
      const have = lineExisted ? await this.criteria(ctx, 'create', plan.id, line.platform_id) : [];
      const haveKeys = new Set(have.map((c) => critKey(c.targeting_type, c.operator_type ?? 'EQ', c.targeting_value)));
      const missing = wanted.filter((w) => !haveKeys.has(critKey(w.targeting_type, w.operator_type, w.targeting_value)));
      if (missing.length) {
        await this.batch(ctx, 'create', plan.id, missing.map((w) => ({ operation_type: 'Create', params: { line_item_id: line!.platform_id, targeting_type: w.targeting_type, targeting_value: w.targeting_value, operator_type: w.operator_type } })));
        created = true;
      }
      return [{
        plan_id: plan.id, platform: PLATFORM, unit_key: 'u0', name, root: campaign, refs: [campaign, line],
        geo_rule_ids: plan.geo.rules.map((r) => r.id), budget_cents: budgetCents, status: 'paused', newly_created: created,
      }];
    } catch (e) {
      const err = toAdsError(e);
      if (refs.length && !(err instanceof AdsPartialCreateError)) throw new AdsPartialCreateError(err, [], refs);
      throw err;
    }
  }

  private idOf(j: any, what: string): string {
    const id = j?.data?.id;
    if (typeof id !== 'string' || !id) throw new AdsError('unknown', `X created a ${what} but the answer had no id; look it up by name`, { platform: PLATFORM, code: 'no_id' });
    return id;
  }

  private campaignParams(plan: AdPlan, name: string, cost: CostEstimate, funding: string): Record<string, string | number> {
    const cents = cost.units[0].budget_cents;
    // The total cap is the hard ceiling on the platform side (UNVERIFIED that X treats it as hard): worst case, never above max_total.
    const total = Math.min(cost.worst_case_total_cents, plan.max_total_cents) * MICRO_PER_CENT;
    return {
      funding_instrument_id: funding, name, entity_status: 'PAUSED', budget_optimization: 'LINE_ITEM',
      ...(plan.budget.kind === 'daily' ? { daily_budget_amount_local_micro: cents * MICRO_PER_CENT } : {}),
      total_budget_amount_local_micro: plan.budget.kind === 'daily' ? total : cents * MICRO_PER_CENT,
    };
  }

  private lineItemParams(plan: AdPlan, name: string, campaignId: string): Record<string, string> {
    return {
      campaign_id: campaignId, name, entity_status: 'PAUSED', objective: OBJECTIVES[plan.objective_type], product_type: 'PROMOTED_TWEETS',
      placements: (plan.placements?.length ? plan.placements : ['ALL_ON_TWITTER']).join(','), bid_strategy: 'AUTO',
      start_time: plan.schedule.start_at, end_time: plan.schedule.end_at,
    };
  }

  private async listCampaigns(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id?: string): Promise<any[]> {
    return this.pages(ctx, op, plan_id, `${this.acct(ctx)}/campaigns`, { with_draft: true }, 'reads');
  }

  private async criteria(ctx: GuardedContext, op: CallOp, plan_id: string | undefined, lineItemId: string): Promise<XCriterion[]> {
    const rows = await this.pages(ctx, op, plan_id, `${this.acct(ctx)}/targeting_criteria`, { line_item_ids: lineItemId }, 'targeting');
    return (rows as XCriterion[]).filter((c) => c && !c.deleted);
  }

  /** One batch call; X applies all items or none ("fail or succeed together", docs). Item errors come back in operation_errors. */
  private async batch(ctx: GuardedContext, op: CallOp, plan_id: string | undefined, items: Array<{ operation_type: 'Create' | 'Delete'; params: Record<string, string> }>): Promise<void> {
    if (items.length === 0) return;
    if (items.length > 500) throw new AdsError('refused', 'a targeting batch holds at most 500 items', { platform: PLATFORM, code: 'batch_too_large' });
    const j = await this.req(ctx, op, plan_id, { method: 'POST', path: `batch/${this.acct(ctx)}/targeting_criteria`, json: items, category: 'targeting' });
    const opErrors = j?.operation_errors;
    if (Array.isArray(opErrors) ? opErrors.some((x) => Array.isArray(x) ? x.length : x) : opErrors && Object.keys(opErrors).length) {
      throw new AdsError('permanent', `X rejected targeting items: ${JSON.stringify(opErrors).slice(0, 300)}`, { platform: PLATFORM, code: 'operation_errors' });
    }
  }

  // ------------------------------------------------------------------ find / read back / replace

  async findByName(plan: AdPlan, ctx: ReadContext): Promise<CreatedAd[]> {
    const camps = (await this.listCampaigns(ctx, 'find_by_name', plan.id)).filter((c) => nameBelongsToPlan(String(c.name), plan) && parseAdName(String(c.name))?.unit_key === 'u0' && c.deleted !== true);
    const out: CreatedAd[] = [];
    const cost = this.describeCost(plan);
    for (const c of camps) {
      const campaign = this.ref(ctx, 'campaign', String(c.id), String(c.name), statusOf(c.entity_status, c.deleted));
      const li = (await this.pages(ctx, 'find_by_name', plan.id, `${this.acct(ctx)}/line_items`, { campaign_ids: String(c.id) }, 'reads'))[0];
      const refs = [campaign, ...(li ? [this.ref(ctx, 'group', String(li.id), String(li.name), statusOf(li.entity_status, li.deleted))] : [])];
      out.push({ plan_id: plan.id, platform: PLATFORM, unit_key: 'u0', name: String(c.name), root: campaign, refs, geo_rule_ids: plan.geo.rules.map((r) => r.id), budget_cents: cost.units[0].budget_cents, status: 'paused', newly_created: false });
    }
    return out;
  }

  async readBack(ad: CreatedAd, ctx: ReadContext): Promise<StoredGeo> {
    const A = this.acct(ctx);
    const camp = (await this.req(ctx, 'read_back', ad.plan_id, { method: 'GET', path: `${A}/campaigns/${encodeURIComponent(ad.root.platform_id)}`, category: 'reads' }))?.data;
    const lineId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    const line = lineId ? (await this.req(ctx, 'read_back', ad.plan_id, { method: 'GET', path: `${A}/line_items/${encodeURIComponent(lineId)}`, category: 'reads' }))?.data : undefined;
    const crit = lineId ? await this.criteria(ctx, 'read_back', ad.plan_id, lineId) : [];
    const statuses: StoredGeo['statuses'] = [{ ref_type: 'campaign', platform_id: ad.root.platform_id, status: statusOf(camp?.entity_status, camp?.deleted) }];
    if (lineId) statuses.push({ ref_type: 'group', platform_id: lineId, status: statusOf(line?.entity_status, line?.deleted) });
    else statuses.push({ ref_type: 'group', platform_id: 'missing', status: 'unknown' }); // no line item known: cannot call it paused
    return {
      platform: PLATFORM,
      unit_key: ad.unit_key,
      rules: crit.filter((c) => c.targeting_type === 'LOCATION').map((c) => ({
        mode: (c.operator_type === 'NE' ? 'exclude' : 'include') as GeoMode, platform_id: c.targeting_value, platform_type: c.location_type ?? 'LOCATION', ...(c.name ? { platform_label: c.name } : {}),
      })),
      languages: crit.filter((c) => c.targeting_type === 'LANGUAGE' && c.operator_type !== 'NE').map((c) => c.targeting_value),
      statuses,
    };
  }

  async replaceGeo(ad: CreatedAd, plan: AdPlan, resolved: ResolvedGeo, ctx: ReplaceContext): Promise<void> {
    this.preflight(plan, resolved, ctx);
    const lineId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    if (!lineId) throw new AdsError('refused', 'this unit has no line item to change', { platform: PLATFORM, code: 'no_line_item' });
    try {
      const have = (await this.criteria(ctx, 'replace_geo', plan.id, lineId)).filter((c) => c.targeting_type === 'LOCATION' || c.targeting_type === 'LANGUAGE');
      const want = this.wanted(plan, resolved);
      const wantKeys = new Set(want.map((w) => critKey(w.targeting_type, w.operator_type, w.targeting_value)));
      const haveKeys = new Set(have.map((c) => critKey(c.targeting_type, c.operator_type ?? 'EQ', c.targeting_value)));
      // Delete and Create go in ONE batch so the line item never holds an empty or half-new audience.
      const items: Array<{ operation_type: 'Create' | 'Delete'; params: Record<string, string> }> = [
        ...have.filter((c) => !wantKeys.has(critKey(c.targeting_type, c.operator_type ?? 'EQ', c.targeting_value))).map((c) => ({ operation_type: 'Delete' as const, params: { targeting_criterion_id: c.id } })),
        ...want.filter((w) => !haveKeys.has(critKey(w.targeting_type, w.operator_type, w.targeting_value))).map((w) => ({ operation_type: 'Create' as const, params: { line_item_id: lineId, targeting_type: w.targeting_type, targeting_value: w.targeting_value, operator_type: w.operator_type } })),
      ];
      await this.batch(ctx, 'replace_geo', plan.id, items);
    } catch (e) {
      throw toAdsError(e);
    }
  }

  // ------------------------------------------------------------------ activate / kill path

  async activate(ad: CreatedAd, ctx: ActivateContext): Promise<void> {
    if (!ctx.goLiveAuditId) throw new AdsError('refused', 'activate needs the go-live audit id', { platform: PLATFORM, code: 'no_audit_id' });
    const A = this.acct(ctx);
    const lineId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    if (!lineId) throw new AdsError('refused', 'this unit has no line item to activate', { platform: PLATFORM, code: 'no_line_item' });
    // Line item first, campaign last: the campaign switch is the one that lets delivery start.
    await this.req(ctx, 'activate', ad.plan_id, { method: 'PUT', path: `${A}/line_items/${encodeURIComponent(lineId)}`, query: { entity_status: 'ACTIVE' }, category: 'reads' });
    await this.req(ctx, 'activate', ad.plan_id, { method: 'PUT', path: `${A}/campaigns/${encodeURIComponent(ad.root.platform_id)}`, query: { entity_status: 'ACTIVE' }, category: 'reads' });
  }

  async pause(refs: PlatformRef[], ctx: KillContext): Promise<PauseResult> {
    const A = this.acct(ctx);
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const fail = (id: string, e: unknown) => res.failed.push({ platform_id: id, error: this.classify(e) });
    const groups: Array<{ kind: 'campaign' | 'group'; resource: 'campaigns' | 'line_items'; param: 'campaign_ids' | 'line_item_ids' }> = [
      { kind: 'campaign', resource: 'campaigns', param: 'campaign_ids' }, { kind: 'group', resource: 'line_items', param: 'line_item_ids' },
    ];
    for (const g of groups) {
      const mine = refs.filter((r) => r.ref_type === g.kind);
      for (const r of mine.filter((x) => x.account_id !== ctx.account.platform_account_id)) fail(r.platform_id, new AdsError('refused', 'ref belongs to another account', { platform: PLATFORM }));
      const ok = mine.filter((x) => x.account_id === ctx.account.platform_account_id);
      for (let i = 0; i < ok.length; i += 200) {
        const chunk = ok.slice(i, i + 200);
        let rows: any[];
        try { rows = await this.pages(ctx, null, undefined, `${A}/${g.resource}`, { [g.param]: chunk.map((c) => c.platform_id).join(','), ...(g.kind === 'campaign' ? { with_draft: true } : {}) }, 'reads'); }
        catch (e) { for (const c of chunk) fail(c.platform_id, e); continue; }
        const byId = new Map(rows.map((x) => [String(x.id), x]));
        for (const c of chunk) {
          const row = byId.get(c.platform_id);
          if (!row || row.deleted === true) { fail(c.platform_id, new AdsError('permanent', `${g.kind} ${c.platform_id} not found on X`, { platform: PLATFORM, code: 'not_found' })); continue; }
          if (row.entity_status === 'PAUSED') { res.already_paused++; continue; }
          try {
            await this.req(ctx, null, undefined, { method: 'PUT', path: `${A}/${g.resource}/${encodeURIComponent(c.platform_id)}`, query: { entity_status: 'PAUSED' }, category: 'reads' });
            res.paused.push({ ...c, status: 'paused' });
          } catch (e) { fail(c.platform_id, e); }
        }
      }
    }
    return res;
  }

  /** Every ACTIVE campaign in the account, ours or not. A campaign switch stops its line items (pausing at campaign level). */
  async listActive(ctx: KillContext): Promise<ActiveObject[]> {
    const rows = await this.listCampaigns(ctx, null);
    return rows.filter((c) => c.entity_status === 'ACTIVE' && c.deleted !== true).map((c) => ({
      platform: PLATFORM, account_id: ctx.account.platform_account_id, platform_id: String(c.id), ref_type: 'campaign' as const, name: String(c.name),
      plan_short_id: parseAdName(String(c.name))?.plan_short_id ?? null,
    }));
  }

  async pauseAll(ctx: KillContext): Promise<PauseResult> {
    const A = this.acct(ctx);
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    for (const a of await this.listActive(ctx)) {
      try {
        await this.req(ctx, null, undefined, { method: 'PUT', path: `${A}/campaigns/${encodeURIComponent(a.platform_id)}`, query: { entity_status: 'PAUSED' }, category: 'reads' });
        res.paused.push(this.ref(ctx, 'campaign', a.platform_id, a.name, 'paused', parseAdName(a.name)?.unit_key ?? 'ext'));
        if (a.plan_short_id === null) res.foreign_paused.push(a);
      } catch (e) { res.failed.push({ platform_id: a.platform_id, error: this.classify(e) }); }
    }
    return res;
  }

  classify(err: unknown): ClassifiedError {
    return classifyUnknown(err);
  }
}
