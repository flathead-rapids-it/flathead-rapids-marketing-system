/**
 * Amazon DSP geo: place lookup (resolve) and radius locations.
 *
 * Verified (OpenAPI DSPDiscovery, AmazonAdsAPIALLGeoLocationsContract, universal targeting; read 2026-12-24):
 *  - GET /dsp/geoLocations?textQuery=...&maxResults&nextToken -> {geoLocations:[{id,name,category}], nextToken}.
 *    category: CITY, COUNTRY, COUNTY, DMA, POSTAL_CODE, REGION, STATE, PROVINCE, RADIUS, SMART_LOCATION and local-language kinds.
 *  - A LOCATION target is {targetType:'LOCATION', geoLocation:<id>} with `negative` true for exclude (POST /dsp/v1/targets).
 *  - A radius is its OWN object: POST /adsApi/v1/create/geoLocations {geoLocations:[{location:{radiusLocation:{coordinates,
 *    pointOfInterestRadius, units}}}]}. It is BETA, create is NOT idempotent (each call = a new id), there is no read, update or delete,
 *    and a geo location is visible only to the advertiser account that made it. Radius is 2 to 100 miles in the US (description).
 *  UNVERIFIED (need a test account call): the NAME format of lookup results, the textQuery behaviour for one city or one ZIP,
 *  whether a negative LOCATION target works for every category, the sign convention of longitude (the doc example shows 122.339
 *  for Seattle), the 2-mile floor (the schema text says 0.37 mi, the operation text says 2).
 */
import { createHash } from 'node:crypto';
import { radiusMi } from '@frys/ads-core';
import type { Fidelity, GeoRule, RadiusRule, ResolvedPlace, ResolvedRule } from '@frys/ads-core';

export interface AmazonPlace { id: string; name: string; category: string }
export type AmazonLookup = (textQuery: string) => Promise<AmazonPlace[]>;

export const RADIUS_PENDING = 'RADIUS_PENDING';
export const RADIUS_MIN_MI = 2;
export const RADIUS_MAX_MI = 100;
/** The ad group `comments` field holds 255 characters; the radius id map must fit in it. */
export const MAX_RADIUS_RULES = 5;

const norm = (s: string): string => s.trim().toLowerCase();
const firstSegment = (name: string): string => norm(name.split(',')[0] ?? '');
const tokens = (name: string): string[] => name.split(',').map(norm);

/** Stable token for one radius: what resolve() hands out before the platform id exists. */
export function radiusToken(r: RadiusRule['radius']): string {
  const key = `${r.lat.toFixed(5)}|${r.lng.toFixed(5)}|${radiusMi(r).toFixed(2)}`;
  return `radius:${createHash('sha256').update(key).digest('hex').slice(0, 10)}`;
}

/** Body of one create-geoLocation item. Always MILES, so the 2 to 100 US rule applies to the value we send. */
export function radiusBody(r: RadiusRule['radius']): { location: { radiusLocation: { coordinates: { latitude: number; longitude: number }; pointOfInterestRadius: number; units: 'MILES' } } } {
  return { location: { radiusLocation: { coordinates: { latitude: r.lat, longitude: r.lng }, pointOfInterestRadius: Math.round(radiusMi(r) * 100) / 100, units: 'MILES' } } };
}

const REGION_CATEGORIES = ['STATE', 'REGION', 'PROVINCE'];

/** Resolve one rule. Zero or several candidates is 'unresolved', never a guess: a wrong place changes who sees the ad. */
export async function resolveRule(r: GeoRule, lookup: AmazonLookup): Promise<ResolvedRule> {
  const place = (p: AmazonPlace): ResolvedPlace => ({ platform_id: p.id, platform_type: p.category, platform_label: p.name });
  const out = (fidelity: Fidelity, places: ResolvedPlace[], note?: string): ResolvedRule => ({ rule_id: r.id, mode: r.mode, kind: r.kind, fidelity, places, ...(note ? { note } : {}) });
  const bad = (why: string): ResolvedRule => out('unresolved', [], why);
  const one = (c: AmazonPlace[], what: string): AmazonPlace | string => (c.length === 1 ? c[0] : c.length === 0 ? `no Amazon place found for ${what}` : `${c.length} Amazon places match ${what}; refusing to pick`);

  switch (r.kind) {
    case 'radius': {
      if (r.mode === 'exclude') return out('unsupported', [], 'an excluded radius is not supported by this adapter (UNVERIFIED on Amazon)');
      const mi = radiusMi(r.radius);
      const lbl = `${r.label} (${mi.toFixed(1)} mi)`;
      return out('approximated', [{ platform_id: radiusToken(r.radius), platform_type: RADIUS_PENDING, platform_label: lbl }],
        'radius locations are BETA on Amazon and are created at create() time; a person must approve');
    }
    case 'country': {
      const iso = norm(r.country.iso2);
      const c = (await lookup(r.country.iso2)).filter((p) => p.category === 'COUNTRY' && (norm(p.id) === iso || firstSegment(p.name) === iso));
      const p = one(c, r.country.iso2);
      return typeof p === 'string' ? bad(p) : out('exact', [place(p)]);
    }
    case 'region': {
      const want = firstSegment(r.label);
      const c = (await lookup(r.label.split(',')[0].trim())).filter((p) => REGION_CATEGORIES.includes(p.category) && firstSegment(p.name) === want);
      const p = one(c, r.label);
      return typeof p === 'string' ? bad(p) : out('exact', [place(p)]);
    }
    case 'city': {
      const want = norm(r.city.name);
      const region = r.city.region ? norm(r.city.region) : undefined;
      const c = (await lookup(r.city.name)).filter((p) => p.category === 'CITY' && firstSegment(p.name) === want && (!region || tokens(p.name).includes(region)));
      const p = one(c, `${r.city.name}${r.city.region ? `, ${r.city.region}` : ''}`);
      return typeof p === 'string' ? bad(p) : out('exact', [place(p)]);
    }
    case 'dma': {
      const want = firstSegment(r.label).replace(/\s+dma$/, '');
      const c = (await lookup(r.label.split(',')[0].trim())).filter((p) => p.category === 'DMA' && (firstSegment(p.name).startsWith(want) || want.startsWith(firstSegment(p.name))));
      const p = one(c, r.label);
      return typeof p === 'string' ? bad(p) : out('approximated', [place(p)], `matched by name "${p.name}"; DMA code ${r.dma.code} cannot be checked on Amazon (UNVERIFIED)`);
    }
    case 'postal_list': {
      const places: ResolvedPlace[] = [];
      const missing: string[] = [];
      for (const code of r.postal_list.codes) {
        const c = (await lookup(code)).filter((p) => p.category === 'POSTAL_CODE' && firstSegment(p.name) === norm(code));
        if (c.length === 1) places.push(place(c[0])); else missing.push(code);
      }
      // A partly found list would be narrower (include) or wider (exclude) than approved: all or nothing.
      return missing.length ? bad(`postal codes not found or ambiguous: ${missing.join(', ')}`) : out('exact', places);
    }
  }
}
