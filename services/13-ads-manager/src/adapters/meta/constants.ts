/**
 * Meta (Facebook, Instagram, Reels) adapter constants.
 *
 * Every platform fact below was read from Meta's docs on 2026-12-24 unless a comment says UNVERIFIED.
 * Sources: Graph API changelog (latest v27.0), Basic targeting, Targeting search, Special ad categories,
 * Placement targeting, Marketing API rate limiting, Budgets, Ad Campaign Group reference.
 */
import type { AdapterCapabilities, AudiencePresence } from '@frys/ads-core';
import type { SpecialAdCategory } from '@frys/ads-core';

/** Pinned. Change by config + a read of the changelog, never by "latest". v27.0 is the newest listed (2026-11-04). */
export const META_API_VERSION = 'v27.0';
export const GRAPH_ORIGIN = 'https://graph.facebook.com';

/** Neutral channels. One ad set can carry several (placements are the union). */
export const META_CHANNELS = ['facebook', 'instagram', 'reels'] as const;

/**
 * Neutral placement name -> Meta placement field and value (Placement targeting doc, VERIFIED enums).
 * UNVERIFIED: an Instagram-only ad set (publisher_platforms ["instagram"]). The doc says that if
 * publisher_platforms is given it "must include facebook"; the first real PAUSED test must check it.
 */
export const PLACEMENTS = {
  facebook_feed: { platform: 'facebook', field: 'facebook_positions', value: 'feed' },
  facebook_reels: { platform: 'facebook', field: 'facebook_positions', value: 'facebook_reels' },
  instagram_stream: { platform: 'instagram', field: 'instagram_positions', value: 'stream' },
  instagram_reels: { platform: 'instagram', field: 'instagram_positions', value: 'reels' },
} as const;
export type PlacementName = keyof typeof PLACEMENTS;

export const DEFAULT_PLACEMENTS: Record<(typeof META_CHANNELS)[number], PlacementName[]> = {
  facebook: ['facebook_feed'],
  instagram: ['instagram_stream'],
  reels: ['facebook_reels', 'instagram_reels'],
};

/** Neutral objective -> Meta objective. Only traffic is built: optimization_goal LINK_CLICKS needs no promoted_object. */
export const OBJECTIVES = { traffic: { objective: 'OUTCOME_TRAFFIC', optimization_goal: 'LINK_CLICKS', billing_event: 'IMPRESSIONS' } } as const;

/** Meta enum for special_ad_categories (Special ad categories doc). CREDIT was replaced by FINANCIAL_PRODUCTS_SERVICES on 2025-01-14. */
export const SPECIAL_CATEGORY_TO_META: Record<SpecialAdCategory, string> = {
  housing: 'HOUSING',
  credit: 'FINANCIAL_PRODUCTS_SERVICES',
  employment: 'EMPLOYMENT',
  social_issues_elections_politics: 'ISSUES_ELECTIONS_POLITICS',
};
export const META_TO_SPECIAL_CATEGORY: Record<string, SpecialAdCategory> = {
  HOUSING: 'housing',
  FINANCIAL_PRODUCTS_SERVICES: 'credit',
  CREDIT: 'credit',
  EMPLOYMENT: 'employment',
  ISSUES_ELECTIONS_POLITICS: 'social_issues_elections_politics',
};
/** Housing, employment and credit ads: no location exclusion, no zips, radius at least 15 mi (VERIFIED, Special ad categories doc). */
export const RESTRICTED_CATEGORIES: readonly SpecialAdCategory[] = ['housing', 'credit', 'employment'];
export const RESTRICTED_MIN_RADIUS_MI = 15;

/** Meta location_types for each neutral presence. "home + recent" is Meta's default, "everyone in this location". */
export const PRESENCE_TO_META: Record<AudiencePresence, string[] | null> = {
  people_in_area: ['home', 'recent'],
  // Meta has no "interested in" option; `recent` + `home` is the widest it offers. Reported unsupported.
  people_in_or_interested: null,
};

export const MAX_FAN_OUT = 5;
export const MAX_POSTAL_CODES = 500; // our own cap (Meta allows 50,000, but over 2,500 becomes a location_cluster)
export const NAME_MAX = 100; // our own cap; Meta's real limit is UNVERIFIED

export const META_CAPABILITIES: AdapterCapabilities = {
  geo: {
    country: { include: 'exact', exclude: 'exact' },
    region: { include: 'exact', exclude: 'exact' },
    // Meta geo_markets are Comscore markets; equality with Nielsen DMA is UNVERIFIED. Never exact.
    dma: { include: 'approximated', exclude: 'approximated', reason: 'Meta geo markets are Comscore markets, not Nielsen DMAs (equality unverified)' },
    city: { include: 'exact', exclude: 'exact' },
    postal_list: { include: 'exact', exclude: 'exact' },
    radius: {
      include: 'exact',
      exclude: 'unsupported',
      reason: 'excluding a radius (custom_locations) is not documented for excluded_geo_locations; unsupported until a real test proves it',
    },
  },
  // Meta custom_locations: 0.63 to 50 mi. The neutral model already floors at 1 mi.
  radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: true },
  max_rules: 50,
  max_postal_codes_per_rule: MAX_POSTAL_CODES,
  max_fan_out: MAX_FAN_OUT,
  audience_presence: {
    people_in_area: { fidelity: 'exact' },
    people_in_or_interested: { fidelity: 'unsupported', reason: 'Meta has no "in or interested" location option (only home and recent)' },
  },
  languages: { fidelity: 'unsupported', reason: 'Meta locales ids were not verified for ad sets; language targeting is not built' },
  platform_dry_run: false,
  native_idempotency: false,
  // Meta's minimum daily budget varies by currency and goal and was not found in the docs: unknown, not zero.
  min_budget_cents: undefined,
  /**
   * Budgets doc says up to 25% over a daily budget on a day. Meta's Help Center is quoted by several
   * secondary sources as up to 75% over (and at most 7x per Sunday-Saturday week). The two disagree and the
   * Help Center page was not readable, so the worst case uses the larger number.
   */
  daily_overspend_factor: 1.75,
  placements: Object.keys(PLACEMENTS),
};

/** US state code -> Meta region name. Region search is by name; US only (others fall back to the rule label). */
export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana',
  IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan',
  MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas',
  UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
