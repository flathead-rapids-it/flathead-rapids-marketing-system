/**
 * Neutral geo model (version 1). Platform ids never appear here: adapters
 * translate through resolve(). Validation is code, not DB CHECKs (DSQL).
 */
import { createHash } from 'node:crypto';

export const GEO_KINDS = ['country', 'region', 'dma', 'city', 'postal_list', 'radius'] as const;
export type GeoKind = (typeof GEO_KINDS)[number];
export type GeoMode = 'include' | 'exclude';

/**
 * Who counts as "in the area". Neutral on purpose: Meta has home/recent,
 * Google has PRESENCE / PRESENCE_OR_INTEREST. Each adapter reports how
 * exactly it can honour the value (see Fidelity).
 */
export const AUDIENCE_PRESENCE = ['people_in_area', 'people_in_or_interested'] as const;
export type AudiencePresence = (typeof AUDIENCE_PRESENCE)[number];

/**
 * How well a platform can do what we asked.
 * exact: same meaning. approximated: nearest thing (e.g. DMA -> Meta geo market).
 * unsupported: cannot be expressed. unresolved: lookup found no place (resolve() only).
 */
export const FIDELITIES = ['exact', 'approximated', 'unsupported', 'unresolved'] as const;
export type Fidelity = (typeof FIDELITIES)[number];

export interface GeoRuleBase {
  /** Stable across edits; shown in the UI (IdChip). */
  id: string;
  mode: GeoMode;
  /** Human text shown in the UI and in approvals. */
  label: string;
}
export interface CountryRule extends GeoRuleBase { kind: 'country'; country: { iso2: string } }
export interface RegionRule extends GeoRuleBase { kind: 'region'; region: { country: string; code: string } }
/** Nielsen DMA code. US only. */
export interface DmaRule extends GeoRuleBase { kind: 'dma'; dma: { code: string } }
export interface CityRule extends GeoRuleBase {
  kind: 'city';
  city: { country: string; region?: string; name: string; geoname_id?: number };
}
/** ONE rule holds many codes. Per-adapter cap, not a rule-count cap. */
export interface PostalListRule extends GeoRuleBase {
  kind: 'postal_list';
  postal_list: { country: string; codes: string[] };
}
export interface RadiusRule extends GeoRuleBase {
  kind: 'radius';
  radius: { lat: number; lng: number; distance: number; unit: 'mi' | 'km' };
}
export type GeoRule = CountryRule | RegionRule | DmaRule | CityRule | PostalListRule | RadiusRule;

export interface GeoTargeting {
  version: 1;
  rules: GeoRule[];
  /** Default 'people_in_area'. */
  audience_presence: AudiencePresence;
  /** Optional language filter, lower-case primary subtags ('en', 'es'). Empty or absent = any. */
  languages?: string[];
}

export const GEO_LIMITS = {
  maxRules: 50,
  maxPostalCodesPerList: 5000,
  radiusMinMi: 1,
  radiusMaxMi: 50,
} as const;

const KM_PER_MI = 1.609344;
export const radiusMi = (r: RadiusRule['radius']): number => (r.unit === 'mi' ? r.distance : r.distance / KM_PER_MI);

export interface GeoIssue { code: string; rule_id?: string; message: string }

const ISO2 = /^[A-Z]{2}$/;
const LANG = /^[a-z]{2,3}$/;

/** What identifies "the same place" for conflict checks. */
export function ruleKey(r: GeoRule): string {
  switch (r.kind) {
    case 'country': return `country:${r.country.iso2}`;
    case 'region': return `region:${r.region.country}-${r.region.code}`;
    case 'dma': return `dma:${r.dma.code}`;
    case 'city': return `city:${r.city.country}-${r.city.region ?? ''}-${r.city.name.toLowerCase()}`;
    case 'postal_list': return `postal_list:${r.postal_list.country}`;
    case 'radius': return `radius:${r.radius.lat.toFixed(4)},${r.radius.lng.toFixed(4)},${radiusMi(r.radius).toFixed(2)}`;
  }
}

function countriesOf(r: GeoRule): string | undefined {
  switch (r.kind) {
    case 'country': return r.country.iso2;
    case 'region': return r.region.country;
    case 'city': return r.city.country;
    case 'postal_list': return r.postal_list.country;
    case 'dma': return 'US';
    default: return undefined;
  }
}

/**
 * Validate the neutral document. Pure. Does not know any platform; per-adapter
 * limits live in the adapter's capabilities (see support.ts).
 */
export function validateGeo(geo: GeoTargeting, opts: { ownerAckInternational?: boolean } = {}): GeoIssue[] {
  const out: GeoIssue[] = [];
  const add = (code: string, message: string, rule_id?: string) => out.push({ code, message, ...(rule_id ? { rule_id } : {}) });
  if (!geo || geo.version !== 1) { add('bad_version', 'geo.version must be 1'); return out; }
  if (!Array.isArray(geo.rules) || geo.rules.length === 0) { add('no_rules', 'at least one rule is required'); return out; }
  if (geo.rules.length > GEO_LIMITS.maxRules) add('too_many_rules', `at most ${GEO_LIMITS.maxRules} rules`);
  if (!(AUDIENCE_PRESENCE as readonly string[]).includes(geo.audience_presence)) add('bad_audience_presence', 'audience_presence must be people_in_area or people_in_or_interested');
  for (const l of geo.languages ?? []) if (!LANG.test(l)) add('bad_language', `language "${l}" must be a lower-case primary subtag like "en"`);

  const ids = new Set<string>();
  const keys = new Map<string, GeoMode>();
  for (const r of geo.rules) {
    if (!r.id) add('missing_id', 'rule id is required');
    else if (ids.has(r.id)) add('duplicate_id', `duplicate rule id ${r.id}`, r.id);
    ids.add(r.id);
    if (r.mode !== 'include' && r.mode !== 'exclude') add('bad_mode', 'mode must be include or exclude', r.id);
    if (!r.label || !r.label.trim()) add('missing_label', 'label is required', r.id);
    if (!(GEO_KINDS as readonly string[]).includes(r.kind)) { add('bad_kind', `unknown kind ${String((r as { kind: unknown }).kind)}`, r.id); continue; }
    validateRuleBody(r, add, opts);
    const k = ruleKey(r);
    const prev = keys.get(k);
    if (prev && prev !== r.mode) add('conflict', `same area is both included and excluded (${r.label})`, r.id);
    keys.set(k, r.mode);
  }
  const includes = geo.rules.filter((r) => r.mode === 'include');
  if (includes.length === 0) add('no_include', 'at least one include rule is required');
  // An exclude of a whole country makes no sense and would hide a widening bug.
  for (const r of geo.rules) if (r.mode === 'exclude' && r.kind === 'country') add('exclude_country', 'a country cannot be excluded; include other places instead', r.id);
  // US only unless the owner acknowledged. Radius has no country, so it is checked by the plan owner flag only.
  if (!opts.ownerAckInternational) {
    for (const r of includes) {
      const c = countriesOf(r);
      if (c && c !== 'US') add('international_needs_ack', `${r.label}: non-US targeting needs owner_ack_international`, r.id);
    }
  }
  return out;
}

function validateRuleBody(r: GeoRule, add: (c: string, m: string, id?: string) => void, _opts: unknown): void {
  switch (r.kind) {
    case 'country':
      if (!r.country || !ISO2.test(r.country.iso2)) add('bad_country', 'country.iso2 must be two capital letters', r.id);
      break;
    case 'region':
      if (!r.region || !ISO2.test(r.region.country) || !r.region.code?.trim()) add('bad_region', 'region needs country (ISO2) and code', r.id);
      break;
    case 'dma':
      if (!r.dma || !/^\d{3}$/.test(r.dma.code)) add('bad_dma', 'dma.code must be a 3-digit Nielsen code', r.id);
      break;
    case 'city':
      if (!r.city || !ISO2.test(r.city.country) || !r.city.name?.trim()) add('bad_city', 'city needs country (ISO2) and name', r.id);
      break;
    case 'postal_list': {
      const p = r.postal_list;
      if (!p || !ISO2.test(p.country) || !Array.isArray(p.codes) || p.codes.length === 0) { add('bad_postal_list', 'postal_list needs country and at least one code', r.id); break; }
      if (p.codes.length > GEO_LIMITS.maxPostalCodesPerList) add('postal_list_too_long', `at most ${GEO_LIMITS.maxPostalCodesPerList} codes per list`, r.id);
      if (p.codes.some((c) => typeof c !== 'string' || !c.trim())) add('bad_postal_code', 'postal codes must be non-empty strings', r.id);
      if (new Set(p.codes).size !== p.codes.length) add('duplicate_postal_code', 'postal codes must be unique within a list', r.id);
      break;
    }
    case 'radius': {
      const d = r.radius;
      if (!d || !Number.isFinite(d.lat) || !Number.isFinite(d.lng) || d.lat < -90 || d.lat > 90 || d.lng < -180 || d.lng > 180) { add('bad_radius_center', 'radius needs a valid lat/lng', r.id); break; }
      if (d.unit !== 'mi' && d.unit !== 'km') { add('bad_radius_unit', 'radius unit must be mi or km', r.id); break; }
      const mi = radiusMi(d);
      if (!(mi >= GEO_LIMITS.radiusMinMi - 1e-9 && mi <= GEO_LIMITS.radiusMaxMi + 1e-9)) add('radius_out_of_range', `radius must be ${GEO_LIMITS.radiusMinMi} to ${GEO_LIMITS.radiusMaxMi} mi`, r.id);
      break;
    }
  }
}

/** Canonical JSON: sorted keys, so equal documents hash equal. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}
export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Hash of the neutral geo. Rule order and postal code order do not matter. */
export function geoHash(geo: GeoTargeting): string {
  const rules = geo.rules
    .map((r) => (r.kind === 'postal_list' ? { ...r, postal_list: { ...r.postal_list, codes: [...r.postal_list.codes].sort() } } : r))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sha256(canonicalJson({ ...geo, rules, languages: geo.languages ? [...geo.languages].sort() : undefined }));
}

/** One-line English summary for cards and approvals. */
export function summarizeGeo(geo: GeoTargeting): string {
  const part = (r: GeoRule) => (r.kind === 'radius' ? `${r.radius.distance} ${r.radius.unit} around ${r.label}` : r.label);
  const inc = geo.rules.filter((r) => r.mode === 'include').map(part);
  const exc = geo.rules.filter((r) => r.mode === 'exclude').map(part);
  return inc.join(' + ') + (exc.length ? ` excluding ${exc.join(', ')}` : '');
}
