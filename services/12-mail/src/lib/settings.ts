// mail_settings: the keys the service knows, their defaults and how a value is checked. Later PRs add keys here.
// The send mode (off, dryrun, allowlist, live) is NOT a setting: it is the MAIL_SEND_MODE environment variable.
import type { Queryable } from './db.js';
import { badRequest } from './errors.js';
import { text } from './validate.js';

interface Key {
  default: string;
  /** Returns the cleaned text to store, or throws a 400. */
  check: (v: unknown) => string;
}

const whole = (name: string, min: number, max: number) => (v: unknown): string => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} must be a whole number from ${min} to ${max}`);
  return String(n);
};

export function isZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

export const SETTING_KEYS: Record<string, Key> = {
  timezone: {
    default: 'America/Denver',
    check: (v) => {
      const z = text(v, 'timezone', { required: true, max: 64 })!;
      if (!isZone(z)) throw badRequest('timezone must be an IANA zone like America/Denver');
      return z;
    },
  },
  // The footer of marketing mail. Text, not checked beyond length and control characters.
  postal_address: { default: '', check: (v) => text(v, 'postal_address', { required: true, max: 300 })! },
  send_rate_per_sec: { default: '5', check: whole('send_rate_per_sec', 1, 50) },
  daily_cap: { default: '5000', check: whole('daily_cap', 0, 1000000) },
};

export const SETTING_NAMES = Object.keys(SETTING_KEYS);

/** One setting, or its default when no row exists. */
export async function getSetting(q: Queryable, key: string): Promise<string> {
  const { rows } = await q.query(`SELECT value FROM mail_settings WHERE key = $1`, [key]);
  return rows[0]?.value ?? SETTING_KEYS[key].default;
}
