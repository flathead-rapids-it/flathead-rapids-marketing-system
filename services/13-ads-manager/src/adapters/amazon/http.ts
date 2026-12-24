/**
 * Amazon Ads API transport: headers, LwA bearer token, a small local throttle, error mapping.
 * Uses ONLY the fetch injected through the context. Never imports a global fetch.
 *
 * Verified (Ads API docs and OpenAPI specs, read 2026-12-24):
 *  - NA host https://advertising-api.amazon.com (EU -eu, FE -fe). Test accounts use the same host; the ACCOUNT separates them.
 *  - /dsp/v1/* calls need Authorization: Bearer, Amazon-Advertising-API-ClientId, Amazon-Ads-AccountId (required),
 *    Amazon-Advertising-API-Scope (the profile id; required on /dsp/v1/targets, optional on campaigns and ad groups).
 *  - /adsApi/v1/* calls name the client header Amazon-Ads-ClientId; Amazon-Ads-AccountId is optional.
 *  - 429 carries Retry-After (seconds). Limits are dynamic and not published: there is NO number to take a third of.
 *  - Batch writes answer 207 with success[] and error[] items (index, statusCode, subErrors[{errorCode, errorMessage}]).
 */
import { AdsError } from '@frys/ads-core';
import type { AdsErrorKind, BaseContext } from '@frys/ads-core';
import { API_HOST, LwaTokens, credsOf, scrubAmazon } from './auth.js';
import type { AmazonCreds } from './auth.js';

const PLATFORM = 'amazon_ads';

/**
 * shortcut: our own conservative pace (60 calls per minute per Lambda instance). Amazon publishes no fixed limit, so this
 * is a guess, not a fraction of a published value. The executor's rate policy and Amazon's 429 are the real limits.
 */
export const LOCAL_LIMIT = { windowS: 60, limit: 60 };

export interface AmazonRequest {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  /** '/adsApi/v1' paths use a different client id header and take no scope header. */
  api?: 'dsp' | 'ads_v1';
}

export interface AmazonAccountCtx { account: { platform_account_id: string; env: 'sandbox' | 'production' } }

export class AmazonClient {
  private readonly tokens = new LwaTokens();
  private sent: number[] = [];
  private blockedUntilMs = 0;

  /** Throws AdsError('rate') when the local window is full or Amazon said wait. */
  private throttle(nowMs: number): void {
    if (this.blockedUntilMs > nowMs) {
      throw new AdsError('rate', 'Amazon asked us to wait (429)', { platform: PLATFORM, retryAfterS: Math.ceil((this.blockedUntilMs - nowMs) / 1000), code: 'rate_blocked' });
    }
    const { windowS, limit } = LOCAL_LIMIT;
    this.sent = this.sent.filter((t) => t > nowMs - windowS * 1000);
    if (this.sent.length >= limit) {
      throw new AdsError('rate', `local Amazon pace reached (${limit} per ${windowS}s)`, { platform: PLATFORM, retryAfterS: Math.max(1, Math.ceil((this.sent[0] + windowS * 1000 - nowMs) / 1000)), code: 'rate_local' });
    }
    this.sent.push(nowMs);
  }

  /** One call. `limited:false` is the kill path: no local throttle and no blocked-until check. Returns parsed JSON. */
  async call(ctx: BaseContext & AmazonAccountCtx, req: AmazonRequest, opts: { limited: boolean }): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const creds = credsOf(ctx);
    if (opts.limited) this.throttle(ctx.now().getTime());
    const token = await this.tokens.get(ctx, creds);
    try {
      return await this.once(ctx, creds, token, req, false);
    } catch (e) {
      // 401 from the API: the token may have been revoked early. The call was not run, so one retry with a new token is safe.
      if (e instanceof AdsError && e.httpStatus === 401) {
        this.tokens.forget(creds);
        return this.once(ctx, creds, await this.tokens.get(ctx, creds), req, true);
      }
      throw e;
    }
  }

  private async once(ctx: BaseContext & AmazonAccountCtx, creds: AmazonCreds, token: string, req: AmazonRequest, fresh: boolean): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const api = req.api ?? 'dsp';
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      [api === 'dsp' ? 'Amazon-Advertising-API-ClientId' : 'Amazon-Ads-ClientId']: creds.client_id,
      'Amazon-Ads-AccountId': ctx.account.platform_account_id,
      Accept: 'application/json',
    };
    const scope = ctx.credentials?.profile_id;
    if (api === 'dsp' && scope) headers['Amazon-Advertising-API-Scope'] = scope;
    let body: string | undefined;
    if (req.json !== undefined) { body = JSON.stringify(req.json); headers['Content-Type'] = 'application/json'; }
    const qs = Object.entries(req.query ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    const url = `${API_HOST[creds.region]}${req.path}${qs ? `?${qs}` : ''}`;

    let res;
    try {
      res = await ctx.fetch(url, { method: req.method, headers, body, signal: ctx.signal });
    } catch (e) {
      // A write that may have been sent is 'unknown': never retried before findByName(). The list calls (POST .../list) are reads.
      const kind: AdsErrorKind = this.isRead(req) ? 'transient' : 'unknown';
      throw new AdsError(kind, scrubAmazon(`Amazon request failed before an answer: ${e instanceof Error ? e.message : String(e)}`), { platform: PLATFORM, code: 'network' });
    }
    const text = await res.text();
    let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = text ? JSON.parse(text) : {}; } catch { json = undefined; }
    if (res.status >= 200 && res.status < 300) {
      if (json === undefined) throw new AdsError(this.isRead(req) ? 'transient' : 'unknown', 'Amazon answered 2xx with a body that is not JSON', { platform: PLATFORM, httpStatus: res.status, code: 'bad_body' });
      return json;
    }
    throw this.httpError(req, res.status, res.headers, json, text, ctx.now().getTime(), fresh);
  }

  /** GET, and the POST .../list and discovery calls: nothing changes on Amazon's side. */
  isRead(req: AmazonRequest): boolean { return req.method === 'GET' || /\/list$/.test(req.path); }

  private httpError(req: AmazonRequest, status: number, h: { get(n: string): string | null }, json: any, text: string, nowMs: number, fresh: boolean): AdsError { // eslint-disable-line @typescript-eslint/no-explicit-any
    const first = Array.isArray(json?.errors) ? json.errors[0] : undefined;
    const sub = Array.isArray(first?.errors) ? first.errors[0] : undefined;
    const detail = scrubAmazon([first?.errorType ?? first?.code ?? sub?.errorCode, first?.message ?? sub?.errorMessage ?? json?.message].filter(Boolean).join(': ') || text.slice(0, 200));
    const opts = { platform: PLATFORM, httpStatus: status, code: status === 401 && fresh ? 'fresh_token_refused' : undefined };
    if (status === 401 || status === 403) return new AdsError('auth', `Amazon refused the credentials (${status}): ${detail}`, opts);
    if (status === 429) {
      const n = Number(h.get('retry-after'));
      const wait = Number.isFinite(n) && n > 0 ? Math.ceil(n) : 60;
      this.blockedUntilMs = nowMs + wait * 1000;
      return new AdsError('rate', `Amazon rate limit (429): ${detail}`, { ...opts, retryAfterS: wait });
    }
    if (status >= 500) return new AdsError(this.isRead(req) ? 'transient' : 'unknown', `Amazon server error (${status}): ${detail}`, opts);
    return new AdsError('permanent', `Amazon said no (${status}): ${detail}`, opts);
  }
}
