/**
 * X Ads API transport: base URL by lane, OAuth 1.0a signing, local rate limits, error mapping.
 * Uses ONLY the fetch injected through the context. Never imports a global fetch.
 */
import { AdsError, scrub } from '@frys/ads-core';
import type { AdsErrorKind, BaseContext } from '@frys/ads-core';
import { authorizationHeader, newNonce, pctEncode } from './oauth1.js';
import type { OAuth1Credentials } from './oauth1.js';

export const PRODUCTION_BASE = 'https://ads-api.x.com/12';
export const SANDBOX_BASE = 'https://ads-api-sandbox.x.com/12';
const PRODUCTION_HOST = 'ads-api.x.com';

/**
 * Rate categories from docs.x.com Ads API rate limits (read 2026-12-24).
 * Published: writes 450 per 1 min; targeting criteria 400 per 15 min; core entity reads 10,000 per 15 min.
 * We stay at one third of the published value (design 8.12). The kill path is exempt.
 */
export type RateCategory = 'writes' | 'targeting' | 'reads';
export const RATE_WINDOWS: Record<RateCategory, { windowS: number; limit: number }> = {
  writes: { windowS: 60, limit: 150 },
  targeting: { windowS: 900, limit: 133 },
  reads: { windowS: 900, limit: 3333 },
};

export interface XRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Path after the version root, e.g. `accounts/abc/campaigns`. */
  path: string;
  /** Query parameters. For POST/PUT the API takes its parameters here too. */
  query?: Record<string, string | number | boolean | undefined>;
  /** JSON body (batch endpoints only). Not signed. */
  json?: unknown;
  /** Absolute origin instead of the Ads base (the media upload host). Needs a path like `2/media/upload/initialize`. */
  origin?: string;
  /** Which limit a GET counts against. A POST/PUT/DELETE always counts as 'writes', plus 'targeting' when given. */
  category: RateCategory;
}

export interface XClientOptions {
  /** Sandbox base URL. Default SANDBOX_BASE. Must be https and must not be the production host. */
  sandboxBaseUrl?: string;
  nonce?: () => string;
}

export function assertSandboxBase(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { throw new RangeError('sandbox base URL is not a URL'); }
  if (u.protocol !== 'https:') throw new RangeError('sandbox base URL must be https');
  if (u.hostname === PRODUCTION_HOST) throw new RangeError('sandbox base URL must not be the production host');
  return url.replace(/\/+$/, '');
}

export function credentialsOf(ctx: BaseContext): OAuth1Credentials {
  const c = ctx.credentials;
  const need = ['consumer_key', 'consumer_secret', 'access_token', 'access_secret'] as const;
  const missing = need.filter((k) => !c?.[k]);
  if (!c || missing.length) throw new AdsError('auth', `X credentials are missing: ${missing.join(', ')}`, { platform: 'x_ads', code: 'missing_credentials' });
  return { consumer_key: c.consumer_key, consumer_secret: c.consumer_secret, access_token: c.access_token, access_secret: c.access_secret };
}

export class XClient {
  private readonly sandboxBase: string;
  private readonly nonce: () => string;
  /** Request times per category (ms). Per process: the executor's rate policy is the shared one. */
  private readonly sent: Record<RateCategory, number[]> = { writes: [], targeting: [], reads: [] };
  /** Set from response headers when X says a window is used up. */
  private readonly blockedUntil: Partial<Record<RateCategory, number>> = {};

  constructor(opts: XClientOptions = {}) {
    this.sandboxBase = assertSandboxBase(opts.sandboxBaseUrl ?? SANDBOX_BASE);
    this.nonce = opts.nonce ?? newNonce;
  }

  baseFor(env: 'sandbox' | 'production'): string {
    return env === 'production' ? PRODUCTION_BASE : this.sandboxBase;
  }

  /** Throws AdsError('rate') when one of this call's windows is full. Records the call otherwise. */
  private throttle(cats: RateCategory[], nowMs: number): void {
    for (const c of cats) {
      const until = this.blockedUntil[c];
      if (until !== undefined && until > nowMs) throw new AdsError('rate', `X ${c} limit used up; wait`, { platform: 'x_ads', retryAfterS: Math.ceil((until - nowMs) / 1000), code: 'rate_blocked' });
      const { windowS, limit } = RATE_WINDOWS[c];
      const live = this.sent[c].filter((t) => t > nowMs - windowS * 1000);
      this.sent[c] = live;
      if (live.length >= limit) {
        throw new AdsError('rate', `local X ${c} limit reached (${limit} per ${windowS}s)`, { platform: 'x_ads', retryAfterS: Math.max(1, Math.ceil((live[0] + windowS * 1000 - nowMs) / 1000)), code: 'rate_local' });
      }
    }
    for (const c of cats) this.sent[c].push(nowMs);
  }

  /**
   * One signed call. `limited:false` is the kill path: no local throttle and no blocked-until check.
   * Returns parsed JSON (the `data` envelope is the caller's business).
   */
  async call(ctx: BaseContext & { account: { env: 'sandbox' | 'production' } }, req: XRequest, opts: { limited: boolean }): Promise<any> {
    const creds = credentialsOf(ctx);
    const now = ctx.now();
    const cats: RateCategory[] = req.method === 'GET' ? [req.category] : req.category === 'targeting' ? ['writes', 'targeting'] : ['writes'];
    if (opts.limited) this.throttle(cats, now.getTime());

    const base = `${req.origin ?? this.baseFor(ctx.account.env)}/${req.path}`;
    const params: Array<[string, string]> = Object.entries(req.query ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)]);
    const qs = params.map(([k, v]) => `${pctEncode(k)}=${pctEncode(v)}`).join('&');
    const headers: Record<string, string> = {
      Authorization: authorizationHeader({ method: req.method, baseUrl: base, params, creds, timestamp: Math.floor(now.getTime() / 1000), nonce: this.nonce() }),
      Accept: 'application/json',
    };
    let body: string | undefined;
    if (req.json !== undefined) { body = JSON.stringify(req.json); headers['Content-Type'] = 'application/json'; }

    let res;
    try {
      res = await ctx.fetch(qs ? `${base}?${qs}` : base, { method: req.method, headers, body, signal: ctx.signal });
    } catch (e) {
      // A write that may have been sent is 'unknown': never retried before findByName().
      const kind: AdsErrorKind = req.method === 'GET' ? 'transient' : 'unknown';
      throw new AdsError(kind, `X request failed before an answer: ${e instanceof Error ? e.message : String(e)}`, { platform: 'x_ads', code: 'network' });
    }
    const text = await res.text();
    this.learnFromHeaders(res.headers, cats, now.getTime());
    let json: any;
    try { json = text ? JSON.parse(text) : {}; } catch { json = undefined; }
    if (res.status >= 200 && res.status < 300) {
      if (json === undefined) throw new AdsError(req.method === 'GET' ? 'transient' : 'unknown', 'X answered 2xx with a body that is not JSON', { platform: 'x_ads', httpStatus: res.status, code: 'bad_body' });
      return json;
    }
    throw this.httpError(req, res.status, res.headers, json, text, now.getTime());
  }

  private learnFromHeaders(h: { get(n: string): string | null }, cats: RateCategory[], nowMs: number): void {
    // Ad-account headers win over user headers when both exist (docs: Rate limiting).
    const remaining = h.get('x-account-rate-limit-remaining') ?? h.get('x-rate-limit-remaining');
    const reset = h.get('x-account-rate-limit-reset') ?? h.get('x-rate-limit-reset');
    if (remaining !== null && Number(remaining) <= 0 && reset !== null && Number(reset) * 1000 > nowMs) {
      for (const c of cats) this.blockedUntil[c] = Number(reset) * 1000;
    }
  }

  private httpError(req: XRequest, status: number, h: { get(n: string): string | null }, json: any, text: string, nowMs: number): AdsError {
    const first = Array.isArray(json?.errors) ? json.errors[0] : undefined;
    const detail = scrub([first?.code, first?.message].filter(Boolean).join(': ') || text.slice(0, 200));
    const opts = { platform: 'x_ads', httpStatus: status, code: typeof first?.code === 'string' ? first.code : undefined };
    if (status === 401 || status === 403) return new AdsError('auth', `X refused the credentials (${status}): ${detail}`, opts);
    if (status === 429) {
      const reset = Number(h.get('x-account-rate-limit-reset') ?? h.get('x-rate-limit-reset'));
      const wait = Number.isFinite(reset) && reset * 1000 > nowMs ? Math.ceil((reset * 1000 - nowMs) / 1000) : 60;
      return new AdsError('rate', `X rate limit (429): ${detail}`, { ...opts, retryAfterS: wait });
    }
    // A 5xx on a write may have landed; on a read it is safe to retry.
    if (status >= 500) return new AdsError(req.method === 'GET' ? 'transient' : 'unknown', `X server error (${status}): ${detail}`, opts);
    return new AdsError('permanent', `X said no (${status}): ${detail}`, opts);
  }
}
