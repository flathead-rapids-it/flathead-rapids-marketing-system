// Physical (postal) address checks. Pure: used by the route and by the CSV import. Club records only.
// US (the default): city, two letter state, ZIP as 12345 or 12345-6789. Other countries: city and a country code, the rest free text.
export interface Postal { line1: string; line2: string | null; city: string; region: string | null; postal_code: string | null; country: string }
export type PostalCheck = { ok: Postal } | { error: { code: string; message: string; field: string } };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const bad = (field: string, message: string, code = 'BAD_POSTAL'): PostalCheck => ({ error: { code, message, field } });

/** Every value is text or blank. A completely blank address is the caller's business (the import skips it). */
export function checkPostal(raw: Partial<Record<keyof Postal, string | null | undefined>>): PostalCheck {
  const v = (k: keyof Postal): string => (raw[k] ?? '').trim();
  const line1 = v('line1');
  const line2 = v('line2');
  const city = v('city');
  const region = v('region');
  const postal = v('postal_code');
  const country = (v('country') || 'US').toUpperCase();
  for (const [k, s, max] of [['line1', line1, 120], ['line2', line2, 120], ['city', city, 80], ['region', region, 80], ['postal_code', postal, 20]] as const) {
    if (s.length > max) return bad(k, `${k} is longer than ${max} characters`);
    if (CONTROL.test(s)) return bad(k, `${k} has control characters`);
  }
  if (!line1) return bad('line1', 'line1 is required');
  if (!city) return bad('city', 'city is required');
  if (!/^[A-Z]{2}$/.test(country)) return bad('country', 'country is a two letter code like US');
  if (country === 'US') {
    if (!/^[A-Za-z]{2}$/.test(region)) return bad('region', 'region is the two letter state code, like MT');
    if (!/^\d{5}(-\d{4})?$/.test(postal)) return bad('postal_code', 'postal_code is a ZIP code like 59901 or 59901-1234');
  }
  return { ok: { line1, line2: line2 || null, city, region: region ? (country === 'US' ? region.toUpperCase() : region) : null, postal_code: postal || null, country } };
}

/** Same street address of the same kind: the duplicate rule (case and spacing do not matter). */
export const postalKey = (kind: string, p: Pick<Postal, 'line1' | 'line2' | 'postal_code' | 'country'>): string =>
  [kind, p.line1, p.line2 ?? '', p.postal_code ?? '', p.country].map((s) => s.toLowerCase().replace(/\s+/g, ' ').trim()).join('|');

export const MAX_POSTAL_PER_PERSON = 5;
