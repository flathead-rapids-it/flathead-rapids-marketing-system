/**
 * Geo: neutral rules -> Meta places (resolve), places -> targeting spec (create / replaceGeo),
 * and targeting spec -> StoredGeo (readBack).
 *
 * A resolved place id is "<targeting field>:<value>", e.g. "regions:3869", "zips:US:59901",
 * "cities:2418956", "custom_locations:48.1900,-114.3100,15mi". The same ids come back from readBack,
 * so compareStored() can see any place Meta holds that we did not ask for.
 */
import { finishResolved, geoHash, radiusMi } from '@frys/ads-core';
import type { GeoRule, GeoTargeting, ResolveContext, ResolvedGeo, ResolvedPlace, ResolvedRule, StoredRule } from '@frys/ads-core';
import type { Json, MetaGraph } from './graph.js';
import { PRESENCE_TO_META, US_STATES } from './constants.js';

const KM_PER_MI = 1.609344;
const round2 = (n: number) => Number(n.toFixed(2));
const eq = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

export const radiusPlaceId = (lat: number, lng: number, mi: number) => `custom_locations:${lat.toFixed(4)},${lng.toFixed(4)},${round2(mi)}mi`;

// ---------------------------------------------------------------- resolve

export async function resolveGeo(geo: GeoTargeting, ctx: ResolveContext, graph: MetaGraph): Promise<ResolvedGeo> {
  const search = async (locationType: string, q: string): Promise<Json[]> => {
    const res = await graph.send<{ data?: Json[] }>(
      { method: 'GET', path: 'search', query: { type: 'adgeolocation', location_types: JSON.stringify([locationType]), q, limit: '25' } },
      { ctx, op: 'resolve' },
    );
    return Array.isArray(res.data) ? res.data : [];
  };
  const rules: ResolvedRule[] = [];
  for (const r of geo.rules) rules.push(await resolveRule(r, search));

  const present = PRESENCE_TO_META[geo.audience_presence];
  const audience_presence = present
    ? { value: geo.audience_presence, fidelity: 'exact' as const, platform_value: [...present].sort().join(',') }
    : { value: geo.audience_presence, fidelity: 'unsupported' as const };
  const languages = geo.languages?.length ? { values: [...geo.languages].sort(), fidelity: 'unsupported' as const } : undefined;
  return finishResolved({
    platform: 'meta_ads', geo_hash: geoHash(geo), rules, audience_presence, ...(languages ? { languages } : {}),
    resolved_at: ctx.now().toISOString(),
  });
}

type Search = (locationType: string, q: string) => Promise<Json[]>;

async function resolveRule(r: GeoRule, search: Search): Promise<ResolvedRule> {
  const base = { rule_id: r.id, mode: r.mode, kind: r.kind };
  const unresolved = (note: string): ResolvedRule => ({ ...base, fidelity: 'unresolved', places: [], note });
  // Meta refuses a place in exclusions when its search status says so.
  const usable = (hit: Json) => !(r.mode === 'exclude' && hit.current_status === 'NON-DELIVERABLE-IN-EXCLUSION');
  const one = (hits: Json[], what: string): Json | string => {
    const ok = hits.filter(usable);
    if (ok.length === 0) return `no Meta match for ${what}`;
    if (ok.length > 1) return `${ok.length} Meta matches for ${what}; the rule must name exactly one`;
    return ok[0];
  };
  switch (r.kind) {
    case 'country': {
      const hit = (await search('country', r.country.iso2)).find((h) => h.key === r.country.iso2);
      return hit ? { ...base, fidelity: 'exact', places: [{ platform_id: `countries:${r.country.iso2}`, platform_type: 'country', platform_label: String(hit.name ?? r.country.iso2) }] } : unresolved(`no Meta country ${r.country.iso2}`);
    }
    case 'region': {
      const name = r.region.country === 'US' ? US_STATES[r.region.code] ?? r.label : r.label;
      const hits = (await search('region', name)).filter((h) => h.type === 'region' && eq(h.country_code, r.region.country) && eq(h.name, name));
      const m = one(hits, `region ${name}`);
      return typeof m === 'string' ? unresolved(m) : { ...base, fidelity: 'exact', places: [place('regions', m.key, 'region', `${m.name}, ${m.country_code}`)] };
    }
    case 'city': {
      const stateName = r.city.region && r.city.country === 'US' ? US_STATES[r.city.region] ?? r.city.region : r.city.region;
      const hits = (await search('city', r.city.name)).filter((h) => h.type === 'city' && eq(h.country_code, r.city.country) && eq(h.name, r.city.name) && (!stateName || eq(h.region, stateName)));
      const m = one(hits, `city ${r.city.name}`);
      return typeof m === 'string' ? unresolved(m) : { ...base, fidelity: 'exact', places: [place('cities', m.key, 'city', `${m.name}, ${m.region ?? ''} ${m.country_code}`.replace(/\s+/g, ' ').trim())] };
    }
    case 'dma': {
      // Comscore market by label. Never exact: see capabilities.
      const hits = (await search('geo_market', r.label)).filter((h) => typeof h.key === 'string');
      const m = one(hits, `market ${r.label}`);
      return typeof m === 'string'
        ? unresolved(m)
        : { ...base, fidelity: 'approximated', places: [place('geo_markets', m.key, 'geo_market', String(m.name ?? m.key))], note: 'Comscore market, not a Nielsen DMA (equality unverified)' };
    }
    case 'postal_list': {
      // Keys are "<country>:<code>" (Targeting search, zip). Built, not searched: one search per code would burn the
      // development-tier score. readBack() proves Meta kept every one.
      const re = r.postal_list.country === 'US' ? /^\d{5}$/ : /^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$/;
      const bad = r.postal_list.codes.filter((c) => !re.test(c));
      if (bad.length) return unresolved(`postal codes not in the expected format: ${bad.slice(0, 5).join(', ')}`);
      const places: ResolvedPlace[] = r.postal_list.codes.map((c) => place('zips', `${r.postal_list.country}:${c}`, 'zip', c));
      return { ...base, fidelity: 'exact', places };
    }
    case 'radius': {
      const mi = round2(radiusMi(r.radius));
      return { ...base, fidelity: 'exact', places: [{ platform_id: radiusPlaceId(r.radius.lat, r.radius.lng, mi), platform_type: 'custom_location', platform_label: `${mi} mi around ${r.label}` }] };
    }
  }
}

const place = (field: string, key: unknown, type: string, label: string): ResolvedPlace => ({ platform_id: `${field}:${String(key)}`, platform_type: type, platform_label: label });

// ---------------------------------------------------------------- targeting spec

function spec(p: ResolvedPlace): { field: string; value: unknown } {
  const i = p.platform_id.indexOf(':');
  const field = p.platform_id.slice(0, i);
  const rest = p.platform_id.slice(i + 1);
  if (field === 'countries') return { field, value: rest };
  if (field === 'custom_locations') {
    const [lat, lng, r] = rest.split(',');
    return { field, value: { latitude: Number(lat), longitude: Number(lng), radius: Number(r.replace('mi', '')), distance_unit: 'mile' } };
  }
  return { field, value: { key: rest } };
}

/** Geo part of a targeting spec for one fan-out unit. Excludes go in excluded_geo_locations (no location_types there). */
export function buildGeoSpec(ruleIds: string[], resolved: ResolvedGeo): { geo_locations: Json; excluded_geo_locations?: Json } {
  const geo: Json = {};
  const ex: Json = {};
  const byId = new Map(resolved.rules.map((r) => [r.rule_id, r]));
  for (const id of ruleIds) {
    const rr = byId.get(id);
    if (!rr) continue;
    const target = rr.mode === 'include' ? geo : ex;
    for (const p of rr.places) {
      const s = spec(p);
      (target[s.field] ??= []).push(s.value);
    }
  }
  const types = resolved.audience_presence.platform_value?.split(',');
  if (types?.length) geo.location_types = types;
  return { geo_locations: geo, ...(Object.keys(ex).length ? { excluded_geo_locations: ex } : {}) };
}

// ---------------------------------------------------------------- read back

const normUnit = (n: number, unit: unknown) => round2(String(unit).startsWith('k') ? n / KM_PER_MI : n);

function storedFrom(mode: 'include' | 'exclude', block: Json | undefined): StoredRule[] {
  const out: StoredRule[] = [];
  if (!block || typeof block !== 'object') return out;
  const add = (field: string, rest: string, type: string, label?: string) => out.push({ mode, platform_id: `${field}:${rest}`, platform_type: type, ...(label ? { platform_label: label } : {}) });
  for (const [field, list] of Object.entries(block)) {
    if (field === 'location_types' || !Array.isArray(list)) continue;
    for (const item of list) {
      switch (field) {
        case 'countries': add(field, String(item), 'country'); break;
        case 'regions': add(field, String(item?.key), 'region', item?.name); break;
        case 'geo_markets': add(field, String(item?.key), 'geo_market', item?.name); break;
        case 'zips': add(field, String(item?.key), 'zip', item?.name); break;
        // A radius around a city is a wider audience than the city alone: it must show up as a different place.
        case 'cities': add(field, `${item?.key}${Number(item?.radius) > 0 ? `@${normUnit(Number(item.radius), item.distance_unit)}mi` : ''}`, 'city', item?.name); break;
        case 'custom_locations': {
          const lat = Number(item?.latitude), lng = Number(item?.longitude), r = Number(item?.radius);
          if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(r)) out.push({ mode, platform_id: radiusPlaceId(lat, lng, normUnit(r, item.distance_unit)), platform_type: 'custom_location', platform_label: item?.name });
          else add(field, JSON.stringify(item), 'custom_location');
          break;
        }
        // Any other kind of place (places, electoral districts, location clusters, country groups) was never asked for.
        default: add(field, typeof item === 'object' ? JSON.stringify(item) : String(item), field);
      }
    }
  }
  return out;
}

export function parseStoredTargeting(targeting: Json | undefined): { rules: StoredRule[]; presence: string } {
  const t = targeting ?? {};
  const types = Array.isArray(t.geo_locations?.location_types) ? [...(t.geo_locations.location_types as string[])] : ['home', 'recent']; // Meta's documented default
  return {
    rules: [...storedFrom('include', t.geo_locations), ...storedFrom('exclude', t.excluded_geo_locations)],
    presence: types.sort().join(','),
  };
}
