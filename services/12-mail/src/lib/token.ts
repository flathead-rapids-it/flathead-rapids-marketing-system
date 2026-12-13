// Signed tokens for links in mail (unsubscribe now, schedule calls later).
//
// Format:  <kid>.<base64url(payload)>.<base64url(HMAC-SHA256)>      payload = "<purpose>|<contact_point_id>|<send_id or empty>|<exp or empty>"
// - It carries no email and no name. It is bound to an ADDRESS (contact_point_id), not to a send row,
//   so it works for any mail and does not need the sends tables. send_id is optional context only.
// - purpose is signed: a token made for "unsub" is refused by any code that asks for another purpose.
// - kid names the key. Keys come from env: MAIL_TOKEN_KEY (current, signs new tokens) and MAIL_TOKEN_KEY_PREVIOUS
//   (still accepted, so old mails keep working after a rotation). Each is JSON {"kid":"k1","key":"..."}; an empty key is ignored.
// - exp (unix seconds) is optional. Unsubscribe tokens have none, because old mails must still work.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { UUID_RE } from './ids.js';
import { now } from './clock.js';

export type Purpose = 'unsub';
const PURPOSES: readonly string[] = ['unsub'];

export interface TokenKey { kid: string; key: string }

function readKey(raw: string | undefined, fallbackKid: string): TokenKey | null {
  if (!raw || !raw.trim()) return null;
  let kid = fallbackKid, key = raw.trim();
  if (key.startsWith('{')) {
    try {
      const j = JSON.parse(key);
      kid = String(j.kid ?? fallbackKid);
      key = String(j.key ?? '');
    } catch { return null; }
  }
  return key ? { kid, key } : null;
}

/** Current key first, then the previous one. Read on every call so a rotation needs no restart in tests. */
export function loadKeys(env: NodeJS.ProcessEnv = process.env): TokenKey[] {
  const cur = readKey(env.MAIL_TOKEN_KEY, env.MAIL_TOKEN_KID || 'k1');
  const prev = readKey(env.MAIL_TOKEN_KEY_PREVIOUS, 'previous');
  return [cur, prev].filter((k): k is TokenKey => !!k && k.kid !== 'none');
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const mac = (key: string, data: string) => createHmac('sha256', key).update(data).digest();

export interface TokenClaims { purpose: Purpose; contactPointId: string; sendId: string | null; exp: number | null }

export function signToken(c: { purpose: Purpose; contactPointId: string; sendId?: string | null; exp?: number | null }, keys = loadKeys()): string {
  const k = keys[0];
  if (!k) throw new Error('MAIL_TOKEN_KEY is not set');
  if (!UUID_RE.test(c.contactPointId) || (c.sendId && !UUID_RE.test(c.sendId))) throw new Error('token ids must be UUIDs');
  const body = b64(`${c.purpose}|${c.contactPointId.toLowerCase()}|${c.sendId?.toLowerCase() ?? ''}|${c.exp ?? ''}`);
  const head = `${k.kid}.${body}`;
  return `${head}.${b64(mac(k.key, head))}`;
}

/** The claims, or null for ANY problem (bad shape, unknown kid, wrong signature, wrong purpose, expired). One answer for all, so nothing can be probed. */
export function verifyToken(token: unknown, purpose: Purpose, keys = loadKeys()): TokenClaims | null {
  if (typeof token !== 'string' || token.length > 400) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [kid, body, sig] = parts;
  // An unknown kid still costs one HMAC, so timing does not tell a known kid from an unknown one.
  const key = keys.find((k) => k.kid === kid);
  const want = mac(key?.key ?? 'no-such-key', `${kid}.${body}`);
  let got: Buffer;
  try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (!key || got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const f = Buffer.from(body, 'base64url').toString('utf8').split('|');
  if (f.length !== 4 || !PURPOSES.includes(f[0]) || f[0] !== purpose) return null;
  if (!UUID_RE.test(f[1]) || (f[2] && !UUID_RE.test(f[2]))) return null;
  const exp = f[3] ? Number(f[3]) : null;
  if (exp !== null && (!Number.isFinite(exp) || exp * 1000 <= now().getTime())) return null;
  return { purpose, contactPointId: f[1], sendId: f[2] || null, exp };
}
