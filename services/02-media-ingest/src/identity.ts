// Pure helpers for "who is uploading": contact cleanup, one-time codes, and the
// signed "verified contact" token. No database, no AWS, no logging.
import { createHmac, randomInt, timingSafeEqual } from 'crypto';

export type ContactKind = 'email' | 'phone';

export const CODE_TTL_MS = 10 * 60_000;
export const MAX_TRIES = 5;
export const TOKEN_TTL_MS = 90 * 24 * 3600_000;
export const NAME_MAX = 100;

const EMAIL = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]{2,}$/;

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}

/** Returns E.164 (+15551234567) or null. A bare 10 digit or 1+10 digit number is treated as US/Canada. */
export function normalizePhone(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const digits = s.replace(/\D/g, '');
  let e164: string;
  if (s.startsWith('+')) e164 = `+${digits}`;
  else if (digits.length === 10) e164 = `+1${digits}`;
  else if (digits.length === 11 && digits.startsWith('1')) e164 = `+${digits}`;
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

export function normalizeName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const n = v.replace(/\s+/g, ' ').trim();
  return n.length >= 1 && n.length <= NAME_MAX ? n : null;
}

export const makeCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const hmac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest();

/** The code is only ever stored as this keyed hash, bound to the verification row. */
export const hashCode = (secret: string, id: string, code: string) => b64(hmac(secret, `code:${id}:${code}`));

/** Keyed hash so rate limits can count an IP without keeping the address. */
export const hashIp = (secret: string, ip: string) => b64(hmac(secret, `ip:${ip}`));

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type TokenClaims = { k: ContactKind; c: string; exp: number };

export function signToken(secret: string, k: ContactKind, c: string, now = Date.now()): { token: string; expires_at: string } {
  const exp = now + TOKEN_TTL_MS;
  const body = b64(JSON.stringify({ k, c, exp } satisfies TokenClaims));
  return { token: `${body}.${b64(hmac(secret, `token:${body}`))}`, expires_at: new Date(exp).toISOString() };
}

export function verifyContactToken(secret: string, token: unknown, now = Date.now()): TokenClaims | null {
  if (typeof token !== 'string' || !secret) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  if (!safeEqual(sig, b64(hmac(secret, `token:${body}`)))) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenClaims;
    if ((c.k !== 'email' && c.k !== 'phone') || typeof c.c !== 'string' || typeof c.exp !== 'number' || c.exp <= now) return null;
    return c;
  } catch {
    return null;
  }
}
