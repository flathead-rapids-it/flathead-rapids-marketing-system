/**
 * FIXTURES ONLY. A small place list and a made-up platform support table so the picker works and tests run
 * with no service. The real resolver (GET /ads/v1/geo/search) and support check (adapter.supports()) replace
 * these through the `resolver` and `support` props. The table below is NOT the real capability of any platform.
 */
import type { GeoCandidate, GeoKind, GeoResolver, GeoRule, GeoTargeting, PlatformSupport, SupportProvider } from './types';

export const HOME_FIELD = { label: 'Home field (Kalispell)', lat: 48.192, lng: -114.3168 };

const PLACES: GeoCandidate[] = [
  { key: 'c-us', kind: 'country', label: 'United States', body: { kind: 'country', label: 'United States', country: { iso2: 'US' } } },
  { key: 'r-mt', kind: 'region', label: 'Montana', detail: 'State, United States', body: { kind: 'region', label: 'Montana', region: { country: 'US', code: 'MT' } } },
  { key: 'r-id', kind: 'region', label: 'Idaho', detail: 'State, United States', body: { kind: 'region', label: 'Idaho', region: { country: 'US', code: 'ID' } } },
  { key: 'r-wa', kind: 'region', label: 'Washington', detail: 'State, United States', body: { kind: 'region', label: 'Washington', region: { country: 'US', code: 'WA' } } },
  { key: 'd-762', kind: 'dma', label: 'Missoula', detail: 'Metro 762', body: { kind: 'dma', label: 'Missoula', dma: { code: '762' } } },
  { key: 'd-881', kind: 'dma', label: 'Spokane', detail: 'Metro 881', body: { kind: 'dma', label: 'Spokane', dma: { code: '881' } } },
  { key: 'k-kal', kind: 'city', label: 'Kalispell', detail: 'Montana, United States', body: { kind: 'city', label: 'Kalispell', city: { country: 'US', region: 'MT', name: 'Kalispell' } }, center: { lat: 48.192, lng: -114.3168 } },
  { key: 'k-whi', kind: 'city', label: 'Whitefish', detail: 'Montana, United States', body: { kind: 'city', label: 'Whitefish', city: { country: 'US', region: 'MT', name: 'Whitefish' } }, center: { lat: 48.4111, lng: -114.3376 } },
  { key: 'k-mis', kind: 'city', label: 'Missoula', detail: 'Montana, United States', body: { kind: 'city', label: 'Missoula', city: { country: 'US', region: 'MT', name: 'Missoula' } }, center: { lat: 46.8721, lng: -113.994 } },
];

const matches = (c: GeoCandidate, q: string) => `${c.label} ${c.detail ?? ''}`.toLowerCase().includes(q.toLowerCase());

/** Instant, no delay. `delayMs` simulates a slow service (spinner checks). Text "fail" rejects. */
export function fixtureResolver(delayMs = 0): GeoResolver {
  return async (q) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const text = q.text.trim();
    if (text.toLowerCase() === 'fail') throw new Error('fixture failure');
    if (!text) return [];
    // A radius center is a city.
    const kind: GeoKind = q.kind === 'radius' ? 'city' : q.kind;
    return PLACES.filter((p) => p.kind === kind && matches(p, text));
  };
}

type Table = { name: string; platform: string; kinds: Partial<Record<GeoKind, 'exact' | 'approximated' | 'unsupported'>>; excludeRadius: boolean; presence: 'exact' | 'approximated'; radiusFanOut: boolean };
const TABLE: Table[] = [
  { platform: 'meta_ads', name: 'Meta', kinds: { country: 'exact', region: 'exact', dma: 'approximated', city: 'exact', postal_list: 'exact', radius: 'exact' }, excludeRadius: true, presence: 'exact', radiusFanOut: true },
  { platform: 'google_ads', name: 'Google', kinds: { country: 'exact', region: 'exact', dma: 'exact', city: 'exact', postal_list: 'exact', radius: 'exact' }, excludeRadius: false, presence: 'approximated', radiusFanOut: false },
  { platform: 'tiktok_ads', name: 'TikTok', kinds: { country: 'exact', region: 'exact', dma: 'exact', city: 'exact', postal_list: 'unsupported', radius: 'unsupported' }, excludeRadius: false, presence: 'approximated', radiusFanOut: false },
];

export const fixtureSupport: SupportProvider = (geo: GeoTargeting): PlatformSupport[] =>
  TABLE.map((t) => {
    const rules = geo.rules.map((r: GeoRule) => {
      let f = t.kinds[r.kind] ?? 'unsupported';
      let reason: string | undefined;
      if (r.kind === 'radius' && r.mode === 'exclude' && !t.excludeRadius) { f = 'unsupported'; reason = `${t.name} cannot exclude a radius.`; }
      else if (f === 'unsupported') reason = `${t.name} cannot target by ${r.kind === 'postal_list' ? 'ZIP code' : r.kind}.`;
      else if (f === 'approximated') reason = `${t.name} has no exact ${r.kind === 'dma' ? 'metro area' : r.kind}; it uses the nearest match.`;
      return { rule_id: r.id, fidelity: f, ...(reason ? { reason } : {}) };
    });
    const radii = geo.rules.filter((r) => r.kind === 'radius' && r.mode === 'include').length;
    const presenceOk = geo.audience_presence === 'people_in_or_interested' || t.presence === 'exact';
    return {
      platform: t.platform,
      name: t.name,
      rules,
      audience_presence: presenceOk ? { fidelity: 'exact' as const } : { fidelity: 'approximated' as const, reason: `${t.name} cannot limit to people who are there; it also includes people interested in the place.` },
      fan_out_count: t.radiusFanOut && radii > 1 ? radii : 1,
      plan_issues: [],
    };
  });
