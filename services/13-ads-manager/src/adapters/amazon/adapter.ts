/**
 * Amazon DSP adapter (B5). DSP ONLY: Sponsored Products and Sponsored Brands have no geo targeting, Sponsored Display geo is not
 * available to sellers (research, SECONDARY). Tree: account -> campaign -> ad group -> LOCATION targets.
 *
 * Facts and their status (Ads API docs + OpenAPI specs, read 2026-12-24; UNVERIFIED = needs a test-account call, see ads-amazon-handover.md):
 *  VERIFIED in the docs:
 *  - POST /dsp/v1/campaigns, /dsp/v1/adGroups make objects with state INACTIVE by default ("Default behavior" table), and "activation
 *    cannot be done during campaign or ad group creation": only PATCH with state ACTIVE activates. So create() cannot spend.
 *  - Ad group budgetAmount: "Total ad group spend will never exceed this amount". We send min(worst case, max_total_cents).
 *  - POST /dsp/v1/targets with negative:true excludes (generic text for every target type).
 *  - userLocationSignal CURRENT = "people currently in this location"; MULTIPLE_SIGNALS = "current and home".
 *  - Lists have NO name filter: campaigns/list takes campaignIdFilter only, so findByName pages through the account (cap 25 pages).
 *  UNVERIFIED: radius is a BETA object (see geo.ts); DSP needs its own advertiser account and entry terms; behavioral audiences need a
 *  forecast of 1,000 users (research); whether INACTIVE on the campaign stops an ACTIVE ad group (we pause both); the DSP minimum budget;
 *  rate limits (dynamic, unpublished). Test accounts exist (ADSP test accounts, closed beta, allowlisted): not assumed to be reachable.
 *  NOT built: creatives. DSP creative upload is not in this slice; the adapter only states what a video must look like (creativeRequirements).
 */
import {
  AdsError, AdsPartialCreateError, assertCreatable, assertLane, buildAdName, classifyUnknown, compareStored, evaluateCost, evaluateSupport,
  finishResolved, geoHash, nameBelongsToPlan, parseAdName, validateLocal,
} from '@frys/ads-core';
import type {
  ActiveObject, ActivateContext, AdapterCapabilities, AdPlan, AdsAdapter, BaseContext, CallOp, ClassifiedError, CostEstimate, CreateContext, CreatedAd,
  GeoTargeting, GuardedContext, KillContext, ObjectStatus, PauseResult, PlatformRef, ReadContext, ReplaceContext, ResolvedGeo, SlotSpecRef, StoredGeo,
  SupportReport, ValidationReport,
} from '@frys/ads-core';
import { scrubAmazon } from './auth.js';
import { AmazonClient } from './http.js';
import type { AmazonRequest } from './http.js';
import {
  MAX_RADIUS_RULES, RADIUS_MAX_MI, RADIUS_MIN_MI, RADIUS_PENDING, radiusBody, radiusToken, resolveRule,
} from './geo.js';
import type { AmazonPlace } from './geo.js';

export interface AmazonAdapterOptions {
  /** The adapter's own switch (env AMAZON_ADS_ENABLED=1 in the registry entry). Off: every call except the kill path is refused. */
  enabled?: boolean;
}

const PLATFORM = 'amazon_ads' as const;
const CHANNEL = 'amazon_dsp_online_video';
const NAME_MAX = 255;
const MAX_PAGES = 25; // shortcut: lists stop after 25 pages of 100; raise if an account holds more campaigns
const CAMPAIGN_PATCH_MAX = 5; // maxItems of PATCH /dsp/v1/campaigns
const ADGROUP_PATCH_MAX = 20; // maxItems of PATCH /dsp/v1/adGroups
const TARGET_BATCH = 500; // the spec allows index up to 999

/** objective_type -> campaign goalSetting.kpi (docs: REACH is AWARENESS; the other two are CONSIDERATION). Others are a plan issue. */
const KPI: Record<string, string> = { traffic: 'CLICK_THROUGH_RATE', reach: 'REACH', video_views: 'VIDEO_COMPLETION_RATE' };
const PRESENCE_SIGNAL = { people_in_area: 'CURRENT', people_in_or_interested: 'MULTIPLE_SIGNALS' } as const;

/**
 * What an Amazon DSP online-video file must be (ad-specs slots amazon.dsp_olv.*, rule source A1, site-served values; third-party
 * served is looser). Our 30 fps Reel encode FAILS the fps rule: Amazon variants need their own encode (profile amazon2997).
 */
export const AMAZON_CREATIVE_REQUIREMENTS = {
  slots: ['amazon.dsp_olv.video_16x9'] as SlotSpecRef[],
  /** 9:16 exists (amazon.dsp_olv.video_9x16) but only on Twitch and Amazon Publisher Direct: not required by a plan. */
  optional_slots: ['amazon.dsp_olv.video_9x16'] as SlotSpecRef[],
  video: { fps: [23.976, 24, 25, 29.97] as number[], constant_fps: true, min_kbps: 4000, recommended_kbps: 8000, codecs: ['h264', 'mpeg2', 'mpeg4'], min_ms: 6000, max_ms: 120_000, max_bytes: 500 * 1024 * 1024 },
  audio: { codecs: ['aac'], min_kbps: 192, sample_rates_hz: [44100, 48000], min_channels: 2 },
  encode_profile: 'amazon2997',
  export_only: true,
} as const;

export function amazonCapabilities(): AdapterCapabilities & { real_sandbox: boolean } {
  const exact = { include: 'exact', exclude: 'exact' } as const;
  return {
    geo: {
      country: exact, region: exact, city: exact, postal_list: exact,
      dma: { include: 'approximated', exclude: 'approximated', reason: 'DMA is matched by name; the DMA code cannot be checked on Amazon (UNVERIFIED)' },
      radius: { include: 'approximated', exclude: 'unsupported', reason: 'radius locations are BETA; an excluded radius is not supported (UNVERIFIED)' },
    },
    radius: { min_mi: RADIUS_MIN_MI, max_mi: RADIUS_MAX_MI, fan_out_per_rule: false },
    max_rules: 50,
    // One lookup call per code and the local pace is 60 calls a minute: keep a list small.
    max_postal_codes_per_rule: 50,
    max_fan_out: 1,
    audience_presence: {
      people_in_area: { fidelity: 'exact' },
      people_in_or_interested: { fidelity: 'approximated', reason: 'Amazon offers "current and home location" (MULTIPLE_SIGNALS), not "interested in"' },
    },
    languages: { fidelity: 'unsupported', reason: 'Amazon DSP has no audience language filter; enableLanguageTargeting only matches the creative language to the content' },
    platform_dry_run: false,
    native_idempotency: false,
    daily_overspend_factor: 1, // UNVERIFIED; the ad group budget is documented as a hard ceiling
    // Declared false on purpose: ADSP test accounts are allowlisted beta, so a sandbox lane is not treated as free of the global cap.
    // sandbox.ts reads this field.
    real_sandbox: false,
  };
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Wanted { negative: boolean; geoLocation: string; label: string; token?: string }

const dollars = (cents: number): number => Math.round(cents) / 100;
const wantKey = (negative: boolean, id: string): string => `${negative ? 'ne' : 'in'}|${id}`;
const rows = (j: any, key: string): Row[] => (Array.isArray(j?.[key]) ? j[key] : []); // eslint-disable-line @typescript-eslint/no-explicit-any

function toAdsError(e: unknown): AdsError {
  return e instanceof AdsError ? e : new AdsError('unknown', scrubAmazon(e instanceof Error ? e.message : String(e)), { platform: PLATFORM });
}

function statusOf(state: unknown): ObjectStatus {
  if (state === 'INACTIVE') return 'paused';
  if (state === 'ACTIVE') return 'active';
  return 'unknown'; // missing or new: not proven paused
}

/** Radius id map kept in the ad group `comments`: "[fr-geo <geoLocationId>=<10 hex>;...]". 255 characters, so at most 5 radius rules. */
const COMMENT_RE = /\[fr-geo ([^\]]*)\]/;
export function parseRadiusMap(comments: unknown): Map<string, string> {
  const m = new Map<string, string>(); // token -> geoLocationId
  const hit = typeof comments === 'string' ? COMMENT_RE.exec(comments) : null;
  for (const part of (hit?.[1] ?? '').split(';')) {
    const [id, hex] = part.split('=');
    if (/^[A-Za-z0-9_=+/-]{1,120}$/.test(id ?? '') && /^[0-9a-f]{10}$/.test(hex ?? '')) m.set(`radius:${hex}`, id);
  }
  return m;
}
export function formatRadiusMap(m: Map<string, string>): string {
  return `[fr-geo ${[...m.entries()].map(([token, id]) => `${id}=${token.replace('radius:', '')}`).join(';')}]`;
}

export class AmazonAdsAdapter implements AdsAdapter {
  readonly platform = PLATFORM;
  readonly pausableTypes = ['campaign', 'group'] as const;
  readonly channels = [CHANNEL] as const;
  readonly capabilities: AdapterCapabilities;
  readonly creativeRequirements = AMAZON_CREATIVE_REQUIREMENTS;
  private readonly client = new AmazonClient();
  private readonly enabled: boolean;

  constructor(opts: AmazonAdapterOptions = {}) {
    this.enabled = opts.enabled === true;
    this.capabilities = amazonCapabilities();
  }

  /** Creative slots a plan needs: the 16:9 video. Pure. Upload is not built (export only, see ad-specs). */
  requiredSlots(_plan: AdPlan): SlotSpecRef[] { return [...AMAZON_CREATIVE_REQUIREMENTS.slots]; }

  // ------------------------------------------------------------------ plumbing

  private async req(ctx: BaseContext & { account: { platform_account_id: string; env: 'sandbox' | 'production' } }, op: CallOp | null, plan_id: string | undefined, r: AmazonRequest): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (op) {
      if (!this.enabled) throw new AdsError('disabled', 'the Amazon adapter is switched off (AMAZON_ADS_ENABLED is not 1)', { platform: PLATFORM, code: 'adapter_off' });
      await (ctx as GuardedContext).guard({ op, platform: PLATFORM, plan_id });
    }
    return this.client.call(ctx, r, { limited: op !== null });
  }

  private ref(ctx: { account: { platform_account_id: string } }, type: PlatformRef['ref_type'], id: string, name: string, status: ObjectStatus, unit = 'u0'): PlatformRef {
    return { platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: type, platform_id: id, name, status, unit_key: unit };
  }

  /** Every page of a list call (POST .../list with nextToken). */
  private async pages(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id: string | undefined, path: string, key: string, body: Record<string, unknown>): Promise<Row[]> {
    const out: Row[] = [];
    let nextToken: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const j = await this.req(ctx, op, plan_id, { method: 'POST', path, json: { ...body, maxResults: 100, ...(nextToken ? { nextToken } : {}) } });
      out.push(...rows(j, key));
      nextToken = typeof j?.nextToken === 'string' && j.nextToken ? j.nextToken : undefined;
      if (!nextToken) return out;
    }
    throw new AdsError('permanent', `${path}: more than ${MAX_PAGES} pages; refusing to guess`, { platform: PLATFORM, code: 'too_many_pages' });
  }

  private listCampaigns(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id?: string, ids?: string[]): Promise<Row[]> {
    return this.pages(ctx, op, plan_id, '/dsp/v1/campaigns/list', 'campaigns', ids ? { campaignIdFilter: ids } : {});
  }
  private listAdGroups(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id?: string, filter?: { campaignIdFilter?: string[]; adGroupIdFilter?: string[] }): Promise<Row[]> {
    return this.pages(ctx, op, plan_id, '/dsp/v1/adGroups/list', 'adGroups', filter ?? {});
  }
  private async listLocationTargets(ctx: GuardedContext | KillContext, op: CallOp | null, plan_id: string | undefined, adGroupId: string): Promise<Row[]> {
    const out: Row[] = [];
    let nextToken: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const j = await this.req(ctx, op, plan_id, { method: 'POST', path: '/dsp/v1/targets/list', json: { filters: { adGroupIdFilter: [adGroupId], targetTypeFilter: ['LOCATION'] }, maxResults: 1000, ...(nextToken ? { nextToken } : {}) } });
      out.push(...rows(j, 'targets'));
      nextToken = typeof j?.nextToken === 'string' && j.nextToken ? j.nextToken : undefined;
      if (!nextToken) return out;
    }
    throw new AdsError('permanent', `targets/list: more than ${MAX_PAGES} pages; refusing to guess`, { platform: PLATFORM, code: 'too_many_pages' });
  }

  /** A 207 answer: any error item fails the call. A write that Amazon reports as a 5xx item may have landed, so it is 'unknown'. */
  private checkItems(j: any, what: string): void { // eslint-disable-line @typescript-eslint/no-explicit-any
    const errs = Array.isArray(j?.error) ? j.error : Array.isArray(j?.errors) ? j.errors : [];
    if (!errs.length) return;
    const e = errs[0];
    const sub = Array.isArray(e?.subErrors) ? e.subErrors[0] : Array.isArray(e?.errors) ? e.errors[0] : undefined;
    const status = Number(e?.statusCode) || 0;
    const msg = `${what}: ${[sub?.errorCode ?? sub?.code, sub?.errorMessage ?? sub?.message ?? e?.message].filter(Boolean).join(': ')}`.slice(0, 300);
    const kind = status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate' : status >= 500 ? 'unknown' : 'permanent';
    throw new AdsError(kind, scrubAmazon(`Amazon rejected ${errs.length} item(s): ${msg}`), { platform: PLATFORM, httpStatus: status || undefined, code: 'item_errors' });
  }

  private idFrom(j: any, key: string, what: string): string { // eslint-disable-line @typescript-eslint/no-explicit-any
    this.checkItems(j, what);
    const id = rows(j, 'success')[0]?.[key];
    if (typeof id !== 'string' || !id) throw new AdsError('unknown', `Amazon created ${what} but the answer had no id; look it up by name`, { platform: PLATFORM, code: 'no_id' });
    return id;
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
    if (!KPI[plan.objective_type]) out.push({ code: 'bad_objective', message: `objective "${plan.objective_type}" is not mapped to an Amazon KPI (${Object.keys(KPI).join(', ')})` });
    if (plan.special_ad_categories.length > 0) out.push({ code: 'special_ad_category_unsupported', message: 'the Amazon adapter has no special ad category field; such plans are refused' });
    if (plan.geo.rules.filter((r) => r.kind === 'radius').length > MAX_RADIUS_RULES) out.push({ code: 'too_many_radius_rules', message: `at most ${MAX_RADIUS_RULES} radius rules (their ids are kept in the 255-character ad group comment)` });
    if (plan.budget.kind === 'daily' && plan.budget.amount_cents < 100) out.push({ code: 'daily_budget_below_one_dollar', message: 'a daily cap on Amazon must be at least 1 USD (budgetCaps amount minimum 1)' });
    return out;
  }

  describeCost(plan: AdPlan, _resolved?: ResolvedGeo): CostEstimate {
    return evaluateCost(plan, this.capabilities);
  }

  async validate(plan: AdPlan, resolved: ResolvedGeo, ctx: GuardedContext): Promise<ValidationReport> {
    const rep = validateLocal(plan, resolved, this.capabilities, this.channels, 'not_available');
    const issues = [...rep.issues];
    for (const i of this.planIssues(plan)) issues.push({ code: i.code, severity: 'error', message: i.message });
    if (ctx.credentials) for (const m of this.missingSettings(ctx.credentials)) issues.push({ code: 'missing_setting', severity: 'error', message: m });
    return { ok: !issues.some((i) => i.severity === 'error'), issues, platform_dry_run: 'not_available' };
  }

  /** Settings the campaign and ad group need that are not in the plan. They live in the secret. */
  private missingSettings(c: Readonly<Record<string, string>>): string[] {
    const out: string[] = [];
    for (const k of ['profile_id', 'advertiser_id', 'advertised_product_category_id']) if (!c[k]) out.push(`credentials need ${k}`);
    const bid = Number(c.base_bid);
    if (!(bid > 0)) out.push('credentials need base_bid (USD per 1,000 impressions, greater than 0)');
    return out;
  }

  // ------------------------------------------------------------------ resolve

  async resolve(geo: GeoTargeting, ctx: GuardedContext): Promise<ResolvedGeo> {
    const cache = new Map<string, AmazonPlace[]>();
    const lookup = async (q: string): Promise<AmazonPlace[]> => {
      const hit = cache.get(q);
      if (hit) return hit;
      const found: AmazonPlace[] = [];
      let nextToken: string | undefined;
      for (let i = 0; i < 5; i++) {
        const j = await this.req(ctx, 'resolve', undefined, { method: 'GET', path: '/dsp/geoLocations', query: { textQuery: q, maxResults: 100, ...(nextToken ? { nextToken } : {}) } });
        for (const g of rows(j, 'geoLocations')) if (typeof g?.id === 'string' && typeof g?.name === 'string' && typeof g?.category === 'string') found.push({ id: g.id, name: g.name, category: g.category });
        nextToken = typeof j?.nextToken === 'string' && j.nextToken ? j.nextToken : undefined;
        if (!nextToken) break;
      }
      cache.set(q, found);
      return found;
    };
    const rules = [];
    for (const r of geo.rules) rules.push(await resolveRule(r, lookup));
    const pv = this.capabilities.audience_presence[geo.audience_presence];
    return finishResolved({
      platform: PLATFORM,
      geo_hash: geoHash(geo),
      rules,
      audience_presence: { value: geo.audience_presence, fidelity: pv.fidelity, platform_value: PRESENCE_SIGNAL[geo.audience_presence] },
      resolved_at: ctx.now().toISOString(),
    });
  }

  // ------------------------------------------------------------------ create

  private preflight(plan: AdPlan, resolved: ResolvedGeo, ctx: GuardedContext): void {
    assertCreatable(plan, resolved, this.capabilities, this.channels);
    assertLane(plan, ctx.account);
    const refuse = (m: string, code: string) => { throw new AdsError('refused', m, { platform: PLATFORM, code }); };
    const issues = this.planIssues(plan);
    if (issues.length) refuse(issues.map((i) => i.message).join('; '), issues[0].code);
    if (!ctx.credentials) refuse('credentials are missing', 'no_credentials');
    const missing = this.missingSettings(ctx.credentials!);
    if (missing.length) refuse(missing.join('; '), 'missing_setting');
    const cost = this.describeCost(plan, resolved);
    if (cost.worst_case_total_cents > plan.max_total_cents) refuse(`worst case ${cost.worst_case_total_cents} cents is over max_total_cents ${plan.max_total_cents}`, 'over_cap');
  }

  /** The targets one ad group must hold. Radius places carry a token until create() has made the geo location. Pure. */
  private wanted(plan: AdPlan, resolved: ResolvedGeo, radiusIds: Map<string, string>): Wanted[] {
    const byId = new Map(resolved.rules.map((r) => [r.rule_id, r]));
    const seen = new Set<string>();
    const out: Wanted[] = [];
    for (const rule of plan.geo.rules) {
      for (const p of byId.get(rule.id)?.places ?? []) {
        const isRadius = p.platform_type === RADIUS_PENDING;
        const id = isRadius ? radiusIds.get(p.platform_id) : p.platform_id;
        if (!id) continue; // a radius not made yet; ensureRadius() runs first and fills the map
        const negative = rule.mode === 'exclude';
        const k = wantKey(negative, id);
        if (!seen.has(k)) { seen.add(k); out.push({ negative, geoLocation: id, label: p.platform_label, ...(isRadius ? { token: p.platform_id } : {}) }); }
      }
    }
    return out;
  }

  private radiusTokens(resolved: ResolvedGeo): Array<{ token: string; rule_id: string }> {
    const out: Array<{ token: string; rule_id: string }> = [];
    for (const r of resolved.rules) for (const p of r.places) if (p.platform_type === RADIUS_PENDING) out.push({ token: p.platform_id, rule_id: r.rule_id });
    return out;
  }

  /**
   * Make the radius geo locations this ad group needs and remember their ids in the ad group comment.
   * Create is NOT idempotent on Amazon (every call is a new id), so a radius whose id is already in the comment is never made again.
   * A crash between the create and the comment write leaves an inert, unattached geo location; a replay makes another.
   */
  private async ensureRadius(ctx: CreateContext, plan: AdPlan, resolved: ResolvedGeo, adGroupId: string, comments: unknown): Promise<Map<string, string>> {
    const known = parseRadiusMap(comments);
    const need = this.radiusTokens(resolved).filter((t) => !known.has(t.token));
    if (!need.length) return known;
    const rulesById = new Map(plan.geo.rules.map((r) => [r.id, r]));
    const seen = new Set<string>();
    const uniq = need.filter((n) => (seen.has(n.token) ? false : (seen.add(n.token), true)));
    const items = uniq.map((n) => {
      const r = rulesById.get(n.rule_id);
      if (!r || r.kind !== 'radius') throw new AdsError('refused', `rule ${n.rule_id} is not a radius rule`, { platform: PLATFORM, code: 'bad_radius' });
      return radiusBody(r.radius);
    });
    const j = await this.req(ctx, 'create', plan.id, { method: 'POST', path: '/adsApi/v1/create/geoLocations', api: 'ads_v1', json: { geoLocations: items } });
    this.checkItems(j, 'radius location');
    const made = rows(j, 'success');
    uniq.forEach((n, i) => {
      const hit = made.find((m) => m?.index === i) ?? made[i];
      const id = hit?.geoLocation?.geoLocationId;
      if (typeof id !== 'string' || !id) throw new AdsError('unknown', 'Amazon made a radius location but the answer had no id', { platform: PLATFORM, code: 'no_id' });
      known.set(n.token, id);
    });
    await this.req(ctx, 'create', plan.id, { method: 'PATCH', path: '/dsp/v1/adGroups', json: { adGroups: [{ adGroupId, comments: formatRadiusMap(known) }] } }).then((r) => this.checkItems(r, 'ad group comment'));
    return known;
  }

  async create(plan: AdPlan, resolved: ResolvedGeo, ctx: CreateContext): Promise<CreatedAd[]> {
    this.preflight(plan, resolved, ctx);
    const refs: PlatformRef[] = [];
    const name = buildAdName(plan, 'u0', NAME_MAX);
    const cost = this.describeCost(plan, resolved);
    const budgetCents = cost.units[0].budget_cents;
    let created = false;
    try {
      // Replay: reuse what an earlier try already made (matched by the name tag), make only what is missing.
      const existing = (await this.listCampaigns(ctx, 'create', plan.id)).find((c) => nameBelongsToPlan(String(c.name), plan) && parseAdName(String(c.name))?.unit_key === 'u0');
      let campaign: PlatformRef;
      if (existing) {
        campaign = this.ref(ctx, 'campaign', String(existing.campaignId), String(existing.name), statusOf(existing.state));
      } else {
        const j = await this.req(ctx, 'create', plan.id, { method: 'POST', path: '/dsp/v1/campaigns', json: { campaigns: [this.campaignBody(plan, name, cost, ctx.credentials!)] } });
        campaign = this.ref(ctx, 'campaign', this.idFrom(j, 'campaignId', 'a campaign'), name, 'paused');
        refs.push(campaign); created = true;
        await ctx.onRef(campaign);
      }
      const groupRow = existing ? (await this.listAdGroups(ctx, 'create', plan.id, { campaignIdFilter: [campaign.platform_id] }))[0] : undefined;
      let group: PlatformRef;
      if (groupRow) {
        group = this.ref(ctx, 'group', String(groupRow.adGroupId), String(groupRow.name), statusOf(groupRow.state));
      } else {
        const j = await this.req(ctx, 'create', plan.id, { method: 'POST', path: '/dsp/v1/adGroups', json: { adGroups: [this.adGroupBody(plan, resolved, name, campaign.platform_id, cost, ctx.credentials!)] } });
        group = this.ref(ctx, 'group', this.idFrom(j, 'adGroupId', 'an ad group'), name, 'paused');
        refs.push(group); created = true;
        await ctx.onRef(group);
      }
      const radiusBefore = parseRadiusMap(groupRow?.comments);
      const radiusIds = await this.ensureRadius(ctx, plan, resolved, group.platform_id, groupRow?.comments);
      if (radiusIds.size > radiusBefore.size) created = true;
      const have = groupRow ? await this.listLocationTargets(ctx, 'create', plan.id, group.platform_id) : [];
      const haveKeys = new Set(have.map((t) => wantKey(t.negative === true, String(t.targetDetails?.locationTarget?.geoLocation))));
      const missing = this.wanted(plan, resolved, radiusIds).filter((w) => !haveKeys.has(wantKey(w.negative, w.geoLocation)));
      if (missing.length) { await this.addTargets(ctx, plan.id, group.platform_id, missing, 'create'); created = true; }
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

  /** Total spend the flight may reach: never above max_total_cents, and for a daily plan never above the days times the daily amount. */
  private flightCents(plan: AdPlan, cost: CostEstimate): number {
    return plan.budget.kind === 'daily' ? Math.min(cost.worst_case_total_cents, plan.max_total_cents) : Math.min(cost.units[0].budget_cents, plan.max_total_cents);
  }

  private campaignBody(plan: AdPlan, name: string, cost: CostEstimate, creds: Readonly<Record<string, string>>): Row {
    return {
      advertiserId: creds.advertiser_id,
      name,
      country: 'US',
      flights: { flights: [{ startDateTime: plan.schedule.start_at, endDateTime: plan.schedule.end_at, budgetAmount: dollars(this.flightCents(plan, cost)) }] },
      // UNCAPPED frequency = no cap on impressions per user; spend is bounded by the flight budget and the daily cap, not by frequency.
      frequencies: [{ frequencyType: 'UNCAPPED' }],
      optimization: { bidStrategy: 'SPEND_BUDGET_IN_FULL', goalSetting: { kpi: KPI[plan.objective_type] } },
      ...(plan.budget.kind === 'daily' ? { budgetCaps: [{ recurrenceTimePeriod: 'DAILY', amount: dollars(plan.budget.amount_cents) }] } : {}),
    };
  }

  private adGroupBody(plan: AdPlan, resolved: ResolvedGeo, name: string, campaignId: string, cost: CostEstimate, creds: Readonly<Record<string, string>>): Row {
    return {
      campaignId,
      name,
      inventoryType: 'ONLINE_VIDEO',
      advertisedProductCategoryIds: [creds.advertised_product_category_id],
      creativeRotationType: 'RANDOM',
      frequencies: [{ frequencyType: 'UNCAPPED' }],
      pacing: { deliveryProfile: 'EVEN', catchUpBoostPercentage: 0 },
      optimization: { bidStrategy: 'SPEND_BUDGET_IN_FULL', automateBudgetAllocation: false },
      bid: { baseBid: Number(creds.base_bid) },
      budgetAmount: dollars(this.flightCents(plan, cost)),
      ...(plan.budget.kind === 'daily' ? { budgetCaps: [{ recurrenceTimePeriod: 'DAILY', amount: dollars(plan.budget.amount_cents) }] } : {}),
      startDateTime: plan.schedule.start_at,
      endDateTime: plan.schedule.end_at,
      targetingSettings: {
        amazonViewability: { viewabilityTier: 'ALL_TIERS', includeUnmeasurableImpressions: false },
        timeZoneType: 'VIEWER',
        userLocationSignal: resolved.audience_presence.platform_value ?? PRESENCE_SIGNAL[plan.geo.audience_presence],
      },
    };
  }

  private async addTargets(ctx: GuardedContext, planId: string, adGroupId: string, add: Wanted[], op: CallOp): Promise<void> {
    for (let i = 0; i < add.length; i += TARGET_BATCH) {
      const chunk = add.slice(i, i + TARGET_BATCH);
      const j = await this.req(ctx, op, planId, {
        method: 'POST', path: '/dsp/v1/targets',
        json: { targets: chunk.map((w) => ({ adGroupId, adProduct: 'AMAZON_DSP', negative: w.negative, state: 'ENABLED', targetDetails: { locationTarget: { geoLocation: w.geoLocation, targetType: 'LOCATION' } } })) },
      });
      this.checkItems(j, 'location targets');
    }
  }

  // ------------------------------------------------------------------ find / read back / replace

  async findByName(plan: AdPlan, ctx: ReadContext): Promise<CreatedAd[]> {
    const camps = (await this.listCampaigns(ctx, 'find_by_name', plan.id)).filter((c) => nameBelongsToPlan(String(c.name), plan) && parseAdName(String(c.name))?.unit_key === 'u0');
    const out: CreatedAd[] = [];
    const cost = this.describeCost(plan);
    for (const c of camps) {
      const campaign = this.ref(ctx, 'campaign', String(c.campaignId), String(c.name), statusOf(c.state));
      const g = (await this.listAdGroups(ctx, 'find_by_name', plan.id, { campaignIdFilter: [String(c.campaignId)] }))[0];
      const refs = [campaign, ...(g ? [this.ref(ctx, 'group', String(g.adGroupId), String(g.name), statusOf(g.state))] : [])];
      out.push({ plan_id: plan.id, platform: PLATFORM, unit_key: 'u0', name: String(c.name), root: campaign, refs, geo_rule_ids: plan.geo.rules.map((r) => r.id), budget_cents: cost.units[0].budget_cents, status: 'paused', newly_created: false });
    }
    return out;
  }

  async readBack(ad: CreatedAd, ctx: ReadContext): Promise<StoredGeo> {
    const camp = (await this.listCampaigns(ctx, 'read_back', ad.plan_id, [ad.root.platform_id]))[0];
    const groupId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    const group = groupId ? (await this.listAdGroups(ctx, 'read_back', ad.plan_id, { adGroupIdFilter: [groupId] }))[0] : undefined;
    const targets = groupId ? await this.listLocationTargets(ctx, 'read_back', ad.plan_id, groupId) : [];
    const idToToken = new Map([...parseRadiusMap(group?.comments)].map(([token, id]) => [id, token]));
    const statuses: StoredGeo['statuses'] = [{ ref_type: 'campaign', platform_id: ad.root.platform_id, status: camp ? statusOf(camp.state) : 'unknown' }];
    statuses.push(groupId ? { ref_type: 'group', platform_id: groupId, status: group ? statusOf(group.state) : 'unknown' } : { ref_type: 'group', platform_id: 'missing', status: 'unknown' });
    return {
      platform: PLATFORM,
      unit_key: ad.unit_key,
      rules: targets.map((t) => {
        const id = String(t.targetDetails?.locationTarget?.geoLocation);
        const token = idToToken.get(id);
        return { mode: t.negative === true ? 'exclude' as const : 'include' as const, platform_id: token ?? id, platform_type: token ? RADIUS_PENDING : 'LOCATION' };
      }),
      ...(typeof group?.targetingSettings?.userLocationSignal === 'string' ? { audience_presence: String(group.targetingSettings.userLocationSignal) } : {}),
      statuses,
      ...(typeof group?.budgetAmount === 'number' ? { budget_cents: Math.round(group.budgetAmount * 100) } : {}),
    };
  }

  async replaceGeo(ad: CreatedAd, plan: AdPlan, resolved: ResolvedGeo, ctx: ReplaceContext): Promise<void> {
    this.preflight(plan, resolved, ctx);
    const groupId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    if (!groupId) throw new AdsError('refused', 'this unit has no ad group to change', { platform: PLATFORM, code: 'no_ad_group' });
    try {
      const group = (await this.listAdGroups(ctx, 'replace_geo', plan.id, { adGroupIdFilter: [groupId] }))[0];
      if (!group) throw new AdsError('permanent', `ad group ${groupId} not found on Amazon`, { platform: PLATFORM, code: 'not_found' });
      if (group.state === 'ACTIVE') throw new AdsError('refused', 'replaceGeo only changes a paused ad group', { platform: PLATFORM, code: 'not_paused' });
      const radiusIds = await this.ensureRadius(ctx, plan, resolved, groupId, group.comments);
      const have = await this.listLocationTargets(ctx, 'replace_geo', plan.id, groupId);
      const want = this.wanted(plan, resolved, radiusIds);
      const wantKeys = new Set(want.map((w) => wantKey(w.negative, w.geoLocation)));
      const haveKeys = new Set(have.map((t) => wantKey(t.negative === true, String(t.targetDetails?.locationTarget?.geoLocation))));
      // New targets first, old ones after: if the add fails nothing was removed. The ad group is INACTIVE the whole time.
      const add = want.filter((w) => !haveKeys.has(wantKey(w.negative, w.geoLocation)));
      if (add.length) await this.addTargets(ctx, plan.id, groupId, add, 'replace_geo');
      const stale = have.filter((t) => !wantKeys.has(wantKey(t.negative === true, String(t.targetDetails?.locationTarget?.geoLocation)))).map((t) => String(t.targetId)).filter(Boolean);
      for (let i = 0; i < stale.length; i += TARGET_BATCH) {
        this.checkItems(await this.req(ctx, 'replace_geo', plan.id, { method: 'POST', path: '/dsp/v1/targets/delete', json: { targetIds: stale.slice(i, i + TARGET_BATCH) } }), 'target delete');
      }
      const signal = resolved.audience_presence.platform_value;
      if (signal && group.targetingSettings?.userLocationSignal !== signal) {
        this.checkItems(await this.req(ctx, 'replace_geo', plan.id, { method: 'PATCH', path: '/dsp/v1/adGroups', json: { adGroups: [{ adGroupId: groupId, targetingSettings: { userLocationSignal: signal } }] } }), 'ad group signal');
      }
    } catch (e) {
      throw toAdsError(e);
    }
  }

  // ------------------------------------------------------------------ activate / kill path

  async activate(ad: CreatedAd, ctx: ActivateContext): Promise<void> {
    if (!ctx.goLiveAuditId) throw new AdsError('refused', 'activate needs the go-live audit id', { platform: PLATFORM, code: 'no_audit_id' });
    const groupId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    if (!groupId) throw new AdsError('refused', 'this unit has no ad group to activate', { platform: PLATFORM, code: 'no_ad_group' });
    // Ad group first, campaign last: the campaign switch is the one that lets delivery start.
    this.checkItems(await this.req(ctx, 'activate', ad.plan_id, { method: 'PATCH', path: '/dsp/v1/adGroups', json: { adGroups: [{ adGroupId: groupId, state: 'ACTIVE' }] } }), 'ad group activate');
    this.checkItems(await this.req(ctx, 'activate', ad.plan_id, { method: 'PATCH', path: '/dsp/v1/campaigns', json: { campaigns: [{ campaignId: ad.root.platform_id, state: 'ACTIVE' }] } }), 'campaign activate');
  }

  /** Set state INACTIVE on ids, in chunks. Kill path: no guard, no throttle. Returns the ids that failed with their error. */
  private async deactivate(ctx: KillContext, kind: 'campaign' | 'group', ids: string[]): Promise<Map<string, unknown>> {
    const failed = new Map<string, unknown>();
    const size = kind === 'campaign' ? CAMPAIGN_PATCH_MAX : ADGROUP_PATCH_MAX;
    for (let i = 0; i < ids.length; i += size) {
      const chunk = ids.slice(i, i + size);
      try {
        const j = await this.req(ctx, null, undefined, {
          method: 'PATCH', path: kind === 'campaign' ? '/dsp/v1/campaigns' : '/dsp/v1/adGroups',
          json: kind === 'campaign' ? { campaigns: chunk.map((campaignId) => ({ campaignId, state: 'INACTIVE' })) } : { adGroups: chunk.map((adGroupId) => ({ adGroupId, state: 'INACTIVE' })) },
        });
        // Per-item errors: the item index says which id failed.
        const errs = Array.isArray(j?.error) ? j.error : [];
        for (const e of errs) {
          const id = chunk[Number(e?.index)];
          if (id) failed.set(id, new AdsError('permanent', `Amazon refused to pause ${kind} ${id}: ${e?.subErrors?.[0]?.errorMessage ?? 'error'}`, { platform: PLATFORM, httpStatus: Number(e?.statusCode) || undefined }));
        }
      } catch (e) { for (const id of chunk) failed.set(id, e); }
    }
    return failed;
  }

  async pause(refs: PlatformRef[], ctx: KillContext): Promise<PauseResult> {
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const fail = (id: string, e: unknown) => res.failed.push({ platform_id: id, error: this.classify(e) });
    for (const kind of ['group', 'campaign'] as const) { // ad groups first: the weakest link is paused before the campaign
      const mine = refs.filter((r) => r.ref_type === kind);
      for (const r of mine.filter((x) => x.account_id !== ctx.account.platform_account_id)) fail(r.platform_id, new AdsError('refused', 'ref belongs to another account', { platform: PLATFORM }));
      const ok = mine.filter((x) => x.account_id === ctx.account.platform_account_id);
      for (let i = 0; i < ok.length; i += 100) {
        const chunk = ok.slice(i, i + 100);
        let found: Row[];
        try {
          found = kind === 'campaign' ? await this.listCampaigns(ctx, null, undefined, chunk.map((c) => c.platform_id)) : await this.listAdGroups(ctx, null, undefined, { adGroupIdFilter: chunk.map((c) => c.platform_id) });
        } catch (e) { for (const c of chunk) fail(c.platform_id, e); continue; }
        const byId = new Map(found.map((x) => [String(kind === 'campaign' ? x.campaignId : x.adGroupId), x]));
        const toPause: PlatformRef[] = [];
        for (const c of chunk) {
          const row = byId.get(c.platform_id);
          if (!row) { fail(c.platform_id, new AdsError('permanent', `${kind} ${c.platform_id} not found on Amazon`, { platform: PLATFORM, code: 'not_found' })); continue; }
          if (row.state === 'INACTIVE') { res.already_paused++; continue; }
          toPause.push(c);
        }
        const failed = await this.deactivate(ctx, kind, toPause.map((c) => c.platform_id));
        for (const c of toPause) { if (failed.has(c.platform_id)) fail(c.platform_id, failed.get(c.platform_id)); else res.paused.push({ ...c, status: 'paused' }); }
      }
    }
    return res;
  }

  /** Every ACTIVE campaign and ACTIVE ad group in the account, ours or not. Whether a campaign switch stops its ad groups is UNVERIFIED, so both are listed. */
  async listActive(ctx: KillContext): Promise<ActiveObject[]> {
    const out: ActiveObject[] = [];
    const add = (type: 'campaign' | 'group', id: string, name: string) => out.push({ platform: PLATFORM, account_id: ctx.account.platform_account_id, platform_id: id, ref_type: type, name, plan_short_id: parseAdName(name)?.plan_short_id ?? null });
    for (const c of await this.listCampaigns(ctx, null)) if (c.state === 'ACTIVE') add('campaign', String(c.campaignId), String(c.name));
    for (const g of await this.listAdGroups(ctx, null)) if (g.state === 'ACTIVE') add('group', String(g.adGroupId), String(g.name));
    return out;
  }

  async pauseAll(ctx: KillContext): Promise<PauseResult> {
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const active = await this.listActive(ctx);
    for (const kind of ['group', 'campaign'] as const) {
      const mine = active.filter((a) => a.ref_type === kind);
      const failed = await this.deactivate(ctx, kind, mine.map((a) => a.platform_id));
      for (const a of mine) {
        if (failed.has(a.platform_id)) { res.failed.push({ platform_id: a.platform_id, error: this.classify(failed.get(a.platform_id)) }); continue; }
        res.paused.push(this.ref(ctx, kind, a.platform_id, a.name, 'paused', parseAdName(a.name)?.unit_key ?? 'ext'));
        if (a.plan_short_id === null) res.foreign_paused.push(a);
      }
    }
    return res;
  }

  classify(err: unknown): ClassifiedError {
    const c = classifyUnknown(err);
    return { ...c, message: scrubAmazon(c.message) };
  }
}
