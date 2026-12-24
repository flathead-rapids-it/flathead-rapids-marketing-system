// Free audience location for an organic Facebook Page post (no ad spend).
// Meta docs (Page feed, POST /{page-id}/feed): `targeting` = hard limit (only people in geo_locations can see the post),
// `feed_targeting` = soft preference (people there are more likely to see it, others still may).
// Not set: nothing is sent and the post behaves as before.

export interface Audience {
  /** only = hard limit (`targeting`). prefer = soft (`feed_targeting`). */
  mode: 'only' | 'prefer';
  countries: string[];
  /** Meta region keys (Targeting Search, type adgeolocation). */
  regions: string[];
  cities: { key: string; radius?: number; distance_unit?: 'mile' | 'kilometer' }[];
}

/** What each kind of post can do. Anything not 'supported' is refused when a location is set, never silently ignored. */
export const AUDIENCE_SUPPORT = {
  facebook_photo_post: 'supported', // /feed with attached_media: the documented params of the same edge, not yet seen working on a real post
  facebook_text_post: 'supported',
  facebook_link_post: 'supported',
  facebook_reel: 'unsupported', // video_reels lists targeting, but the docs do not say which phase reads it. A wrong phase would leak the post to everyone.
  instagram: 'unsupported', // no targeting parameter found in the Instagram publishing docs
} as const;

export const AUDIENCE_NO_INSTAGRAM = 'A location limit works on Facebook only. Remove Instagram from the targets or remove the location.';
export const AUDIENCE_NO_REEL = 'A location limit is not supported for Reels. Remove the location.';

const COUNTRY = /^[A-Z]{2}$/;
const KEY = /^\d{1,20}$/;

/** Checks the `audience` field of a publish request. Undefined when absent. */
export function parseAudience(raw: unknown, bad: (m: string) => never): Audience | undefined {
  if (raw === undefined || raw === null) return undefined;
  const a = raw as Record<string, any>;
  if (typeof a !== 'object' || Array.isArray(a)) bad('audience must be an object');
  for (const k of Object.keys(a)) if (!['mode', 'countries', 'regions', 'cities'].includes(k)) bad(`audience has an unknown field: ${k.slice(0, 20)}`);
  if (a.mode !== 'only' && a.mode !== 'prefer') bad('audience.mode must be only or prefer');
  const list = (v: unknown, name: string, max: number): unknown[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > max) bad(`audience.${name} must be a list of at most ${max}`);
    return v as unknown[];
  };
  const countries = list(a.countries, 'countries', 25).map((c) => (typeof c === 'string' && COUNTRY.test(c) ? c : bad('audience.countries needs 2-letter codes such as US')));
  const regions = list(a.regions, 'regions', 200).map((r) => (typeof r === 'string' && KEY.test(r) ? r : bad('audience.regions needs Meta region keys as numeric strings')));
  const cities = list(a.cities, 'cities', 250).map((c: any) => {
    if (!c || typeof c.key !== 'string' || !KEY.test(c.key)) bad('each audience city needs a numeric string key');
    const unit = c.distance_unit ?? 'mile';
    if (unit !== 'mile' && unit !== 'kilometer') bad('distance_unit must be mile or kilometer');
    if (c.radius !== undefined) {
      const [lo, hi] = unit === 'mile' ? [10, 50] : [17, 80]; // Meta: 10-50 miles or 17-80 km
      if (typeof c.radius !== 'number' || !(c.radius >= lo && c.radius <= hi)) bad(`city radius must be ${lo} to ${hi} ${unit}s`);
      return { key: c.key, radius: c.radius, distance_unit: unit as 'mile' | 'kilometer' };
    }
    return { key: c.key };
  });
  if (countries.length + regions.length + cities.length === 0) bad('audience needs at least one country, region or city');
  return { mode: a.mode, countries: countries as string[], regions: regions as string[], cities };
}

/** The extra fields for the /feed call. */
export function audienceFields(a?: Audience): Record<string, unknown> {
  if (!a) return {};
  const geo: Record<string, unknown> = {};
  if (a.countries.length) geo.countries = a.countries;
  if (a.regions.length) geo.regions = a.regions.map((key) => ({ key }));
  if (a.cities.length) geo.cities = a.cities;
  return { [a.mode === 'only' ? 'targeting' : 'feed_targeting']: { geo_locations: geo } };
}
