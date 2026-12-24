import { GeoTargeting, GeoIssue, validateGeo, geoHash } from './geo.js';

export const AD_PLATFORMS = ['google_ads', 'meta_ads', 'tiktok_ads', 'x_ads', 'amazon_ads'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

/**
 * Meta requires the field on every campaign (empty array when none); other
 * platforms have similar policy flags. Required on the plan: undefined is refused.
 */
export const SPECIAL_AD_CATEGORIES = ['housing', 'credit', 'employment', 'social_issues_elections_politics'] as const;
export type SpecialAdCategory = (typeof SPECIAL_AD_CATEGORIES)[number];

/** Money is integer cents in the account currency (USD for now). */
export type Cents = number;

export interface AdPlan {
  id: string; // uuid
  /** Plans of one cross-platform campaign share a group so geo is edited once. */
  plan_group_id?: string;
  version: number;
  platform: AdPlatform;
  /** Platform channels, e.g. meta_ads: facebook|instagram|reels; google_ads: demand_gen. */
  channels: string[];
  /** Platform placements (Meta publisher_platforms/positions etc.). Validated by the adapter. */
  placements?: string[];
  account: { platform_account_id: string; env: 'sandbox' | 'production' };
  name: string;
  objective_type: string;
  geo: GeoTargeting;
  /** REQUIRED. [] means "none". Adapters refuse to create when it is not an array. */
  special_ad_categories: SpecialAdCategory[];
  owner_ack_international?: boolean;
  /**
   * The geo_resolution_hash a person approved (see ResolvedGeo). Approximated
   * includes are refused unless this equals the current resolution hash.
   */
  approved_resolution_hash?: string;
  schedule: { start_at: string; end_at: string; dayparts?: Array<{ days: number[]; from: string; to: string }> };
  budget: { kind: 'daily' | 'lifetime'; amount_cents: Cents };
  /** Hard ceiling for the whole flight, no default. */
  max_total_cents: Cents;
  creative: { asset_variant_ids: string[]; caption: string; landing_url: string; utm?: Record<string, string> };
}

export interface PlanIssue { code: string; message: string; rule_id?: string; field?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** First 8 hex digits of the plan id; carried in every platform object name. */
export function planShortId(planId: string): string {
  if (!UUID.test(planId)) throw new RangeError('plan id must be a uuid');
  return planId.replace(/-/g, '').slice(0, 8).toLowerCase();
}

export function flightDays(plan: AdPlan): number {
  const ms = Date.parse(plan.schedule.end_at) - Date.parse(plan.schedule.start_at);
  return Math.max(1, Math.ceil(ms / 86_400_000));
}

/** Neutral validation of a plan: no platform knowledge. */
export function validatePlan(plan: AdPlan): PlanIssue[] {
  const out: PlanIssue[] = [];
  const add = (code: string, message: string, field?: string) => out.push({ code, message, ...(field ? { field } : {}) });
  if (!UUID.test(String(plan.id))) add('bad_id', 'plan id must be a uuid', 'id');
  if (plan.plan_group_id !== undefined && !UUID.test(plan.plan_group_id)) add('bad_group_id', 'plan_group_id must be a uuid', 'plan_group_id');
  if (!(AD_PLATFORMS as readonly string[]).includes(plan.platform)) add('bad_platform', 'unknown platform', 'platform');
  if (!Array.isArray(plan.channels) || plan.channels.length === 0) add('no_channels', 'at least one channel', 'channels');
  if (!plan.account?.platform_account_id) add('no_account', 'account.platform_account_id is required', 'account');
  if (plan.account && plan.account.env !== 'sandbox' && plan.account.env !== 'production') add('bad_env', 'account.env must be sandbox or production', 'account.env');
  if (!plan.name?.trim()) add('no_name', 'name is required', 'name');
  if (!Array.isArray(plan.special_ad_categories) || plan.special_ad_categories.some((c) => !(SPECIAL_AD_CATEGORIES as readonly string[]).includes(c))) {
    add('special_ad_categories_required', 'special_ad_categories must be an array (empty when none) of known categories', 'special_ad_categories');
  }
  const s = Date.parse(plan.schedule?.start_at), e = Date.parse(plan.schedule?.end_at);
  if (!Number.isFinite(s) || !Number.isFinite(e)) add('bad_schedule', 'schedule start_at and end_at must be ISO timestamps', 'schedule');
  else if (e <= s) add('bad_schedule', 'schedule end_at must be after start_at', 'schedule');
  const isInt = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  if (!plan.budget || !isInt(plan.budget.amount_cents) || (plan.budget.kind !== 'daily' && plan.budget.kind !== 'lifetime')) add('bad_budget', 'budget needs kind and a positive integer amount_cents', 'budget');
  if (!isInt(plan.max_total_cents)) add('no_max_total', 'max_total_cents is required (positive integer, no default)', 'max_total_cents');
  if (!plan.creative?.landing_url || !/^https:\/\//.test(plan.creative.landing_url)) add('bad_landing_url', 'creative.landing_url must be https', 'creative.landing_url');
  if (!plan.creative?.asset_variant_ids?.length) add('no_assets', 'at least one asset variant', 'creative.asset_variant_ids');
  const geoIssues: GeoIssue[] = validateGeo(plan.geo, { ownerAckInternational: plan.owner_ack_international });
  for (const g of geoIssues) out.push({ code: g.code, message: g.message, rule_id: g.rule_id, field: 'geo' });
  return out;
}

/** Plans in one group must carry the same neutral geo, or they drifted. */
export function groupGeoDrift(plans: AdPlan[]): AdPlan[] {
  if (plans.length < 2) return [];
  const base = geoHash(plans[0].geo);
  return plans.filter((p) => geoHash(p.geo) !== base);
}
