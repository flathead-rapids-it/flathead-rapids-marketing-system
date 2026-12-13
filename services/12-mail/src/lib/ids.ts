import { badRequest } from './errors.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A path or body id. 400 when it is not a UUID, so a typo never reaches SQL. Returned lower-case. */
export function uuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw badRequest(`${name} must be a UUID`, 'BAD_ID');
  return value.toLowerCase();
}
