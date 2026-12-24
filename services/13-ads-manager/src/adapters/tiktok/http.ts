/**
 * TikTok Business API (Marketing API v1.3) transport: base URL, Access-Token header, envelope check, local rate limits,
 * error mapping. Uses ONLY the fetch injected through the context. Never imports a global fetch.
 *
 * Everything about the wire format here comes from memory of the public docs plus the research notes: the TikTok doc
 * pages could not be read by the fetch tool (they render in a browser only). Each such rule is listed as UNVERIFIED in
 * ads-tiktok-handover.md. Envelope assumed: HTTP 200 with { code, message, request_id, data }, code 0 = ok.
 */
import { AdsError, scrub } from '@frys/ads-core';
import type { AdsErrorKind, BaseContext, BytesFetchFn } from '@frys/ads-core';

export const TIKTOK_BASE = 'https://business-api.tiktok.com/open_api/v1.3';

/**
 * TikTok's published limits were NOT read. These are our own conservative local ceilings (UNVERIFIED guesses, not a
 * fraction of a published number). The platform's own 429 / code 40100 answer still blocks us for 60 s. Kill path is exempt.
 */
export type RateCategory = 'writes' | 'reads';
export const RATE_WINDOWS: Record<RateCategory, { windowS: number; limit: number }> = {
  writes: { windowS: 60, limit: 60 },
  reads: { windowS: 60, limit: 300 },
};

/** UNVERIFIED code tables (the portal's error-code page was not readable). Unknown codes are 'permanent', never retried. */
const RATE_CODES = new Set([40100]);
const AUTH_CODES = new Set([40101, 40102, 40104, 40105]);
const AUTH_TEXT = /access[ _-]?token|unauthori[sz]ed|permission|authori[sz]ation/i;

export interface TikTokRequest {
  method: 'GET' | 'POST';
  /** Path after the version root, e.g. `smart_plus/adgroup/create/`. */
  path: string;
  /** GET parameters. Objects and arrays are sent as JSON text (the way TikTok's `filtering` and list parameters work). */
  query?: Record<string, unknown>;
  /** POST JSON body. */
  json?: Record<string, unknown>;
  /** Binary upload (multipart). Goes through ctx.fetchBytes. */
  bytes?: { fetch: BytesFetchFn; body: Uint8Array; contentType: string };
}

export interface TikTokClientOptions {
  /** Override the API root (https only). Default TIKTOK_BASE. The sandbox was retired 2026-12-01 (SECONDARY), so both lanes use the same host. */
  baseUrl?: string;
}

export function credentialsOf(ctx: BaseContext): { accessToken: string } {
  const t = ctx.credentials?.access_token;
  if (!t) throw new AdsError('auth', 'TikTok credentials are missing: access_token', { platform: 'tiktok_ads', code: 'missing_credentials' });
  return { accessToken: t };
}

export class TikTokClient {
  private readonly base: string;
  private readonly sent: Record<RateCategory, number[]> = { writes: [], reads: [] };
  private blockedUntil = 0;

  constructor(opts: TikTokClientOptions = {}) {
    const b = opts.baseUrl ?? TIKTOK_BASE;
    if (!/^https:\/\//.test(b)) throw new RangeError('TikTok base URL must be https');
    this.base = b.replace(/\/+$/, '');
  }

  private throttle(cat: RateCategory, nowMs: number): void {
    if (this.blockedUntil > nowMs) throw new AdsError('rate', 'TikTok said slow down; wait', { platform: 'tiktok_ads', retryAfterS: Math.ceil((this.blockedUntil - nowMs) / 1000), code: 'rate_blocked' });
    const { windowS, limit } = RATE_WINDOWS[cat];
    const live = this.sent[cat].filter((t) => t > nowMs - windowS * 1000);
    this.sent[cat] = live;
    if (live.length >= limit) throw new AdsError('rate', `local TikTok ${cat} limit reached (${limit} per ${windowS}s)`, { platform: 'tiktok_ads', retryAfterS: Math.max(1, Math.ceil((live[0] + windowS * 1000 - nowMs) / 1000)), code: 'rate_local' });
    live.push(nowMs);
  }

  /** One call. `limited:false` is the kill path: no local throttle and no blocked-until check. Returns the parsed envelope (code 0). */
  async call(ctx: BaseContext, req: TikTokRequest, opts: { limited: boolean }): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const { accessToken } = credentialsOf(ctx);
    const nowMs = ctx.now().getTime();
    const isWrite = req.method === 'POST';
    if (opts.limited) this.throttle(isWrite ? 'writes' : 'reads', nowMs);

    const qs = Object.entries(req.query ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v))}`)
      .join('&');
    const url = `${this.base}/${req.path}${qs ? `?${qs}` : ''}`;
    const headers: Record<string, string> = { 'Access-Token': accessToken, Accept: 'application/json' };
    let body: string | undefined;
    if (req.json !== undefined) { body = JSON.stringify(req.json); headers['Content-Type'] = 'application/json'; }

    let res;
    try {
      if (req.bytes) {
        headers['Content-Type'] = req.bytes.contentType;
        res = await req.bytes.fetch(url, { method: req.method, headers, body: req.bytes.body, signal: ctx.signal });
      } else {
        res = await ctx.fetch(url, { method: req.method, headers, body, signal: ctx.signal });
      }
    } catch (e) {
      // A write that may have been sent is 'unknown': never retried before findByName() (or the same request_id).
      throw new AdsError(isWrite ? 'unknown' : 'transient', `TikTok request failed before an answer: ${e instanceof Error ? e.message : String(e)}`, { platform: 'tiktok_ads', code: 'network' });
    }
    const text = await res.text();
    let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }

    if (res.status >= 200 && res.status < 300) {
      if (json === undefined || typeof json !== 'object') throw new AdsError(isWrite ? 'unknown' : 'transient', 'TikTok answered 2xx with a body that is not JSON', { platform: 'tiktok_ads', httpStatus: res.status, code: 'bad_body' });
      if (json.code === 0) return json;
      throw this.noteRate(this.codeError(isWrite, res.status, json), nowMs);
    }
    throw this.noteRate(this.httpError(isWrite, res.status, res.headers, json, text), nowMs);
  }

  /** When the platform itself says slow down, later limited calls wait that long. */
  private noteRate(e: AdsError, nowMs: number): AdsError {
    if (e.kind === 'rate' && e.retryAfterS) this.blockedUntil = Math.max(this.blockedUntil, nowMs + e.retryAfterS * 1000);
    return e;
  }

  private codeError(isWrite: boolean, status: number, json: any): AdsError { // eslint-disable-line @typescript-eslint/no-explicit-any
    const code = Number(json.code);
    const detail = scrub(`${json.code}: ${String(json.message ?? '')}`.slice(0, 300));
    const o = { platform: 'tiktok_ads', httpStatus: status, code: String(json.code) };
    if (RATE_CODES.has(code)) return new AdsError('rate', `TikTok rate limit (${detail})`, { ...o, retryAfterS: 60 });
    if (AUTH_CODES.has(code) || (code >= 40100 && code < 40200 && AUTH_TEXT.test(String(json.message ?? '')))) return new AdsError('auth', `TikTok refused the access token (${detail})`, o);
    // 5xxxx is a platform fault: a write may have landed, a read can be retried.
    if (code >= 50000) return new AdsError(isWrite ? 'unknown' : 'transient', `TikTok server error (${detail})`, o);
    return new AdsError('permanent', `TikTok said no (${detail})`, o);
  }

  private httpError(isWrite: boolean, status: number, h: { get(n: string): string | null }, json: any, text: string): AdsError { // eslint-disable-line @typescript-eslint/no-explicit-any
    const detail = scrub(String(json?.message ?? text).slice(0, 200));
    const o = { platform: 'tiktok_ads', httpStatus: status, ...(json?.code !== undefined ? { code: String(json.code) } : {}) };
    if (status === 401 || status === 403) return new AdsError('auth', `TikTok refused the access token (${status}): ${detail}`, o);
    if (status === 429) {
      const n = Number(h.get('retry-after'));
      return new AdsError('rate', `TikTok rate limit (429): ${detail}`, { ...o, retryAfterS: Number.isFinite(n) && n > 0 ? n : 60 });
    }
    const kind: AdsErrorKind = status >= 500 ? (isWrite ? 'unknown' : 'transient') : 'permanent';
    return new AdsError(kind, `TikTok ${kind === 'permanent' ? 'said no' : 'server error'} (${status}): ${detail}`, o);
  }
}
