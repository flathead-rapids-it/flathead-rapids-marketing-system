/**
 * Login with Amazon (LwA) access tokens for the Amazon Ads API.
 * Verified (advertising.amazon.com Ads API docs, read 2026-12-24, "Refresh tokens" and "Generate access and refresh tokens"):
 *  - POST https://api.amazon.com/auth/o2/token (NA), https://api.amazon.co.uk/auth/o2/token (EU), https://api.amazon.co.jp/auth/o2/token (FE)
 *  - form fields grant_type=refresh_token, refresh_token, client_id, client_secret
 *  - the answer holds access_token (starts "Atza|"), token_type "bearer", expires_in (3600 s). The refresh token comes back unchanged.
 *  - refresh tokens issued on or after 2026-07-30 expire 365 days after the advertiser's consent. A 400/401 invalid_grant here
 *    means the owner must authorise again; it is reported as an 'auth' error, never retried.
 * Uses ONLY the fetch injected through the context.
 */
import { AdsError, scrub } from '@frys/ads-core';
import type { BaseContext } from '@frys/ads-core';

export type AmazonRegion = 'NA' | 'EU' | 'FE';
export const REGIONS: readonly AmazonRegion[] = ['NA', 'EU', 'FE'];
export const TOKEN_URL: Record<AmazonRegion, string> = {
  NA: 'https://api.amazon.com/auth/o2/token',
  EU: 'https://api.amazon.co.uk/auth/o2/token',
  FE: 'https://api.amazon.co.jp/auth/o2/token',
};
export const API_HOST: Record<AmazonRegion, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

/** Refresh this long before the stated expiry so a token never dies mid-call. */
const SKEW_MS = 120_000;

export interface AmazonCreds {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  region: AmazonRegion;
}

export function credsOf(ctx: BaseContext): AmazonCreds {
  const c = ctx.credentials;
  const need = ['client_id', 'client_secret', 'refresh_token'] as const;
  const missing = need.filter((k) => !c?.[k]);
  if (!c || missing.length) throw new AdsError('auth', `Amazon credentials are missing: ${missing.join(', ')}`, { platform: 'amazon_ads', code: 'missing_credentials' });
  const region = (c.region || 'NA').toUpperCase();
  if (!(REGIONS as readonly string[]).includes(region)) throw new AdsError('refused', `Amazon region must be one of ${REGIONS.join(', ')}`, { platform: 'amazon_ads', code: 'bad_region' });
  return { client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token, region: region as AmazonRegion };
}

/** ads-core scrub() does not know Amazon tokens: they contain "|" ("Atza|..." access, "Atzr|..." refresh), which its Bearer pattern stops at. */
export const scrubAmazon = (text: string): string => scrub(text).replace(/\bAtz[ar]\|[A-Za-z0-9._~+/=|-]+/g, '[redacted]');

const form = (o: Record<string, string>): string => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

export class LwaTokens {
  /** key: client id + region + last 6 chars of the refresh token. The token itself is never a key or a log value. */
  private readonly cache = new Map<string, { token: string; expiresAtMs: number }>();

  private key(c: AmazonCreds): string { return `${c.client_id}|${c.region}|${c.refresh_token.slice(-6)}`; }

  forget(c: AmazonCreds): void { this.cache.delete(this.key(c)); }

  async get(ctx: BaseContext, c: AmazonCreds): Promise<string> {
    const nowMs = ctx.now().getTime();
    const hit = this.cache.get(this.key(c));
    if (hit && hit.expiresAtMs - SKEW_MS > nowMs) return hit.token;

    let res;
    try {
      res = await ctx.fetch(TOKEN_URL[c.region], {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form({ grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: c.client_id, client_secret: c.client_secret }),
        signal: ctx.signal,
      });
    } catch (e) {
      // Nothing was changed on Amazon's side by a token call, so this is always safe to retry.
      throw new AdsError('transient', scrubAmazon(`Login with Amazon was not reachable: ${e instanceof Error ? e.message : String(e)}`), { platform: 'amazon_ads', code: 'lwa_network' });
    }
    const text = await res.text();
    let json: { access_token?: unknown; expires_in?: unknown; error?: unknown } | undefined;
    try { json = text ? JSON.parse(text) : {}; } catch { json = undefined; }
    if (res.status >= 200 && res.status < 300) {
      const token = json?.access_token;
      if (typeof token !== 'string' || !token) throw new AdsError('auth', 'Login with Amazon answered without an access token', { platform: 'amazon_ads', httpStatus: res.status, code: 'lwa_no_token' });
      const ttl = typeof json?.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 3600;
      this.cache.set(this.key(c), { token, expiresAtMs: nowMs + ttl * 1000 });
      return token;
    }
    // Only the error CODE is quoted, never the body: a body can echo request fields.
    const code = typeof json?.error === 'string' ? json.error.slice(0, 60) : `http_${res.status}`;
    if (res.status === 429) throw new AdsError('rate', 'Login with Amazon throttled the token call', { platform: 'amazon_ads', httpStatus: 429, retryAfterS: Number(res.headers.get('retry-after')) || 60, code });
    if (res.status >= 500) throw new AdsError('transient', `Login with Amazon server error (${res.status})`, { platform: 'amazon_ads', httpStatus: res.status, code });
    throw new AdsError('auth', `Login with Amazon refused the refresh token (${code}); the owner must authorise again`, { platform: 'amazon_ads', httpStatus: res.status, code });
  }
}
