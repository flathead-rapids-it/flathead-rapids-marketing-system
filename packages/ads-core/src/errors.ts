/** Error kinds the executor acts on. Same four as analytics ErrorKind, plus three ads-only ones. */
export type AdsErrorKind =
  | 'auth' // credentials expired or refused: account goes needs_auth
  | 'rate' // wait retryAfterS, then retry
  | 'transient' // 5xx or network error before the platform answered: safe to retry
  | 'permanent' // platform said no: do not retry
  | 'unknown' // request may or may not have landed (timeout after send). NEVER retry; call findByName first
  | 'disabled' // guard refused the call (ads_enabled false, wrong lane). Not a platform error
  | 'refused'; // adapter refused locally (unsafe plan, missing special_ad_categories, ...)

const PATTERNS: Array<[RegExp, string]> = [
  [/(Bearer|Basic|OAuth)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/((?:access_token|refresh_token|client_secret|app_secret|secret|token|api_key|oauth_signature|oauth_token|authorization|password)["']?\s*[:=]\s*["']?)[^"'&\s,}]{4,}/gi, '$1[redacted]'],
  [/\b(?:EAA[A-Za-z0-9]{20,}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/[A-Za-z0-9._-]{20,})\b/g, '[redacted]'],
];

/** Remove credentials from any text before it reaches a log, an error or a response. */
export function scrub(text: string): string {
  let s = String(text);
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
  return s;
}

export class AdsError extends Error {
  readonly kind: AdsErrorKind;
  readonly platform?: string;
  readonly retryAfterS?: number;
  readonly httpStatus?: number;
  readonly code?: string;
  constructor(kind: AdsErrorKind, message: string, opts: { platform?: string; retryAfterS?: number; httpStatus?: number; code?: string } = {}) {
    super(scrub(message));
    this.name = 'AdsError';
    this.kind = kind;
    this.platform = opts.platform;
    this.retryAfterS = opts.retryAfterS;
    this.httpStatus = opts.httpStatus;
    this.code = opts.code;
  }
}

/**
 * create() failed after making some objects. `created` holds every unit that is
 * complete; `refs` every platform object made so far (including half-built units),
 * so the executor can pause them. Objects are PAUSED, so a partial create costs nothing.
 */
export class AdsPartialCreateError extends AdsError {
  readonly created: import('./adapter.js').CreatedAd[];
  readonly refs: import('./adapter.js').PlatformRef[];
  readonly cause_kind: AdsErrorKind;
  constructor(cause: AdsError, created: import('./adapter.js').CreatedAd[], refs: import('./adapter.js').PlatformRef[]) {
    super(cause.kind, `partial create: ${cause.message}`, { platform: cause.platform, retryAfterS: cause.retryAfterS, httpStatus: cause.httpStatus, code: cause.code });
    this.name = 'AdsPartialCreateError';
    this.created = created;
    this.refs = refs;
    this.cause_kind = cause.kind;
  }
}

export interface ClassifiedError { kind: AdsErrorKind; retryAfterS?: number; message: string }

/** Generic HTTP status mapping adapters can reuse inside classify(). */
export function classifyHttp(status: number, retryAfterHeader?: string | null): { kind: AdsErrorKind; retryAfterS?: number } {
  if (status === 401 || status === 403) return { kind: 'auth' };
  if (status === 429) {
    const n = Number(retryAfterHeader);
    return { kind: 'rate', retryAfterS: Number.isFinite(n) && n > 0 ? n : 60 };
  }
  if (status >= 500) return { kind: 'transient' };
  return { kind: 'permanent' };
}

export function classifyUnknown(err: unknown): ClassifiedError {
  if (err instanceof AdsError) return { kind: err.kind, retryAfterS: err.retryAfterS, message: err.message };
  const message = scrub(err instanceof Error ? err.message : String(err));
  return { kind: 'unknown', message };
}
