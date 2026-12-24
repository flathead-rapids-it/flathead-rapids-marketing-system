/**
 * Neutral geo <-> Google geo target constants.
 *  - Lookups use GeoTargetConstantService.SuggestGeoTargetConstants (POST /v26/geoTargetConstants:suggest,
 *    at most 25 names per request, one country per request).
 *  - A rule is `exact` only when exactly one ENABLED constant of the right target type has the same name
 *    (and, for cities, the same state). Anything else is `unresolved`: an unresolved include narrows the
 *    audience and an unresolved exclude widens it, so create() refuses both (ads-core assertCreatable).
 *  - DMA is `approximated`: Google ids are its own geo target constants, not Nielsen codes (Google says to
 *    contact Nielsen for DMA data), so a DMA is matched by name and a person must approve it.
 *  - Radius uses ProximityInfo. Proximity cannot be excluded (Google docs, VERIFIED 2026-12-24).
 */
import type { GeoRule, RadiusRule, ResolvedPlace } from '@frys/ads-core';
import { radiusMi } from '@frys/ads-core';

export const SUGGEST_BATCH = 25;

/** Name -> postal code style ids need no lookup table, but US state codes do (the neutral model has only the code). */
export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska',
  NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio',
  OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas',
  UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

/** One name to look up. `country` is the ISO2 the request is restricted to. */
export interface Lookup {
  rule_id: string;
  country: string;
  name: string;
  /** Accepted `target_type` values, compared case-insensitively. */
  types: string[];
  /** Only for cities: the state name the canonical name must contain. */
  state?: string;
  /** DMA names carry a state suffix ("Missoula MT"): match by prefix. */
  prefix?: boolean;
}

export function lookupsFor(rule: GeoRule): Lookup[] {
  switch (rule.kind) {
    case 'country': {
      const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(rule.country.iso2) ?? rule.label;
      return [{ rule_id: rule.id, country: rule.country.iso2, name, types: ['Country'] }];
    }
    case 'region': {
      const name = rule.region.country === 'US' ? (US_STATES[rule.region.code] ?? rule.label) : rule.label;
      return [{ rule_id: rule.id, country: rule.region.country, name, types: ['State', 'Province', 'Region'] }];
    }
    case 'city':
      return [{ rule_id: rule.id, country: rule.city.country, name: rule.city.name, types: ['City'], ...(rule.city.region && rule.city.country === 'US' ? { state: US_STATES[rule.city.region] ?? rule.city.region } : {}) }];
    case 'postal_list':
      return rule.postal_list.codes.map((code) => ({ rule_id: rule.id, country: rule.postal_list.country, name: code, types: ['Postal Code'] }));
    case 'dma':
      return [{ rule_id: rule.id, country: 'US', name: rule.label, types: ['DMA Region'], prefix: true }];
    case 'radius':
      return [];
  }
}

interface Constant { id?: string; name?: string; canonicalName?: string; countryCode?: string; targetType?: string; status?: string }
export interface Suggestion { geoTargetConstant?: Constant; searchTerm?: string }

export type MatchResult = { place: ResolvedPlace } | { note: string };

/** Pick the one constant that answers a lookup, or say why none does. */
export function matchSuggestion(l: Lookup, suggestions: Suggestion[]): MatchResult {
  const term = l.name.toLowerCase();
  const wantTypes = l.types.map((t) => t.toLowerCase());
  let cands = suggestions
    .filter((s) => (s.searchTerm ?? '').toLowerCase() === term)
    .map((s) => s.geoTargetConstant)
    .filter((c): c is Constant => !!c && !!c.id && c.countryCode === l.country && wantTypes.includes((c.targetType ?? '').toLowerCase()))
    .filter((c) => (c.status ?? 'ENABLED') === 'ENABLED')
    .filter((c) => (l.prefix ? (c.name ?? '').toLowerCase().startsWith(term) : (c.name ?? '').toLowerCase() === term));
  if (l.state) cands = cands.filter((c) => (c.canonicalName ?? '').toLowerCase().includes(`,${l.state!.toLowerCase()},`));
  const uniq = [...new Map(cands.map((c) => [c.id!, c])).values()];
  if (uniq.length === 0) return { note: `no enabled ${l.types[0]} named "${l.name}"${l.state ? ` in ${l.state}` : ''} in ${l.country}` };
  if (uniq.length > 1) return { note: `"${l.name}" matches ${uniq.length} places (${uniq.map((c) => c.canonicalName).join('; ')}); say which one` };
  const c = uniq[0];
  return { place: { platform_id: String(c.id), platform_type: c.targetType ?? l.types[0], platform_label: c.canonicalName || c.name || l.name } };
}

// ---------------------------------------------------------------- proximity ids

const micro = (deg: number) => Math.round(deg * 1_000_000);
/** Stable id for a proximity criterion: centre in micro-degrees and radius in miles (2 decimals). */
export const proximityId = (latMicro: number, lngMicro: number, miles: number): string => `prox:${latMicro}:${lngMicro}:${miles.toFixed(2)}`;

export function radiusPlace(r: RadiusRule): ResolvedPlace {
  const mi = radiusMi(r.radius);
  return { platform_id: proximityId(micro(r.radius.lat), micro(r.radius.lng), mi), platform_type: 'PROXIMITY', platform_label: `${r.radius.distance} ${r.radius.unit} around ${r.label}` };
}

/** CampaignCriterion / AdGroupCriterion body for one resolved place. */
export function criterionFor(rule: GeoRule, place: ResolvedPlace): Record<string, unknown> {
  if (rule.kind === 'radius') {
    return {
      proximity: {
        geoPoint: { latitudeInMicroDegrees: micro(rule.radius.lat), longitudeInMicroDegrees: micro(rule.radius.lng) },
        radius: rule.radius.distance,
        radiusUnits: rule.radius.unit === 'mi' ? 'MILES' : 'KILOMETERS',
      },
    };
  }
  return { negative: rule.mode === 'exclude', location: { geoTargetConstant: `geoTargetConstants/${place.platform_id}` } };
}

/** Place id of a criterion row as returned by GAQL (campaign_criterion or ad_group_criterion). */
export function placeOfCriterion(c: Record<string, any>): { platform_id: string; platform_type: string } | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (c.location?.geoTargetConstant) return { platform_id: String(c.location.geoTargetConstant).split('/').pop()!, platform_type: 'LOCATION' };
  if (c.proximity?.geoPoint) {
    const p = c.proximity;
    const miles = p.radiusUnits === 'KILOMETERS' ? Number(p.radius) / 1.609344 : Number(p.radius);
    return { platform_id: proximityId(Number(p.geoPoint.latitudeInMicroDegrees), Number(p.geoPoint.longitudeInMicroDegrees), miles), platform_type: 'PROXIMITY' };
  }
  return null;
}

// ---------------------------------------------------------------- dates (customer time zone)

/** yyyy-MM-dd of an instant in a time zone. */
export function localDate(at: Date, timeZone: string): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (t: string) => p.find((x) => x.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
