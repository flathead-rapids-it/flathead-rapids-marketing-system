/**
 * OAuth 1.0a request signing (HMAC-SHA1) for the X Ads API. Kept in this folder on purpose
 * (review 2.12: no shared signing package; Amazon LwA will have its own copy).
 *
 * X says all Ads API calls use OAuth 1.0a with a user access token (docs.x.com, Rate limiting, Authentication).
 * Signed parameters: the oauth_* set, the URL query, and any application/x-www-form-urlencoded body.
 * A JSON body is NOT part of the signature (RFC 5849 3.4.1.3.1), so the batch endpoint signs the URL only.
 *
 * Nothing here logs or returns a secret. The Authorization header is built per request and never stored.
 */
import { createHmac, randomBytes } from 'node:crypto';

export interface OAuth1Credentials {
  consumer_key: string;
  consumer_secret: string;
  access_token: string;
  access_secret: string;
}

/** RFC 3986 percent-encoding (encodeURIComponent leaves !'()* unescaped). */
export const pctEncode = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  /** URL without query string or fragment. */
  baseUrl: string;
  /** Query and form params that belong in the signature. */
  params: Array<[string, string]>;
  creds: OAuth1Credentials;
  /** Unix seconds. */
  timestamp: number;
  nonce: string;
}

/** The signature base string and the HMAC-SHA1 signature (base64). Pure. */
export function oauthSignature(i: SignInput): { base: string; signature: string; oauth: Array<[string, string]> } {
  const oauth: Array<[string, string]> = [
    ['oauth_consumer_key', i.creds.consumer_key],
    ['oauth_nonce', i.nonce],
    ['oauth_signature_method', 'HMAC-SHA1'],
    ['oauth_timestamp', String(i.timestamp)],
    ['oauth_token', i.creds.access_token],
    ['oauth_version', '1.0'],
  ];
  const all = [...i.params, ...oauth]
    .map(([k, v]) => [pctEncode(k), pctEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const paramString = all.map(([k, v]) => `${k}=${v}`).join('&');
  const base = [i.method.toUpperCase(), pctEncode(i.baseUrl), pctEncode(paramString)].join('&');
  const key = `${pctEncode(i.creds.consumer_secret)}&${pctEncode(i.creds.access_secret)}`;
  const signature = createHmac('sha1', key).update(base).digest('base64');
  return { base, signature, oauth };
}

/** Value of the Authorization header. */
export function authorizationHeader(i: SignInput): string {
  const { signature, oauth } = oauthSignature(i);
  const parts = [...oauth, ['oauth_signature', signature] as [string, string]].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return `OAuth ${parts.map(([k, v]) => `${pctEncode(k)}="${pctEncode(v)}"`).join(', ')}`;
}

export const newNonce = (): string => randomBytes(16).toString('hex');
