/**
 * Minimal Graph API client over the INJECTED fetch. It never imports a global fetch, never logs, and never
 * puts a token in a URL: the token goes in the Authorization header, and appsecret_proof (when an app secret
 * is configured) is computed here.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { AdsError, scrub } from '@frys/ads-core';
import type { BaseContext, BytesFetchFn, CallOp, FetchResponse, GuardedContext } from '@frys/ads-core';
import { GRAPH_ORIGIN, META_API_VERSION } from './constants.js';
import type { UsageGate } from './rate.js';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Call {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string>;
  /** POST body fields, sent form-encoded as in Meta's examples. Values that are objects are JSON-encoded by the caller. */
  form?: Record<string, string>;
}
export interface Guarded { ctx: GuardedContext; op: CallOp; plan_id?: string }

const ACCOUNT_RE = /^act_\d{1,20}$/;
const OBJECT_RE = /^\d{1,25}$/;
/** Ids go into URL paths, so they are checked, not trusted. */
export function accountPath(id: string): string {
  if (!ACCOUNT_RE.test(id)) throw new AdsError('refused', 'ad account id must look like act_123', { platform: 'meta_ads', code: 'bad_account_id' });
  return id;
}
export function objectPath(id: string): string {
  if (!OBJECT_RE.test(id)) throw new AdsError('refused', 'platform object id must be numeric', { platform: 'meta_ads', code: 'bad_object_id' });
  return id;
}

export class MetaGraph {
  constructor(
    private readonly ctx: BaseContext,
    private readonly gate: UsageGate,
    private readonly accountId: string,
    private readonly version: string = META_API_VERSION,
  ) {}

  /**
   * One Graph call. With `guarded`, the executor's guard runs first (flags, lane, audit, throttle) and the usage
   * gate may refuse. Without it (kill path) nothing stands in the way.
   */
  async send<T = Json>(call: Call, guarded?: Guarded): Promise<T> {
    return this.exec<T>(call.method, call.path, call.query, guarded, (headers, proof) => {
      let body: string | undefined;
      if (call.method === 'POST') {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams({ ...(call.form ?? {}), ...(proof ? { appsecret_proof: proof } : {}) }).toString();
      }
      return (url) => this.ctx.fetch(url, { method: call.method, headers, body, signal: this.ctx.signal });
    });
  }

  /** POST multipart/form-data with one binary part (video chunk). Same guard, gate, error mapping as send(). */
  async sendMultipart<T = Json>(path: string, fields: Record<string, string>, file: { field: string; filename: string; bytes: Uint8Array }, fetchBytes: BytesFetchFn, guarded?: Guarded): Promise<T> {
    return this.exec<T>('POST', path, undefined, guarded, (headers, proof) => {
      const boundary = `----fr${randomBytes(12).toString('hex')}`;
      headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
      const body = multipartBody(boundary, { ...fields, ...(proof ? { appsecret_proof: proof } : {}) }, file);
      return (url) => fetchBytes(url, { method: 'POST', headers, body, signal: this.ctx.signal });
    });
  }

  private async exec<T>(
    method: 'GET' | 'POST', path: string, queryIn: Record<string, string> | undefined, guarded: Guarded | undefined,
    prepare: (headers: Record<string, string>, proof: string | undefined) => (url: string) => Promise<FetchResponse>,
  ): Promise<T> {
    if (guarded) {
      await guarded.ctx.guard({ op: guarded.op, platform: 'meta_ads', plan_id: guarded.plan_id });
      const wait = this.gate.waitS(this.accountId, this.ctx.now().getTime());
      if (wait > 0) throw new AdsError('rate', `Meta usage is above one third of the limit; wait ${wait}s`, { platform: 'meta_ads', retryAfterS: wait, code: 'self_throttle' });
    }
    const creds = this.ctx.credentials;
    const token = creds?.system_user_token;
    const proof = token && creds?.app_secret ? createHmac('sha256', creds.app_secret).update(token).digest('hex') : undefined;
    const query = { ...(queryIn ?? {}), ...(proof && method === 'GET' ? { appsecret_proof: proof } : {}) };
    const qs = new URLSearchParams(query).toString();
    const url = `${GRAPH_ORIGIN}/${this.version}/${path}${qs ? `?${qs}` : ''}`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const run = prepare(headers, proof);
    // A POST that fails after it was sent may have landed: 'unknown', never retried before findByName().
    const lost = (why: string) => new AdsError(method === 'POST' ? 'unknown' : 'transient', why, { platform: 'meta_ads' });
    let res: FetchResponse;
    let text: string;
    try {
      res = await run(url);
      text = await res.text();
    } catch (e) {
      throw lost(`Meta request failed before an answer: ${scrub(e instanceof Error ? e.message : String(e))}`);
    }
    this.gate.note(this.accountId, res.headers, this.ctx.now().getTime());
    let json: Json;
    try { json = text ? (JSON.parse(text) as Json) : {}; } catch { json = {}; if (res.status < 400) throw lost('Meta answered with text that is not JSON'); }
    if (res.status >= 400 || json.error) throw mapMetaError(method, res.status, json, res.headers);
    return json as T;
  }
}

/** multipart/form-data body: text fields then one file part. Values are not escaped beyond quotes: names are ours. */
export function multipartBody(boundary: string, fields: Record<string, string>, file: { field: string; filename: string; bytes: Uint8Array }): Uint8Array {
  const enc = new TextEncoder();
  const q = (s: string) => s.replace(/["\r\n]/g, '_');
  const parts: Uint8Array[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${q(k)}"\r\n\r\n${v}\r\n`));
  parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${q(file.field)}"; filename="${q(file.filename)}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
  parts.push(file.bytes, enc.encode(`\r\n--${boundary}--\r\n`));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

// ---------------------------------------------------------------- errors

/** Rate-limit codes (Marketing API rate limiting doc): 4, 17, 32, 613 and 80000-80014. */
const RATE_CODES = new Set([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);
/** Seconds to wait per documented subcode. Default 300 (the development tier's block time). */
const SUBCODE_WAIT_S: Record<number, number> = {
  5044001: 60, // 613: mutation QPS above 100 per second
  4841018: 35, // 613: same object edited within 30 seconds
  1487632: 3600, // 613: ad set budget changed more than 4 times an hour
  1885172: 86_400, // 17: account spend limit changed more than 10 times a day
  1487225: 3600, // 613: ad creation limit tied to the daily spend limit
};

export function mapMetaError(method: 'GET' | 'POST', status: number, body: Json, headers: FetchResponse['headers']): AdsError {
  const e: Json = body?.error ?? {};
  const code = Number(e.code);
  const sub = Number(e.error_subcode);
  const text = `Meta error ${Number.isFinite(code) ? code : '?'}${Number.isFinite(sub) ? `/${sub}` : ''} (HTTP ${status}): ${String(e.message ?? 'no message').slice(0, 300)}`;
  const opts = { platform: 'meta_ads', httpStatus: status, code: `${Number.isFinite(code) ? code : status}${Number.isFinite(sub) ? `/${sub}` : ''}` };
  if (code === 100 && sub === 1815946) {
    return new AdsError('permanent', `${text}. Radius with several locations in one ad set: use one ad set per location.`, { ...opts, code: 'radius_multiple_locations' });
  }
  if (code === 190 || code === 102 || code === 463 || code === 467 || status === 401) return new AdsError('auth', text, opts);
  if (code === 10 || (code >= 200 && code <= 299)) return new AdsError('auth', text, opts); // permission missing: account needs attention
  if (RATE_CODES.has(code) || status === 429) {
    const ra = Number(headers.get('retry-after'));
    const regain = readRegainS(headers);
    const wait = Number.isFinite(ra) && ra > 0 ? ra : regain ?? SUBCODE_WAIT_S[sub] ?? 300;
    return new AdsError('rate', text, { ...opts, retryAfterS: wait });
  }
  if (status >= 500 || code === 1 || code === 2 || e.is_transient === true) return new AdsError(method === 'POST' ? 'unknown' : 'transient', text, opts);
  if (status === 403) return new AdsError('auth', text, opts);
  return new AdsError('permanent', text, opts);
}

function readRegainS(headers: FetchResponse['headers']): number | undefined {
  const raw = headers.get('x-business-use-case-usage');
  if (!raw) return undefined;
  try {
    const all = Object.values(JSON.parse(raw) as Record<string, Array<{ estimated_time_to_regain_access?: number }>>).flat();
    const m = Math.max(0, ...all.map((u) => Number(u?.estimated_time_to_regain_access) || 0));
    return m > 0 ? m * 60 : undefined;
  } catch { return undefined; }
}
