/**
 * Google Ads adapter for DEMAND GEN campaigns (they serve on YouTube, plus Discover, Gmail, Maps, Display).
 *
 * Why Demand Gen: the Google Ads API cannot create or change classic YouTube Video campaigns (read and
 * report only). Demand Gen has full create and manage support. A plan on any other channel is refused.
 *
 * Safety properties:
 *  - Everything is PAUSED (campaign and ad group). Nothing here makes an ad, so nothing can serve.
 *  - create() sends budget + campaign + ad group + geo criteria in ONE atomic GoogleAdsService.Mutate
 *    (partialFailure=false). A campaign can therefore never exist without its geo (no geo = worldwide).
 *  - The platform hard stop is set on every campaign: an end date, and for lifetime plans a campaign total budget.
 *  - geoTargetTypeSetting is always sent (Google's default is PRESENCE_OR_INTEREST, the widest).
 *  - The customer must be a test account when plan.account.env is 'sandbox' and a real one when 'production'.
 *  - Kill path (pause, pauseAll, listActive): no guard, no ops-budget refusal.
 *
 * Auth: OAuth refresh token only. No developer token (sunset 2026-09-09). Access level is per Cloud project;
 * Explorer (2,880 ops/day on production) is enough.
 */
import {
  AdsError, assertCreatable, assertLane, buildAdName, classifyUnknown, evaluateCost, evaluateSupport, finishResolved, flightDays, geoHash, nameBelongsToPlan, parseAdName, planFanOut,
  planShortId, validateLocal,
} from '@frys/ads-core';
import type {
  ActivateContext, ActiveObject, AdapterCapabilities, AdPlan, AdsAdapter, CallOp, ClassifiedError, CostEstimate, CreateContext, CreatedAd, GeoTargeting, GuardedContext, KillContext,
  PauseResult, PlatformRef, ReadContext, CreativeVariant, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative, ReplaceContext, ResolveContext, ResolvedGeo, ResolvedRule, StoredGeo, StoredRule, SupportReport, ValidateContext, ValidationReport,
} from '@frys/ads-core';
import { GoogleClient, failureErrors, gaql, type Json } from './api.js';
import { addDays, criterionFor, localDate, lookupsFor, matchSuggestion, placeOfCriterion, radiusPlace, SUGGEST_BATCH, type Suggestion } from './geo.js';
import { OpsBudget } from './ops.js';
import { googleRequiredSlots, readBackGoogleCreative, uploadGoogleCreative } from './creative.js';
import type { GoogleCreativeEnv } from './creative.js';
import { YouTubeUploader } from './youtube/index.js';

const PLATFORM = 'google_ads' as const;
export const CHANNELS = ['demand_gen'] as const;

/** Plan placements -> Demand Gen channel controls. Default (none given) is YouTube only. */
const PLACEMENT_FIELDS: Record<string, string> = {
  youtube_in_feed: 'youtubeInFeed', youtube_in_stream: 'youtubeInStream', youtube_shorts: 'youtubeShorts', discover: 'discover', gmail: 'gmail', maps: 'maps', display: 'display',
};
const DEFAULT_PLACEMENTS = ['youtube_in_feed', 'youtube_in_stream', 'youtube_shorts'];

export const CAPABILITIES: AdapterCapabilities = {
  geo: {
    country: { include: 'exact', exclude: 'exact' },
    region: { include: 'exact', exclude: 'exact' },
    city: { include: 'exact', exclude: 'exact' },
    postal_list: { include: 'exact', exclude: 'exact' },
    dma: { include: 'approximated', exclude: 'unsupported', reason: 'Google DMA ids are its own geo target constants matched by name, not Nielsen codes; excludes must be exact' },
    radius: { include: 'exact', exclude: 'unsupported', reason: 'Google proximity targets cannot be excluded' },
  },
  // shortcut: Google's real radius limits and per-campaign location limits were not read; the neutral 1 to 50 mi and these caps are used. Check on the first real test.
  radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: false },
  max_rules: 50,
  max_postal_codes_per_rule: 500,
  max_fan_out: 1,
  audience_presence: {
    people_in_area: { fidelity: 'approximated', reason: 'Google PRESENCE means people likely in, or regularly in, the area; it is not strictly people there right now' },
    people_in_or_interested: { fidelity: 'exact', reason: 'PRESENCE_OR_INTEREST' },
  },
  languages: { fidelity: 'unsupported', reason: 'language criteria for Demand Gen are not built in this adapter yet' },
  platform_dry_run: true,
  native_idempotency: false,
  // Demand Gen has a per-currency daily minimum (docs: for example 5 USD; read it from CurrencyConstant on v26). Unknown here, so validate_only reports it.
  daily_overspend_factor: 2, // Google Help: a campaign can spend up to 2x its average daily budget on one day
  placements: Object.keys(PLACEMENT_FIELDS),
};

export interface GoogleAdapterOptions {
  /** YouTube unlisted uploader (own quota ledger). Default: in-memory quota of 90 inserts a day. */
  youtube?: YouTubeUploader;
  /**
   * Where geo criteria live. 'campaign' sends upgradedTargeting=false on the campaign (campaign-level geo, one
   * atomic campaignCriteria change). 'ad_group' keeps Google's default (upgradedTargeting=true) and puts geo on the ad group.
   * UNVERIFIED which one Demand Gen accepts today; validate_only on a real account answers it.
   */
  geoLevel?: 'campaign' | 'ad_group';
  budget?: OpsBudget;
}

interface CustomerInfo { currency: string; timeZone: string; test: boolean }
const err = (kind: 'refused' | 'permanent', m: string, code: string) => new AdsError(kind, m, { platform: PLATFORM, code });

export function customerIdOf(account: { platform_account_id: string }): string {
  const id = account.platform_account_id.replace(/-/g, '');
  if (!/^\d{10}$/.test(id)) throw err('refused', 'Google customer id must be 10 digits', 'bad_customer_id');
  return id;
}
const idOf = (resourceName: string) => resourceName.split('/').pop() ?? '';
const microsToCents = (m: unknown) => Math.round(Number(m) / 10_000);
const centsToMicros = (c: number) => String(c * 10_000);
const numeric = (id: string) => { if (!/^\d+$/.test(id)) throw err('permanent', 'platform id is not numeric', 'bad_id'); return id; };

function extraIssues(plan: AdPlan): Array<{ code: string; message: string }> {
  const out: Array<{ code: string; message: string }> = [];
  if (plan.special_ad_categories.length > 0) out.push({ code: 'special_ad_category_unsupported', message: 'plans with a special ad category are not built for Google (its own housing, credit, employment and political rules apply)' });
  if (!/^\d{10}$/.test(String(plan.account.platform_account_id).replace(/-/g, ''))) out.push({ code: 'bad_customer_id', message: 'Google customer id must be 10 digits' });
  return out;
}

export class GoogleAdsAdapter implements AdsAdapter {
  readonly platform = PLATFORM;
  readonly pausableTypes = ['campaign'] as const; // group refs are covered by their campaign
  readonly channels = CHANNELS;
  readonly capabilities = CAPABILITIES;
  private readonly client: GoogleClient;
  private readonly geoLevel: 'campaign' | 'ad_group';
  private readonly youtube: YouTubeUploader;
  private readonly customers = new Map<string, CustomerInfo>();

  constructor(opts: GoogleAdapterOptions = {}) {
    this.client = new GoogleClient(opts.budget ?? new OpsBudget());
    this.geoLevel = opts.geoLevel ?? 'campaign';
    this.youtube = opts.youtube ?? new YouTubeUploader();
  }

  // ---------------------------------------------------------------- pure

  supports(plan: AdPlan): SupportReport {
    const sup = evaluateSupport(plan, CAPABILITIES, CHANNELS);
    const extra = extraIssues(plan);
    return extra.length ? { ...sup, plan_issues: [...sup.plan_issues, ...extra], unsupported: true } : sup;
  }

  describeCost(plan: AdPlan, resolved?: ResolvedGeo): CostEstimate {
    const cost = evaluateCost(plan, CAPABILITIES);
    const places = resolved ? resolved.rules.reduce((s, r) => s + r.places.length, 0) : plan.geo.rules.length;
    const ops = 2 + (3 + places); // customer lookup + name lookup + (budget, campaign, ad group + one per place)
    cost.warnings.push(`about ${ops} Google Ads API operations per create (Explorer allows 2,880 a day on production accounts)`);
    cost.warnings.push('Google can spend up to 2x a daily budget on one day; the worst case above includes that');
    if (plan.budget.kind === 'lifetime') cost.warnings.push('lifetime plans use a Google campaign total budget; whether it can overdeliver is not verified');
    return cost;
  }

  classify(e: unknown): ClassifiedError { return classifyUnknown(e); }

  // ---------------------------------------------------------------- creatives (assets only, linked to no ad)

  requiredSlots(plan: AdPlan): SlotSpecRef[] { return googleRequiredSlots(plan); }

  uploadCreative(plan: AdPlan, variant: CreativeVariant, ctx: UploadContext): Promise<UploadedCreative> {
    return uploadGoogleCreative(plan, variant, ctx, this.creativeEnv());
  }

  readBackCreative(up: UploadedCreative, ctx: ReadContext): Promise<StoredCreative> {
    return readBackGoogleCreative(up, ctx, this.creativeEnv());
  }

  private creativeEnv(): GoogleCreativeEnv {
    return {
      call: (ctx, op, planId, path, body, ops, mutating) => this.guarded(ctx, op, planId, path, body, ops, mutating),
      query: (ctx, op, planId, cid, q) => this.query(ctx, op, planId, cid, q),
      customer: async (ctx, op, planId) => ({ cid: (await this.customer(ctx, op, planId)).cid }),
      youtube: this.youtube,
    };
  }

  // ---------------------------------------------------------------- request helpers

  private async guarded(ctx: GuardedContext, op: CallOp, planId: string | undefined, path: string, body: Json, ops: number, mutating: boolean): Promise<Json> {
    await ctx.guard({ op, platform: PLATFORM, plan_id: planId });
    return this.client.call(ctx, { path, body, ops, mutating });
  }
  private async query(ctx: GuardedContext, op: CallOp, planId: string | undefined, cid: string, gaqlText: string): Promise<Json[]> {
    await ctx.guard({ op, platform: PLATFORM, plan_id: planId });
    return gaql(this.client, ctx, cid, gaqlText);
  }

  private async customer(ctx: GuardedContext, op: CallOp, planId: string | undefined): Promise<{ cid: string; info: CustomerInfo }> {
    const cid = customerIdOf(ctx.account);
    const key = `${cid}|${ctx.account.env}`;
    let info = this.customers.get(key);
    if (!info) {
      const rows = await this.query(ctx, op, planId, cid, 'SELECT customer.currency_code, customer.time_zone, customer.test_account FROM customer LIMIT 1');
      const c = rows[0]?.customer;
      if (!c) throw err('permanent', 'Google returned no customer row', 'no_customer');
      info = { currency: String(c.currencyCode), timeZone: String(c.timeZone), test: c.testAccount === true };
      this.customers.set(key, info);
    }
    if (info.test !== (ctx.account.env === 'sandbox')) {
      throw err('refused', `account is ${info.test ? 'a Google test account' : 'a real Google account'} but the lane is ${ctx.account.env}`, 'lane_mismatch');
    }
    if (info.currency !== 'USD') throw err('refused', `account currency is ${info.currency}; money is handled in USD only`, 'bad_currency');
    return { cid, info };
  }

  // ---------------------------------------------------------------- resolve

  async resolve(geo: GeoTargeting, ctx: ResolveContext): Promise<ResolvedGeo> {
    const lookups = geo.rules.flatMap((r) => (CAPABILITIES.geo[r.kind][r.mode] === 'unsupported' ? [] : lookupsFor(r)));
    const byCountry = new Map<string, Map<string, string>>();
    for (const l of lookups) {
      const m = byCountry.get(l.country) ?? new Map<string, string>();
      m.set(l.name.toLowerCase(), l.name);
      byCountry.set(l.country, m);
    }
    const suggestions: Suggestion[] = [];
    for (const [country, names] of byCountry) {
      const all = [...names.values()];
      for (let i = 0; i < all.length; i += SUGGEST_BATCH) {
        const j = await this.guarded(ctx, 'resolve', undefined, '/geoTargetConstants:suggest', { locale: 'en', countryCode: country, locationNames: { names: all.slice(i, i + SUGGEST_BATCH) } }, 1, false);
        suggestions.push(...((j.geoTargetConstantSuggestions as Suggestion[] | undefined) ?? []));
      }
    }
    const rules: ResolvedRule[] = geo.rules.map((r) => {
      const base = { rule_id: r.id, mode: r.mode, kind: r.kind };
      const cap = CAPABILITIES.geo[r.kind];
      const fid = r.mode === 'include' ? cap.include : cap.exclude;
      if (fid === 'unsupported') return { ...base, fidelity: 'unsupported' as const, places: [], note: cap.reason };
      if (r.kind === 'radius') return { ...base, fidelity: fid, places: [radiusPlace(r)] };
      const notes: string[] = [];
      const places = new Map<string, ResolvedRule['places'][number]>();
      for (const l of lookupsFor(r)) {
        const m = matchSuggestion(l, suggestions);
        if ('place' in m) places.set(m.place.platform_id, m.place); else notes.push(m.note);
      }
      if (notes.length) return { ...base, fidelity: 'unresolved' as const, places: [], note: notes.slice(0, 5).join('; ') };
      return { ...base, fidelity: fid, places: [...places.values()], ...(fid === 'approximated' && cap.reason ? { note: 'matched by name only' } : {}) };
    });
    const ap = CAPABILITIES.audience_presence[geo.audience_presence];
    return finishResolved({
      platform: PLATFORM,
      geo_hash: geoHash(geo),
      rules,
      audience_presence: { value: geo.audience_presence, fidelity: ap.fidelity, platform_value: geo.audience_presence === 'people_in_area' ? 'PRESENCE' : 'PRESENCE_OR_INTEREST' },
      ...(geo.languages?.length ? { languages: { values: geo.languages, fidelity: 'unsupported' as const } } : {}),
      resolved_at: ctx.now().toISOString(),
    });
  }

  // ---------------------------------------------------------------- build requests

  private customerTemp(cid: string, kind: string, n: number) { return `customers/${cid}/${kind}/${n}`; }

  /** The atomic create request for one unit. Pure. */
  private createOps(plan: AdPlan, resolved: ResolvedGeo, unitKey: string, cid: string, info: CustomerInfo): Json[] {
    const unit = planFanOut(plan, CAPABILITIES).find((u) => u.unit_key === unitKey)!;
    const cost = evaluateCost(plan, CAPABILITIES).units.find((u) => u.unit_key === unitKey)!;
    const name = buildAdName(plan, unitKey, 200);
    const budgetRn = this.customerTemp(cid, 'campaignBudgets', -1);
    const campaignRn = this.customerTemp(cid, 'campaigns', -2);
    const groupRn = this.customerTemp(cid, 'adGroups', -3);
    const days = flightDays(plan);
    // Hard stop at the platform: the flight ends on the plan's last day in the account's time zone, never later.
    const start = localDate(new Date(plan.schedule.start_at), info.timeZone);
    const end = addDays(start, days - 1);
    const placements = plan.placements?.length ? plan.placements : DEFAULT_PLACEMENTS;
    const selected: Record<string, boolean> = {};
    for (const p of placements) selected[PLACEMENT_FIELDS[p]] = true;
    const ap = resolved.audience_presence.platform_value ?? 'PRESENCE';
    const adGroupLevel = this.geoLevel === 'ad_group';
    const budget = plan.budget.kind === 'daily'
      ? { amountMicros: centsToMicros(cost.budget_cents) }
      : { period: 'CUSTOM_PERIOD', totalAmountMicros: centsToMicros(cost.budget_cents) };
    const ops: Json[] = [
      { campaignBudgetOperation: { create: { resourceName: budgetRn, name: `${name} budget`, explicitlyShared: false, deliveryMethod: 'STANDARD', ...budget } } },
      {
        campaignOperation: {
          create: {
            resourceName: campaignRn, name, status: 'PAUSED', advertisingChannelType: 'DEMAND_GEN', campaignBudget: budgetRn,
            targetSpend: {}, // Maximize Clicks: needs no conversion goals
            geoTargetTypeSetting: { positiveGeoTargetType: ap, negativeGeoTargetType: 'PRESENCE' },
            containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
            startDateTime: `${start} 00:00:00`, endDateTime: `${end} 23:59:59`,
            demandGenCampaignSettings: { upgradedTargeting: adGroupLevel },
          },
        },
      },
      { adGroupOperation: { create: { resourceName: groupRn, name: `${name} group`, status: 'PAUSED', campaign: campaignRn, demandGenAdGroupSettings: { channelControls: { selectedChannels: selected } } } } },
    ];
    ops.push(...this.criteriaCreates(unit.rules, resolved, adGroupLevel ? { adGroup: groupRn } : { campaign: campaignRn }));
    return ops;
  }

  private criteriaCreates(rules: AdPlan['geo']['rules'], resolved: ResolvedGeo, parent: { campaign: string } | { adGroup: string }): Json[] {
    const byId = new Map(resolved.rules.map((r) => [r.rule_id, r]));
    const out: Json[] = [];
    for (const rule of rules) {
      for (const place of byId.get(rule.id)?.places ?? []) {
        out.push('adGroup' in parent
          ? { adGroupCriterionOperation: { create: { adGroup: parent.adGroup, ...criterionFor(rule, place) } } }
          : { campaignCriterionOperation: { create: { campaign: parent.campaign, ...criterionFor(rule, place) } } });
      }
    }
    return out;
  }

  private refuseUnsafe(plan: AdPlan, resolved: ResolvedGeo, ctx: { account: GuardedContext['account'] }): void {
    assertCreatable(plan, resolved, CAPABILITIES, CHANNELS);
    assertLane(plan, ctx.account);
    const extra = extraIssues(plan);
    if (extra.length) throw err('refused', extra.map((e) => e.message).join('; '), extra[0].code);
  }

  // ---------------------------------------------------------------- validate

  async validate(plan: AdPlan, resolved: ResolvedGeo, ctx: ValidateContext): Promise<ValidationReport> {
    const local = validateLocal(plan, resolved, CAPABILITIES, CHANNELS, 'not_available');
    const issues = [...local.issues, ...extraIssues(plan).map((i) => ({ code: i.code, severity: 'error' as const, message: i.message }))];
    try { assertLane(plan, ctx.account); } catch (e) { issues.push({ code: 'lane_mismatch', severity: 'error', message: (e as Error).message }); }
    if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, platform_dry_run: 'not_available' };
    let cust: { cid: string; info: CustomerInfo };
    try {
      cust = await this.customer(ctx, 'validate', plan.id);
    } catch (e) {
      if (e instanceof AdsError && e.kind === 'refused') return { ok: false, issues: [...issues, { code: e.code ?? 'refused', severity: 'error', message: e.message }], platform_dry_run: 'not_available' };
      throw e;
    }
    const unit = planFanOut(plan, CAPABILITIES)[0];
    const ops = this.createOps(plan, resolved, unit.unit_key, cust.cid, cust.info);
    try {
      // validate_only: no change is made. Needs Explorer access or higher on production accounts.
      await this.guarded(ctx, 'validate', plan.id, `/customers/${cust.cid}/googleAds:mutate`, { mutateOperations: ops, partialFailure: false, validateOnly: true }, ops.length, false);
    } catch (e) {
      if (e instanceof AdsError && e.kind === 'permanent') {
        return { ok: false, issues: [...issues, { code: 'platform_dry_run_failed', severity: 'error', message: e.message }], platform_dry_run: 'failed' };
      }
      throw e;
    }
    return { ok: true, issues, platform_dry_run: 'passed' };
  }

  // ---------------------------------------------------------------- create

  async create(plan: AdPlan, resolved: ResolvedGeo, ctx: CreateContext): Promise<CreatedAd[]> {
    this.refuseUnsafe(plan, resolved, ctx);
    const { cid, info } = await this.customer(ctx, 'create', plan.id);
    const existing = await this.findUnits(plan, ctx, cid, 'create');
    const cost = evaluateCost(plan, CAPABILITIES);
    const out: CreatedAd[] = [];
    for (const unit of planFanOut(plan, CAPABILITIES)) {
      const have = existing.get(unit.unit_key);
      if (have) { out.push(have); continue; }
      const ops = this.createOps(plan, resolved, unit.unit_key, cid, info);
      // One atomic request. If the answer is lost the error is 'unknown' and the executor calls findByName() before any retry.
      const j = await this.guarded(ctx, 'create', plan.id, `/customers/${cid}/googleAds:mutate`, { mutateOperations: ops, partialFailure: false, responseContentType: 'RESOURCE_NAME_ONLY' }, ops.length, true);
      const results = (j.mutateOperationResponses as Json[] | undefined) ?? [];
      const campaignId = idOf(results.find((r) => r.campaignResult)?.campaignResult.resourceName ?? '');
      const groupId = idOf(results.find((r) => r.adGroupResult)?.adGroupResult.resourceName ?? '');
      if (!campaignId || !groupId) throw new AdsError('unknown', 'Google answered a create without campaign and ad group ids; look the campaign up by name', { platform: PLATFORM, code: 'no_ids' });
      const name = buildAdName(plan, unit.unit_key, 200);
      const ref = (type: 'campaign' | 'group', id: string, n: string): PlatformRef => ({ platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: type, platform_id: id, name: n, status: 'paused', unit_key: unit.unit_key });
      const campaign = ref('campaign', campaignId, name);
      const group = ref('group', groupId, `${name} group`);
      await ctx.onRef(campaign);
      await ctx.onRef(group);
      out.push({
        plan_id: plan.id, platform: PLATFORM, unit_key: unit.unit_key, name, root: campaign, refs: [campaign, group], geo_rule_ids: unit.rules.map((r) => r.id),
        budget_cents: cost.units.find((u) => u.unit_key === unit.unit_key)!.budget_cents, status: 'paused', newly_created: true,
      });
    }
    return out;
  }

  // ---------------------------------------------------------------- find by name

  private async findUnits(plan: AdPlan, ctx: GuardedContext, cid: string, op: CallOp): Promise<Map<string, CreatedAd>> {
    const short = planShortId(plan.id); // hex only, safe to put in a query
    const campaigns = (await this.query(ctx, op, plan.id,
      cid, `SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros, campaign_budget.total_amount_micros FROM campaign WHERE campaign.name LIKE '%fr:${short}:%' AND campaign.status != 'REMOVED'`))
      .filter((r) => nameBelongsToPlan(String(r.campaign?.name ?? ''), plan));
    const out = new Map<string, CreatedAd>();
    if (!campaigns.length) return out;
    const ids = campaigns.map((r) => numeric(String(r.campaign.id)));
    const groups = await this.query(ctx, op, plan.id, cid, `SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id FROM ad_group WHERE campaign.id IN (${ids.join(',')}) AND ad_group.status != 'REMOVED'`);
    const units = planFanOut(plan, CAPABILITIES);
    const status = (s: string) => (s === 'PAUSED' ? 'paused' : s === 'ENABLED' ? 'active' : 'unknown') as PlatformRef['status'];
    for (const r of campaigns) {
      const parsed = parseAdName(String(r.campaign.name));
      const unit = units.find((u) => u.unit_key === parsed?.unit_key);
      if (!parsed || !unit) continue;
      const mk = (type: 'campaign' | 'group', id: string, name: string, st: string): PlatformRef => ({ platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: type, platform_id: id, name, status: status(st), unit_key: unit.unit_key });
      const campaign = mk('campaign', String(r.campaign.id), String(r.campaign.name), String(r.campaign.status));
      const refs = [campaign];
      for (const g of groups.filter((x) => String(x.campaign?.id) === String(r.campaign.id))) refs.push(mk('group', String(g.adGroup.id), String(g.adGroup.name), String(g.adGroup.status)));
      out.set(unit.unit_key, {
        plan_id: plan.id, platform: PLATFORM, unit_key: unit.unit_key, name: String(r.campaign.name), root: campaign, refs, geo_rule_ids: unit.rules.map((x) => x.id),
        budget_cents: microsToCents(r.campaignBudget?.totalAmountMicros ?? r.campaignBudget?.amountMicros ?? 0), status: 'paused', newly_created: false,
      });
    }
    return out;
  }

  async findByName(plan: AdPlan, ctx: ReadContext): Promise<CreatedAd[]> {
    assertLane(plan, ctx.account);
    const cid = customerIdOf(ctx.account);
    return [...(await this.findUnits(plan, ctx, cid, 'find_by_name')).values()];
  }

  // ---------------------------------------------------------------- read back

  /** Geo criteria at one level, with the resource names needed to remove them. */
  private async criteria(ctx: GuardedContext, op: CallOp, planId: string | undefined, cid: string, campaignId: string, level: 'campaign' | 'ad_group'): Promise<Array<{ rn: string; key: string; rule: StoredRule }>> {
    const id = numeric(campaignId);
    const rows = level === 'campaign'
      ? await this.query(ctx, op, planId, cid,
        `SELECT campaign_criterion.resource_name, campaign_criterion.negative, campaign_criterion.type, campaign_criterion.status, campaign_criterion.location.geo_target_constant, `
        + `campaign_criterion.proximity.geo_point.latitude_in_micro_degrees, campaign_criterion.proximity.geo_point.longitude_in_micro_degrees, campaign_criterion.proximity.radius, campaign_criterion.proximity.radius_units `
        + `FROM campaign_criterion WHERE campaign.id = ${id} AND campaign_criterion.type IN ('LOCATION', 'PROXIMITY')`)
      : await this.query(ctx, op, planId, cid,
        `SELECT ad_group_criterion.resource_name, ad_group_criterion.negative, ad_group_criterion.type, ad_group_criterion.status, ad_group_criterion.location.geo_target_constant `
        + `FROM ad_group_criterion WHERE campaign.id = ${id} AND ad_group_criterion.type = 'LOCATION'`);
    const out: Array<{ rn: string; key: string; rule: StoredRule }> = [];
    for (const r of rows) {
      const c = (level === 'campaign' ? r.campaignCriterion : r.adGroupCriterion) as Json | undefined;
      if (!c || c.status === 'REMOVED') continue;
      const place = placeOfCriterion(c);
      if (!place) continue;
      const mode = c.negative === true ? 'exclude' : 'include';
      out.push({ rn: String(c.resourceName), key: `${mode}:${place.platform_id}`, rule: { mode, platform_id: place.platform_id, platform_type: place.platform_type } });
    }
    return out;
  }

  async readBack(ad: CreatedAd, ctx: ReadContext): Promise<StoredGeo> {
    const cid = customerIdOf(ctx.account);
    const id = numeric(ad.root.platform_id);
    const camp = (await this.query(ctx, 'read_back', ad.plan_id, cid,
      `SELECT campaign.id, campaign.status, campaign.geo_target_type_setting.positive_geo_target_type, campaign.geo_target_type_setting.negative_geo_target_type, campaign_budget.amount_micros, campaign_budget.total_amount_micros FROM campaign WHERE campaign.id = ${id}`))[0];
    if (!camp) throw new AdsError('permanent', `Google campaign ${id} was not found`, { platform: PLATFORM, code: 'not_found' });
    // Both levels are read on purpose: geo at the level we did not write is exactly how an audience gets wider.
    const [onCampaign, onGroup] = [await this.criteria(ctx, 'read_back', ad.plan_id, cid, id, 'campaign'), await this.criteria(ctx, 'read_back', ad.plan_id, cid, id, 'ad_group')];
    const groups = await this.query(ctx, 'read_back', ad.plan_id, cid, `SELECT ad_group.id, ad_group.status FROM ad_group WHERE campaign.id = ${id} AND ad_group.status != 'REMOVED'`);
    const st = (s: unknown): PlatformRef['status'] => (s === 'PAUSED' ? 'paused' : s === 'ENABLED' ? 'active' : 'unknown');
    const setting = camp.campaign?.geoTargetTypeSetting ?? {};
    const pos = String(setting.positiveGeoTargetType ?? 'UNKNOWN');
    const neg = String(setting.negativeGeoTargetType ?? 'UNKNOWN');
    const seen = new Set<string>();
    const rules: StoredRule[] = [];
    for (const c of [...onCampaign, ...onGroup]) if (!seen.has(c.key)) { seen.add(c.key); rules.push(c.rule); }
    return {
      platform: PLATFORM,
      unit_key: ad.unit_key,
      rules,
      // Negative side must be PRESENCE; anything else shows up as a presence mismatch.
      audience_presence: neg === 'PRESENCE' ? pos : `${pos}|negative:${neg}`,
      statuses: [
        { ref_type: 'campaign', platform_id: id, status: st(camp.campaign?.status) },
        ...groups.map((g) => ({ ref_type: 'group' as const, platform_id: String(g.adGroup.id), status: st(g.adGroup.status) })),
      ],
      budget_cents: microsToCents(camp.campaignBudget?.totalAmountMicros ?? camp.campaignBudget?.amountMicros ?? 0),
    };
  }

  // ---------------------------------------------------------------- replace geo

  async replaceGeo(ad: CreatedAd, plan: AdPlan, resolved: ResolvedGeo, ctx: ReplaceContext): Promise<void> {
    this.refuseUnsafe(plan, resolved, ctx);
    const unit = planFanOut(plan, CAPABILITIES).find((u) => u.unit_key === ad.unit_key);
    if (!unit) throw err('refused', `plan has no unit ${ad.unit_key}`, 'bad_unit');
    const { cid } = await this.customer(ctx, 'replace_geo', plan.id);
    const campaignId = numeric(ad.root.platform_id);
    const level = this.geoLevel;
    const current = await this.criteria(ctx, 'replace_geo', plan.id, cid, campaignId, level);
    const groupId = ad.refs.find((r) => r.ref_type === 'group')?.platform_id;
    if (level === 'ad_group' && !groupId) throw err('refused', 'ad has no ad group ref', 'no_group');
    const parent = level === 'ad_group' ? { adGroup: `customers/${cid}/adGroups/${numeric(groupId!)}` } : { campaign: `customers/${cid}/campaigns/${campaignId}` };
    // Google criteria are immutable: remove what is no longer wanted, add what is new, all in ONE atomic request.
    // Places that stay are left alone (removing and re-creating the same place in one request is not documented).
    const creates = this.criteriaCreates(unit.rules, resolved, parent);
    const wantKey = (op: Json) => { const c = (op.campaignCriterionOperation ?? op.adGroupCriterionOperation).create; return `${c.negative ? 'exclude' : 'include'}:${placeOfCriterion(c)!.platform_id}`; };
    const wanted = new Map(creates.map((op) => [wantKey(op), op]));
    const have = new Set(current.map((c) => c.key));
    const removeOps: Json[] = current.filter((c) => !wanted.has(c.key)).map((c) => (level === 'ad_group' ? { adGroupCriterionOperation: { remove: c.rn } } : { campaignCriterionOperation: { remove: c.rn } }));
    const addOps = [...wanted.entries()].filter(([k]) => !have.has(k)).map(([, op]) => op);
    const camp = (await this.query(ctx, 'replace_geo', plan.id, cid, `SELECT campaign.id, campaign.geo_target_type_setting.positive_geo_target_type, campaign.geo_target_type_setting.negative_geo_target_type FROM campaign WHERE campaign.id = ${campaignId}`))[0];
    const want = resolved.audience_presence.platform_value ?? 'PRESENCE';
    const s = camp?.campaign?.geoTargetTypeSetting ?? {};
    const settingOps: Json[] = s.positiveGeoTargetType === want && s.negativeGeoTargetType === 'PRESENCE' ? []
      : [{ campaignOperation: { update: { resourceName: `customers/${cid}/campaigns/${campaignId}`, geoTargetTypeSetting: { positiveGeoTargetType: want, negativeGeoTargetType: 'PRESENCE' } }, updateMask: 'geoTargetTypeSetting.positiveGeoTargetType,geoTargetTypeSetting.negativeGeoTargetType' } }];
    const ops = [...settingOps, ...removeOps, ...addOps];
    if (ops.length === 0) return;
    await this.guarded(ctx, 'replace_geo', plan.id, `/customers/${cid}/googleAds:mutate`, { mutateOperations: ops, partialFailure: false }, ops.length, true);
  }

  // ---------------------------------------------------------------- activate

  async activate(ad: CreatedAd, ctx: ActivateContext): Promise<void> {
    if (!ctx.goLiveAuditId) throw err('refused', 'activate needs a go_live audit id', 'no_audit_id');
    const cid = customerIdOf(ctx.account);
    const ops: Json[] = [{ campaignOperation: { update: { resourceName: `customers/${cid}/campaigns/${numeric(ad.root.platform_id)}`, status: 'ENABLED' }, updateMask: 'status' } }];
    for (const g of ad.refs.filter((r) => r.ref_type === 'group')) ops.push({ adGroupOperation: { update: { resourceName: `customers/${cid}/adGroups/${numeric(g.platform_id)}`, status: 'ENABLED' }, updateMask: 'status' } });
    await this.guarded(ctx, 'activate', ad.plan_id, `/customers/${cid}/googleAds:mutate`, { mutateOperations: ops, partialFailure: false }, ops.length, true);
  }

  // ---------------------------------------------------------------- kill path (no guard, no ops refusal)

  private async enabledCampaigns(ctx: KillContext, cid: string): Promise<Array<{ id: string; name: string }>> {
    const rows = await gaql(this.client, ctx, cid, `SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.status = 'ENABLED'`, true);
    return rows.map((r) => ({ id: String(r.campaign.id), name: String(r.campaign.name ?? '') }));
  }

  async listActive(ctx: KillContext): Promise<ActiveObject[]> {
    const cid = customerIdOf(ctx.account);
    return (await this.enabledCampaigns(ctx, cid)).map((c) => ({
      platform: PLATFORM, account_id: ctx.account.platform_account_id, platform_id: c.id, ref_type: 'campaign' as const, name: c.name, plan_short_id: parseAdName(c.name)?.plan_short_id ?? null,
    }));
  }

  /** Pause the given ENABLED campaigns in one request. A failing one does not block the others (partialFailure). */
  private async pauseEnabled(ctx: KillContext, cid: string, targets: PlatformRef[], res: PauseResult): Promise<void> {
    if (!targets.length) return;
    const ops: Json[] = targets.map((t) => ({ campaignOperation: { update: { resourceName: `customers/${cid}/campaigns/${numeric(t.platform_id)}`, status: 'PAUSED' }, updateMask: 'status' } }));
    let j: Json;
    try {
      j = await this.client.call(ctx, { path: `/customers/${cid}/googleAds:mutate`, body: { mutateOperations: ops, partialFailure: true }, ops: ops.length, mutating: true, kill: true });
    } catch (e) {
      const error = this.classify(e);
      for (const t of targets) res.failed.push({ platform_id: t.platform_id, error });
      return;
    }
    const failedIdx = new Map<number, string>();
    for (const e of failureErrors({ details: j.partialFailureError?.details })) {
      const idx = e.location?.fieldPathElements?.find((p) => p.fieldName === 'mutate_operations' || p.fieldName === 'mutateOperations')?.index;
      if (typeof idx === 'number') failedIdx.set(idx, e.message ?? 'rejected');
    }
    targets.forEach((t, i) => {
      if (failedIdx.has(i)) res.failed.push({ platform_id: t.platform_id, error: { kind: 'permanent', message: failedIdx.get(i)! } });
      else res.paused.push({ ...t, status: 'paused' });
    });
  }

  async pause(refs: PlatformRef[], ctx: KillContext): Promise<PauseResult> {
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const cid = customerIdOf(ctx.account);
    const campaigns = refs.filter((r) => r.ref_type === 'campaign');
    if (!campaigns.length) return res;
    const ids = [...new Set(campaigns.map((r) => numeric(r.platform_id)))];
    const rows = await gaql(this.client, ctx, cid, `SELECT campaign.id, campaign.status FROM campaign WHERE campaign.id IN (${ids.join(',')})`, true);
    const status = new Map(rows.map((r) => [String(r.campaign.id), String(r.campaign.status)]));
    const todo: PlatformRef[] = [];
    for (const r of campaigns) {
      const s = status.get(r.platform_id);
      if (s === undefined) res.failed.push({ platform_id: r.platform_id, error: { kind: 'permanent', message: 'campaign not found' } });
      else if (s === 'ENABLED') todo.push(r);
      else res.already_paused++; // PAUSED or REMOVED: nothing can serve
    }
    await this.pauseEnabled(ctx, cid, todo, res);
    return res;
  }

  async pauseAll(ctx: KillContext): Promise<PauseResult> {
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    const cid = customerIdOf(ctx.account);
    const active = await this.listActive(ctx);
    const refs: PlatformRef[] = active.map((a) => ({
      platform: PLATFORM, account_id: a.account_id, ref_type: 'campaign' as const, platform_id: a.platform_id, name: a.name, status: 'active' as const, unit_key: parseAdName(a.name)?.unit_key ?? 'x',
    }));
    await this.pauseEnabled(ctx, cid, refs, res);
    res.foreign_paused = active.filter((a) => a.plan_short_id === null && res.paused.some((p) => p.platform_id === a.platform_id));
    return res;
  }
}
