/**
 * Thin Google Ads REST client. Injected fetch only. Rules:
 *  - guard() is called by the caller before every request (kill path has none).
 *  - No developer token is sent: developer tokens were sunset on 2026-09-09 and the header is ignored.
 *  - Credentials: client_id, client_secret, refresh_token (OAuth user flow), optional login_customer_id.
 *    No credentials in the context means no Authorization header; the platform then answers 401 (auth).
 *  - Every operation is counted against the daily ops budget (see ops.ts).
 *  - A mutate that may have landed (network error after send, 5xx) is AdsError('unknown').
 */
import { AdsError, scrub, type BaseContext, type FetchResponse } from '@frys/ads-core';
import { createHash } from 'node:crypto';
import type { OpsBudget } from './ops.js';

export const API_VERSION = 'v26';
export const API_BASE = `https://googleads.googleapis.com/${API_VERSION}`;
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface CallSpec {
  /** Path after the version, e.g. `/customers/123/googleAds:search`. */
  path: string;
  body: Json;
  /** Operations this request counts for. */
  ops: number;
  /** A mutate (may change state): unclear outcomes become 'unknown' and are never retried here. */
  mutating: boolean;
  /** Kill path: counted but never refused by the ops budget. */
  kill?: boolean;
}

interface Token { value: string; expiresAt: number }

export class GoogleClient {
  private tokens = new Map<string, Token>();
  constructor(private readonly budget: OpsBudget) {}

  private async accessToken(ctx: BaseContext): Promise<string | undefined> {
    const c = ctx.credentials;
    if (!c || !c.refresh_token) return undefined;
    if (!c.client_id || !c.client_secret) throw new AdsError('auth', 'google credentials need client_id, client_secret and refresh_token', { platform: 'google_ads', code: 'bad_credentials' });
    const key = createHash('sha256').update(`${c.client_id}|${c.refresh_token}`).digest('hex');
    const hit = this.tokens.get(key);
    const now = ctx.now().getTime();
    if (hit && hit.expiresAt - 60_000 > now) return hit.value;
    const form = new URLSearchParams({ grant_type: 'refresh_token', client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token });
    let res: FetchResponse;
    try {
      res = await ctx.fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(), signal: ctx.signal });
    } catch (e) {
      throw new AdsError('transient', `google token request failed: ${(e as Error).message}`, { platform: 'google_ads' });
    }
    const text = await res.text();
    let j: Json = {};
    try { j = JSON.parse(text); } catch { /* keep {} */ }
    if (res.status >= 500) throw new AdsError('transient', `google token endpoint ${res.status}`, { platform: 'google_ads', httpStatus: res.status });
    if (res.status !== 200 || typeof j.access_token !== 'string') {
      // invalid_grant, invalid_client, unauthorized_client: the person must sign in again.
      throw new AdsError('auth', `google refused the refresh token (${scrub(String(j.error ?? res.status))})`, { platform: 'google_ads', httpStatus: res.status, code: String(j.error ?? 'token_refused') });
    }
    this.tokens.set(key, { value: j.access_token, expiresAt: now + (Number(j.expires_in) || 3600) * 1000 });
    return j.access_token;
  }

  forgetTokens(): void { this.tokens.clear(); }

  /** One Ads API request. Returns parsed JSON. Throws AdsError. */
  async call(ctx: BaseContext & { account: { env: 'sandbox' | 'production' } }, spec: CallSpec, retried = false): Promise<Json> {
    this.budget.charge(spec.ops, ctx.account.env, ctx.now(), spec.kill === true);
    const token = await this.accessToken(ctx);
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (ctx.credentials?.login_customer_id) headers['login-customer-id'] = ctx.credentials.login_customer_id.replace(/\D/g, '');
    let res: FetchResponse;
    try {
      res = await ctx.fetch(`${API_BASE}${spec.path}`, { method: 'POST', headers, body: JSON.stringify(spec.body), signal: ctx.signal });
    } catch (e) {
      const m = scrub((e as Error).message ?? String(e));
      if (spec.mutating) throw new AdsError('unknown', `google request may have landed (${m})`, { platform: 'google_ads', code: 'network_after_send' });
      throw new AdsError('transient', `google request failed (${m})`, { platform: 'google_ads' });
    }
    const text = await res.text();
    let j: Json = {};
    try { j = text ? JSON.parse(text) : {}; } catch { /* handled below */ }
    if (res.status === 200) {
      if (text && Object.keys(j).length === 0 && text.trim() !== '{}') throw new AdsError(spec.mutating ? 'unknown' : 'transient', 'google answered 200 with unreadable JSON', { platform: 'google_ads', httpStatus: 200 });
      return j;
    }
    if (res.status === 401 && !retried && ctx.credentials?.refresh_token) {
      // Expired access token: the request was rejected before it ran, so one retry is safe.
      this.forgetTokens();
      return this.call(ctx, spec, true);
    }
    throw mapGoogleError(res.status, j, res.headers.get('retry-after'), spec.mutating);
  }
}

// ---------------------------------------------------------------- errors

interface GoogleAdsErrorItem { errorCode?: Record<string, string>; message?: string; location?: { fieldPathElements?: Array<{ fieldName?: string; index?: number }> } }

/** The GoogleAdsFailure errors inside a REST error body (or a partialFailureError). */
export function failureErrors(body: Json | undefined): GoogleAdsErrorItem[] {
  const details: Json[] = body?.error?.details ?? body?.details ?? [];
  return details.flatMap((d) => (Array.isArray(d?.errors) ? (d.errors as GoogleAdsErrorItem[]) : []));
}
/** `CampaignError.NAME` style code of an error item. */
export function errorCodeOf(e: GoogleAdsErrorItem): string {
  const [family, value] = Object.entries(e.errorCode ?? {})[0] ?? ['unknown', 'UNKNOWN'];
  return `${family.replace(/^./, (c) => c.toUpperCase())}.${value}`;
}

function retryDelayS(body: Json): number | undefined {
  const details: Json[] = body?.error?.details ?? [];
  for (const d of details) {
    const m = /^(\d+(?:\.\d+)?)s$/.exec(String(d?.retryDelay ?? ''));
    if (m) return Math.ceil(Number(m[1]));
    for (const e of Array.isArray(d?.errors) ? d.errors : []) {
      const q = /^(\d+(?:\.\d+)?)s$/.exec(String(e?.details?.quotaErrorDetails?.retryDelay ?? ''));
      if (q) return Math.ceil(Number(q[1]));
    }
  }
  return undefined;
}

export function mapGoogleError(status: number, body: Json, retryAfterHeader: string | null, mutating: boolean): AdsError {
  const errs = failureErrors(body);
  const codes = errs.map(errorCodeOf);
  const first = codes[0];
  const msg = scrub(String(errs[0]?.message ?? body?.error?.message ?? `google ads ${status}`));
  const base = { platform: 'google_ads', httpStatus: status, ...(first ? { code: first } : {}) };
  if (status === 401) return new AdsError('auth', `google ads 401: ${msg}`, base);
  if (status === 403) return new AdsError('auth', `google ads 403: ${msg}`, base);
  if (status === 429 || codes.some((c) => c.startsWith('QuotaError.'))) {
    const h = Number(retryAfterHeader);
    const wait = retryDelayS(body) ?? (Number.isFinite(h) && h > 0 ? h : 60);
    return new AdsError('rate', `google ads quota: ${msg}`, { ...base, retryAfterS: wait });
  }
  if (status >= 500) return new AdsError(mutating ? 'unknown' : 'transient', `google ads ${status}: ${msg}`, base);
  return new AdsError('permanent', `google ads ${status}: ${msg}${codes.length ? ` [${codes.join(', ')}]` : ''}`, base);
}

// ---------------------------------------------------------------- GAQL helpers

/** Run a GAQL query and return every row. Follows nextPageToken (follow-up pages are free, per the quotas page). */
export async function gaql(client: GoogleClient, ctx: BaseContext & { account: { env: 'sandbox' | 'production' } }, customerId: string, query: string, kill = false): Promise<Json[]> {
  const rows: Json[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const j = await client.call(ctx, { path: `/customers/${customerId}/googleAds:search`, body: { query, ...(pageToken ? { pageToken } : {}) }, ops: page === 0 ? 1 : 0, mutating: false, kill });
    rows.push(...((j.results as Json[] | undefined) ?? []));
    pageToken = j.nextPageToken;
    if (!pageToken) return rows;
  }
  throw new AdsError('permanent', 'google ads query returned more than 20 pages', { platform: 'google_ads' });
}
