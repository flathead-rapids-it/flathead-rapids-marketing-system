/** Pure GeoPicker logic: edit rules, check them, worst-case summary, URL state. No React, tests run in node. */
import type { AudiencePresence, Fidelity, GeoKind, GeoMode, GeoRule, GeoTargeting, GeoUi, PlatformSupport, RuleBody } from './types';
import { GEO_KINDS } from './types';

export const MAX_RULES = 50;
export const RADIUS_MIN_MI = 1;
export const RADIUS_MAX_MI = 50;
export const MAX_POSTAL_CODES = 5000;
const KM_PER_MI = 1.609344;

export const KIND_LABEL: Record<GeoKind, string> = {
  country: 'Country', region: 'State', dma: 'Metro', city: 'City', postal_list: 'ZIP list', radius: 'Radius',
};
export const PRESENCE_LABEL: Record<AudiencePresence, { title: string; help: string }> = {
  people_in_area: { title: 'People in these places', help: 'Only people who are there (or live there).' },
  people_in_or_interested: { title: 'People in or interested in these places', help: 'Also people who show interest in the place. Reaches more people.' },
};

export const emptyGeo = (): GeoTargeting => ({ version: 1, rules: [], audience_presence: 'people_in_area' });

export function radiusMi(r: { distance: number; unit: 'mi' | 'km' }): number {
  return r.unit === 'mi' ? r.distance : r.distance / KM_PER_MI;
}

/** Same-area key, same as ads-core ruleKey(), so a conflict here is a conflict there. */
export function ruleKey(r: GeoRule | (RuleBody & { mode?: GeoMode })): string {
  switch (r.kind) {
    case 'country': return `country:${r.country.iso2}`;
    case 'region': return `region:${r.region.country}-${r.region.code}`;
    case 'dma': return `dma:${r.dma.code}`;
    case 'city': return `city:${r.city.country}-${r.city.region ?? ''}-${r.city.name.toLowerCase()}`;
    case 'postal_list': return `postal_list:${r.postal_list.country}`;
    case 'radius': return `radius:${r.radius.lat.toFixed(4)},${r.radius.lng.toFixed(4)},${radiusMi(r.radius).toFixed(2)}`;
  }
}

/** Short text for a rule's size, e.g. "15 mi around Kalispell". */
export function describeRule(r: GeoRule): string {
  switch (r.kind) {
    case 'postal_list': return `${r.postal_list.codes.length} ZIP code${r.postal_list.codes.length === 1 ? '' : 's'}`;
    default: return r.label;
  }
}

export interface EditResult { geo: GeoTargeting; error?: string }

/** Add a rule. Refuses a repeat of the same area (either mode) and more than MAX_RULES. */
export function addRule(geo: GeoTargeting, body: RuleBody, mode: GeoMode, id: string): EditResult {
  if (geo.rules.length >= MAX_RULES) return { geo, error: `You can add at most ${MAX_RULES} places.` };
  const rule = { ...body, id, mode } as GeoRule;
  const key = ruleKey(rule);
  const same = geo.rules.find((r) => ruleKey(r) === key);
  if (same) {
    return { geo, error: same.mode === mode ? `${rule.label} is already in the list.` : `${rule.label} is already in the list as “${same.mode === 'include' ? 'Include' : 'Not these'}”. Remove it first.` };
  }
  if (rule.kind === 'radius' && (radiusMi(rule.radius) < RADIUS_MIN_MI || radiusMi(rule.radius) > RADIUS_MAX_MI)) {
    return { geo, error: `Radius must be ${RADIUS_MIN_MI} to ${RADIUS_MAX_MI} miles.` };
  }
  if (rule.kind === 'country' && mode === 'exclude') return { geo, error: 'A whole country cannot be excluded. Include other places instead.' };
  return { geo: { ...geo, rules: [...geo.rules, rule] } };
}

export function removeRule(geo: GeoTargeting, id: string): GeoTargeting {
  return { ...geo, rules: geo.rules.filter((r) => r.id !== id) };
}

/** Flip one rule between include and exclude. Refuses when that would make a conflict or a country exclude. */
export function toggleMode(geo: GeoTargeting, id: string): EditResult {
  const r = geo.rules.find((x) => x.id === id);
  if (!r) return { geo, error: 'That place is not in the list.' };
  const mode: GeoMode = r.mode === 'include' ? 'exclude' : 'include';
  if (r.kind === 'country' && mode === 'exclude') return { geo, error: 'A whole country cannot be excluded. Include other places instead.' };
  return { geo: { ...geo, rules: geo.rules.map((x) => (x.id === id ? ({ ...x, mode } as GeoRule) : x)) } };
}

export function setPresence(geo: GeoTargeting, p: AudiencePresence): GeoTargeting {
  return { ...geo, audience_presence: p };
}

/** Parse pasted ZIP codes: 5 digits (optionally +4), separated by space, comma, semicolon or new line. */
export function parsePostalCodes(text: string): { codes: string[]; bad: string[] } {
  const seen = new Set<string>();
  const bad: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    if (!raw) continue;
    const m = /^(\d{5})(?:-\d{4})?$/.exec(raw);
    if (!m) { if (!bad.includes(raw)) bad.push(raw); continue; }
    seen.add(m[1]);
  }
  return { codes: [...seen], bad };
}

export interface GeoProblem { code: string; message: string; rule_id?: string }

/** The checks a person can fix on this screen. The service re-checks everything (validateGeo in ads-core). */
export function localProblems(geo: GeoTargeting): GeoProblem[] {
  const out: GeoProblem[] = [];
  if (!geo.rules.some((r) => r.mode === 'include')) out.push({ code: 'no_include', message: 'Add at least one place to include.' });
  if (geo.rules.length > MAX_RULES) out.push({ code: 'too_many_rules', message: `Use at most ${MAX_RULES} places.` });
  const seen = new Map<string, GeoMode>();
  for (const r of geo.rules) {
    const k = ruleKey(r);
    const prev = seen.get(k);
    if (prev && prev !== r.mode) out.push({ code: 'conflict', message: `${r.label} is both included and excluded.`, rule_id: r.id });
    seen.set(k, r.mode);
    if (r.kind === 'radius') {
      const mi = radiusMi(r.radius);
      if (!(mi >= RADIUS_MIN_MI && mi <= RADIUS_MAX_MI)) out.push({ code: 'bad_radius', message: `${r.label}: radius must be ${RADIUS_MIN_MI} to ${RADIUS_MAX_MI} miles.`, rule_id: r.id });
    }
    if (r.kind === 'country' && r.mode === 'exclude') out.push({ code: 'exclude_country', message: 'A whole country cannot be excluded.', rule_id: r.id });
  }
  return out;
}

// ---------------------------------------------------------------- worst case

const RANK: Record<Fidelity, number> = { exact: 0, approximated: 1, unsupported: 2 };
export const worstFidelity = (xs: Fidelity[]): Fidelity => xs.reduce<Fidelity>((w, x) => (RANK[x] > RANK[w] ? x : w), 'exact');

export interface PlatformBadge { platform: string; name: string; fidelity: Fidelity; reasons: string[]; fan_out_count: number }

/** One badge per platform: the worst result over all rules and the audience choice. */
export function platformBadges(support: PlatformSupport[]): PlatformBadge[] {
  return support.map((p) => {
    const f = worstFidelity([...p.rules.map((r) => r.fidelity), p.audience_presence.fidelity, ...(p.plan_issues.length ? (['unsupported'] as Fidelity[]) : [])]);
    const reasons = [...p.rules.filter((r) => r.fidelity !== 'exact' && r.reason).map((r) => r.reason as string), ...(p.audience_presence.fidelity !== 'exact' && p.audience_presence.reason ? [p.audience_presence.reason] : []), ...p.plan_issues];
    return { platform: p.platform, name: p.name, fidelity: f, reasons: [...new Set(reasons)], fan_out_count: p.fan_out_count };
  });
}

export interface WorstCase { level: 'empty' | 'ok' | 'warn' | 'blocked'; lines: string[] }

/** Plain-English worst case. "warn": a platform shows a wider or different area than asked. "blocked": a platform cannot do it. */
export function worstCase(geo: GeoTargeting, support: PlatformSupport[]): WorstCase {
  if (geo.rules.length === 0) return { level: 'empty', lines: ['No places yet.'] };
  const inc = geo.rules.filter((r) => r.mode === 'include').length;
  const exc = geo.rules.length - inc;
  const lines = [`${inc} place${inc === 1 ? '' : 's'} included, ${exc} excluded.`];
  const badges = platformBadges(support);
  const blocked = badges.filter((b) => b.fidelity === 'unsupported');
  const approx = badges.filter((b) => b.fidelity === 'approximated');
  if (blocked.length) lines.push(`Cannot be sent to: ${blocked.map((b) => b.name).join(', ')}. Nothing is widened for them.`);
  if (approx.length) lines.push(`Nearest match, not exact, on: ${approx.map((b) => b.name).join(', ')}. The area may be wider than you chose.`);
  for (const b of badges) if (b.fan_out_count > 1) lines.push(`${b.name} makes ${b.fan_out_count} separate ad sets, and the budget is split between them.`);
  if (geo.audience_presence === 'people_in_or_interested') lines.push('Includes people who are interested in these places but not there.');
  if (!blocked.length && !approx.length) lines.push('Every platform checked matches what you chose.');
  return { level: blocked.length ? 'blocked' : approx.length || geo.audience_presence === 'people_in_or_interested' ? 'warn' : 'ok', lines };
}

// ---------------------------------------------------------------- URL state
//
// ?geo=<base64url of JSON {v:1,p:'a'|'i',r:[rule,...]}>   the rules, exactly as stored (ids included)
// ?gadd=<kind>                                            the Add sheet is open on that tab
// ?gq=<text>                                              the text in the search box
// Other params are left alone. No rules and default presence: no ?geo= at all.

const PRES_CODE: Record<AudiencePresence, 'a' | 'i'> = { people_in_area: 'a', people_in_or_interested: 'i' };

function b64urlEncode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s: string): string {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function encodeGeo(geo: GeoTargeting): string | null {
  if (geo.rules.length === 0 && geo.audience_presence === 'people_in_area') return null;
  return b64urlEncode(JSON.stringify({ v: 1, p: PRES_CODE[geo.audience_presence], r: geo.rules }));
}

const isStr = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function parseRule(x: unknown): GeoRule | null {
  if (!isObj(x) || !isStr(x.id) || !isStr(x.label) || (x.mode !== 'include' && x.mode !== 'exclude')) return null;
  if (!(GEO_KINDS as readonly unknown[]).includes(x.kind)) return null;
  const b = { id: x.id, mode: x.mode as GeoMode, label: x.label };
  const k = x.kind as GeoKind;
  const o = x[k];
  if (!isObj(o)) return null;
  switch (k) {
    case 'country': return isStr(o.iso2) ? { ...b, kind: k, country: { iso2: o.iso2 } } : null;
    case 'region': return isStr(o.country) && isStr(o.code) ? { ...b, kind: k, region: { country: o.country, code: o.code } } : null;
    case 'dma': return isStr(o.code) ? { ...b, kind: k, dma: { code: o.code } } : null;
    case 'city': return isStr(o.country) && isStr(o.name) ? { ...b, kind: k, city: { country: o.country, name: o.name, ...(isStr(o.region) ? { region: o.region } : {}), ...(isNum(o.geoname_id) ? { geoname_id: o.geoname_id } : {}) } } : null;
    case 'postal_list': return isStr(o.country) && Array.isArray(o.codes) && o.codes.length <= MAX_POSTAL_CODES && o.codes.every(isStr) ? { ...b, kind: k, postal_list: { country: o.country, codes: o.codes as string[] } } : null;
    case 'radius': return isNum(o.lat) && isNum(o.lng) && isNum(o.distance) && (o.unit === 'mi' || o.unit === 'km') ? { ...b, kind: k, radius: { lat: o.lat, lng: o.lng, distance: o.distance, unit: o.unit } } : null;
  }
}

/** `unreadable` is true when ?geo= was there but could not be read (cut link, edited by hand). The caller shows the not-found state. */
export function decodeGeo(value: string | null): { geo: GeoTargeting; unreadable: boolean } {
  if (!value) return { geo: emptyGeo(), unreadable: false };
  try {
    const j: unknown = JSON.parse(b64urlDecode(value));
    if (!isObj(j) || j.v !== 1 || !Array.isArray(j.r) || j.r.length > MAX_RULES) throw new Error('shape');
    const rules = j.r.map(parseRule);
    if (rules.some((r) => r === null)) throw new Error('rule');
    const ids = new Set((rules as GeoRule[]).map((r) => r.id));
    if (ids.size !== rules.length) throw new Error('dup');
    const presence: AudiencePresence | null = j.p === 'a' ? 'people_in_area' : j.p === 'i' ? 'people_in_or_interested' : null;
    if (!presence) throw new Error('presence');
    return { geo: { version: 1, rules: rules as GeoRule[], audience_presence: presence }, unreadable: false };
  } catch {
    return { geo: emptyGeo(), unreadable: true };
  }
}

/** Changes to hand to withParams() (components/../lib/deeplink) for the picker's state. */
export function geoParams(geo: GeoTargeting, ui: GeoUi): Record<'geo' | 'gadd' | 'gq', string | null> {
  return { geo: encodeGeo(geo), gadd: ui.add, gq: ui.add && ui.q ? ui.q : null };
}

export function readGeoParams(search: string): { geo: GeoTargeting; unreadable: boolean; ui: GeoUi } {
  const p = new URLSearchParams(search);
  const add = p.get('gadd');
  const kind = (GEO_KINDS as readonly string[]).includes(add ?? '') ? (add as GeoKind) : null;
  return { ...decodeGeo(p.get('geo') || null), ui: { add: kind, q: kind ? p.get('gq') ?? '' : '' } };
}
