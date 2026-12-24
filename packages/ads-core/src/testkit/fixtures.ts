import type { CreativeVariant } from '../creative.js';
import type { AdPlan } from '../plan.js';
import type { CityRule, GeoRule, GeoTargeting, PostalListRule, RadiusRule, RegionRule } from '../geo.js';

export const SAMPLE_PLAN_ID = '3f2a9c1e-5b7d-4e8a-9c0b-1d2e3f4a5b6c';

export const HOME_RADIUS: RadiusRule = {
  id: 'rule-radius-home', mode: 'include', kind: 'radius', label: 'Home field',
  radius: { lat: 48.19, lng: -114.31, distance: 15, unit: 'mi' },
};
export const MT_REGION: RegionRule = { id: 'rule-region-mt', mode: 'include', kind: 'region', label: 'Montana', region: { country: 'US', code: 'MT' } };
export const FLATHEAD_CITY: CityRule = { id: 'rule-city-kalispell', mode: 'include', kind: 'city', label: 'Kalispell, MT', city: { country: 'US', region: 'MT', name: 'Kalispell' } };
export const EXCLUDE_ZIP: PostalListRule = { id: 'rule-zip-ex', mode: 'exclude', kind: 'postal_list', label: 'Excluded ZIPs', postal_list: { country: 'US', codes: ['59901', '59904'] } };

export function sampleGeo(rules: GeoRule[] = [FLATHEAD_CITY, EXCLUDE_ZIP], over: Partial<GeoTargeting> = {}): GeoTargeting {
  return { version: 1, rules, audience_presence: 'people_in_area', ...over };
}

/** A plan every adapter should be able to create. Override per platform (channels, account). */
export function samplePlan(over: Partial<AdPlan> = {}): AdPlan {
  return {
    id: SAMPLE_PLAN_ID,
    version: 1,
    platform: 'meta_ads',
    channels: ['facebook'],
    account: { platform_account_id: 'act_1', env: 'sandbox' },
    name: 'Spring camp signup',
    objective_type: 'traffic',
    geo: sampleGeo(),
    special_ad_categories: [],
    schedule: { start_at: '2027-03-01T00:00:00Z', end_at: '2027-03-03T00:00:00Z' },
    budget: { kind: 'daily', amount_cents: 500 },
    max_total_cents: 1500,
    creative: { asset_variant_ids: ['v1'], caption: 'Sign up', landing_url: 'https://example.org/camp' },
    ...over,
  };
}

/** A valid, consented image variant for upload tests. Override per platform (slot, media, key). */
export function sampleVariant(over: Partial<CreativeVariant> = {}): CreativeVariant {
  return {
    creative: '8d6f1c0a-2b3e-4f5a-9c7d-0e1f2a3b4c5d', slot: 'fake.facebook.image', spec_hash: 'a1b2c3d4e5f60718', status: 'valid', consent_state: 'clear',
    media: 'image', storage_key: 'creatives/m1/1/fake.facebook.image/v.jpg', mime: 'image/jpeg', size_bytes: 8, width: 1080, height: 1080,
    copy: { headline: 'Spring camp', primary_text: 'Sign up today' },
    ...over,
  };
}
