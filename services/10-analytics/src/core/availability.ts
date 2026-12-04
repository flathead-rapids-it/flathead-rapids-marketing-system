// "Not available" is stored, never zero (design 5.2), and dim_key has one spelling (design 5.3).
import { AVAILABILITY, type Availability } from './types.js';

export interface Reading {
  value: number | null;
  availability: Availability;
  reason?: string;
}

export const ok = (value: number): Reading => {
  if (!Number.isFinite(value)) throw new Error('ok needs a finite number');
  return { value, availability: 'ok' };
};
/** The platform has no such metric for this object type. Written once, at first fetch. */
export const notOffered = (): Reading => ({ value: null, availability: 'na', reason: 'not_offered' });
/** The API answered with an empty set. Meta means "unavailable", not 0. */
export const emptyResponse = (): Reading => ({ value: null, availability: 'na', reason: 'empty_response' });
/** Not counted yet, or inside the settling time. */
export const pending = (reason = 'settling'): Reading => ({ value: null, availability: 'pending', reason });
/** Below a platform threshold (for example an Instagram Story under 5 viewers). */
export const restricted = (reason: string): Reading => ({ value: null, availability: 'restricted', reason });
/** The call failed. The object is retried. */
export const failed = (reason: string): Reading => ({ value: null, availability: 'error', reason });

/** Forces the invariant: a value exists only when availability is ok. Throws on a contradiction. */
export function checkReading(r: Reading): Reading {
  if (!AVAILABILITY.includes(r.availability)) throw new Error(`Unknown availability: ${r.availability}`);
  if (r.availability === 'ok') {
    if (r.value === null || !Number.isFinite(r.value)) throw new Error('availability ok needs a finite value');
    return r;
  }
  if (r.value !== null) throw new Error(`availability ${r.availability} must have a null value`);
  return r;
}

export interface Rollup {
  value_sum: number | null; // NULL when n_ok = 0
  n_ok: number;
  n_na: number; // na, restricted and error
  n_pending: number;
}

/** Adds only ok rows. Everything else is counted, never summed. */
export function rollup(rows: Reading[]): Rollup {
  let sum = 0;
  let n_ok = 0, n_na = 0, n_pending = 0;
  for (const r of rows) {
    if (r.availability === 'ok' && r.value !== null) { sum += r.value; n_ok++; }
    else if (r.availability === 'pending') n_pending++;
    else n_na++;
  }
  return { value_sum: n_ok > 0 ? sum : null, n_ok, n_na, n_pending };
}

/** A delta against the previous period is shown only when both periods have ok data. */
export const canCompare = (current: Rollup, previous: Rollup): boolean => current.n_ok > 0 && previous.n_ok > 0;

/** At most this many keys in one dim_key. */
export const MAX_DIM_KEYS = 3;
const DIM_NAME = /^[a-z_]+$/;

/** Sorted `k=v;k=v`. '' is the platform's total. Values may not contain ';' or '='. */
export function dimKey(dims: Record<string, string>): string {
  const keys = Object.keys(dims).sort();
  if (keys.length > MAX_DIM_KEYS) throw new Error(`dim_key may have at most ${MAX_DIM_KEYS} keys`);
  return keys
    .map((k) => {
      const v = String(dims[k]);
      if (!DIM_NAME.test(k)) throw new Error(`Bad dimension name: ${k}`);
      if (v === '' || /[;=]/.test(v)) throw new Error(`Bad value for dimension ${k}`);
      return `${k}=${v}`;
    })
    .join(';');
}

export function parseDimKey(key: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (key === '') return out;
  for (const part of key.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) throw new Error(`Bad dim_key: ${key}`);
    out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}
