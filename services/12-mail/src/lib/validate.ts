// Small input checks for request bodies. Every route runs its input through these before any SQL.
import { badRequest } from './errors.js';

type Body = Record<string, unknown>;

export function bodyObject(body: unknown): Body {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Send a JSON object');
  return body as Body;
}

export function text(v: unknown, name: string, opts: { max?: number; required?: boolean } = {}): string | undefined {
  const { max = 200, required = false } = opts;
  if (v === undefined || v === null || v === '') {
    if (required) throw badRequest(`${name} is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw badRequest(`${name} must be text`);
  const t = v.trim();
  if (!t) {
    if (required) throw badRequest(`${name} is required`);
    return undefined;
  }
  if (t.length > max) throw badRequest(`${name} is longer than ${max} characters`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t)) throw badRequest(`${name} has control characters`);
  return t;
}

export function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[], opts: { required?: boolean } = {}): T | undefined {
  if (v === undefined || v === null) {
    if (opts.required) throw badRequest(`${name} is required (${allowed.join(', ')})`);
    return undefined;
  }
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw badRequest(`${name} must be one of: ${allowed.join(', ')}`);
  return v as T;
}

export function bool(v: unknown, name: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw badRequest(`${name} must be true or false`);
  return v;
}

export function int(v: unknown, name: string, min: number, max: number): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw badRequest(`${name} must be a whole number from ${min} to ${max}`);
  return v;
}

/** YYYY-MM-DD that is a real calendar day. */
export function date(v: unknown, name: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest(`${name} must be a date like 2026-09-01`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw badRequest(`${name} is not a real date`);
  return v;
}

/** Only the keys in `allowed` may appear, so a typo is an error and not a silently ignored field. */
export function onlyKeys(body: Body, allowed: readonly string[]): void {
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) throw badRequest(`Unknown field: ${extra.join(', ')}`);
}

/** E.164 (+14065550123) from what staff typed, or null. A US number without +1 is accepted. Spaces, dots, dashes and brackets are dropped. */
export function normPhone(raw: string): string | null {
  const digits = raw.replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^1?\d{10}$/.test(digits)) return `+1${digits.slice(-10)}`;
  return null;
}

/** Trimmed, lower-cased email, or null when it does not look like exactly one address. */
export function normEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/.test(e)) return null;
  return e;
}
