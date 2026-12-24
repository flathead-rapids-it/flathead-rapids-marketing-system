/**
 * GeoPicker types. They mirror `@frys/ads-core` (packages/ads-core/src/geo.ts, adapter.ts) on purpose:
 * the portal does not depend on that package (it ships built files and the portal is a static export),
 * and the shapes are structural, so a value from ads-core is accepted here and the other way round.
 * If ads-core changes a field, the type check in the page that wires the picker to the API will fail.
 */

export const GEO_KINDS = ['country', 'region', 'dma', 'city', 'postal_list', 'radius'] as const;
export type GeoKind = (typeof GEO_KINDS)[number];
export type GeoMode = 'include' | 'exclude';
export type AudiencePresence = 'people_in_area' | 'people_in_or_interested';
export type Fidelity = 'exact' | 'approximated' | 'unsupported';

interface Base { id: string; mode: GeoMode; label: string }
export type GeoRule =
  | (Base & { kind: 'country'; country: { iso2: string } })
  | (Base & { kind: 'region'; region: { country: string; code: string } })
  | (Base & { kind: 'dma'; dma: { code: string } })
  | (Base & { kind: 'city'; city: { country: string; region?: string; name: string; geoname_id?: number } })
  | (Base & { kind: 'postal_list'; postal_list: { country: string; codes: string[] } })
  | (Base & { kind: 'radius'; radius: { lat: number; lng: number; distance: number; unit: 'mi' | 'km' } });

export interface GeoTargeting {
  version: 1;
  rules: GeoRule[];
  audience_presence: AudiencePresence;
}

/** A rule without id and mode: what a search result or the form produces. */
export type RuleBody = DistributiveOmit<GeoRule, 'id' | 'mode'>;
type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/** One search hit. `body` is what gets added when the person taps it. */
export interface GeoCandidate {
  key: string;
  label: string;
  /** Second line, e.g. "Montana, United States". */
  detail?: string;
  kind: GeoKind;
  body: RuleBody;
  /** Set on hits that can be a radius center. */
  center?: { lat: number; lng: number };
}

export interface GeoSearchQuery { text: string; kind: GeoKind }
/** Injected. Rejects on failure. The real one (GET /ads/v1/geo/search, backed by adapter resolve()) arrives with the B slices. */
export type GeoResolver = (q: GeoSearchQuery, signal?: AbortSignal) => Promise<GeoCandidate[]>;

export interface PlatformSupport {
  platform: string;
  /** Human name shown on the badge. */
  name: string;
  rules: Array<{ rule_id: string; fidelity: Fidelity; reason?: string }>;
  audience_presence: { fidelity: Fidelity; reason?: string };
  /** Number of platform objects (ad sets) one send would make. */
  fan_out_count: number;
  plan_issues: string[];
}
/** Injected. Pure. The real one calls adapter.supports() through the ads service. */
export type SupportProvider = (geo: GeoTargeting) => PlatformSupport[];

/** Picker UI state that lives in the URL. */
export interface GeoUi { add: GeoKind | null; q: string }
