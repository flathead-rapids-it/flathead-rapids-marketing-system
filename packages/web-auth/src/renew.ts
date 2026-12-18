// Quiet token renewal rules. Pure (no MSAL import) so they can be tested without a browser.

/**
 * ok = a token.
 * interaction = only a sign-in page can fix it (refresh token ended, 24 h for SPAs, or the hidden-iframe renew could not run).
 * network = Microsoft could not be reached (offline or a real network error). Worth a "Try again", never a sign-in redirect.
 */
export type RenewResult = { ok: true; token: string } | { ok: false; reason: 'interaction' | 'network' | 'halted' };
// halted = the kill switch tripped: renewal failed too many times in a row, so nothing more is tried until the person
// presses Sign in or Try again.

// MSAL error codes that mean "only a sign-in page can fix this".
const INTERACTION_CODES = new Set([
  'interaction_required',
  'login_required',
  'consent_required',
  'no_tokens_found',
  'no_account_error',
  'invalid_grant',
  'bad_token',
  'token_refresh_required',
  'refresh_token_expired',
  'ui_not_allowed',
  'interrupted_user',
  // After the refresh token ends, MSAL tries a hidden iframe. Where that is blocked or cannot finish, it fails with
  // these codes (msal-browser 5: AuthError code "timed_out", sub-error "monitor_window_timeout"). They are NOT network errors.
  'timed_out',
  'monitor_window_timeout',
  'block_iframe_reload',
  'iframe_closed_prematurely',
  'empty_window_error',
  'hash_empty_error',
  'no_state_in_hash',
  'silent_sso_error',
]);

// MSAL codes that really are about reaching the network.
const NETWORK_CODES = new Set(['network_error', 'no_network_connectivity', 'post_request_failed', 'get_request_failed', 'endpoints_resolution_error']);

type ErrLike = { name?: string; errorCode?: string; subError?: string; message?: string };

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** A browser fetch that never got an answer fails with a TypeError ("Failed to fetch", "Load failed", "NetworkError..."). */
function isFetchFailure(e: ErrLike): boolean {
  return e.name === 'TypeError' && /fetch|network|load failed/i.test(e.message ?? '');
}

export function isNetworkError(e: unknown, offline: boolean = isOffline()): boolean {
  const err = e as ErrLike | null;
  if (offline) return true;
  if (!err) return false;
  if (err.name === 'RenewTimeout') return true; // Microsoft did not answer in time
  return (!!err.errorCode && NETWORK_CODES.has(err.errorCode)) || isFetchFailure(err);
}

export function isInteractionError(e: unknown): boolean {
  const err = e as ErrLike | null;
  if (!err) return false;
  if (err.name === 'InteractionRequiredAuthError') return true;
  return (!!err.errorCode && INTERACTION_CODES.has(err.errorCode)) || (!!err.subError && INTERACTION_CODES.has(err.subError));
}

/**
 * Asks for a token. Order of the checks matters:
 * 1. A real "sign in again" answer returns at once and is never retried (this also covers the blocked-iframe timeout).
 * 2. A network error (or being offline) is retried after 1 s and 3 s, then reported as 'network'.
 * 3. Anything else is not known to be a network problem, so it is reported as 'interaction' (one sign-in fixes it;
 *    the caller redirects at most once per tab, so this cannot loop).
 * Error objects are only classified, never logged: they can carry token text.
 */
export async function renewToken(
  acquireOnce: () => Promise<string>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  delays: number[] = [1000, 3000],
  offline: () => boolean = isOffline,
  timeoutMs: number = RENEW_TIMEOUT_MS,
): Promise<RenewResult> {
  const acquire = () => withTimeout(acquireOnce(), timeoutMs);
  for (let i = 0; ; i++) {
    try {
      return { ok: true, token: await acquire() };
    } catch (e) {
      // A timeout while the browser is offline is a network problem; online, it is the blocked-iframe case.
      const off = offline();
      if (!off && isInteractionError(e)) return { ok: false, reason: 'interaction' };
      if (!isNetworkError(e, off)) return { ok: false, reason: 'interaction' };
      if (i >= delays.length) return { ok: false, reason: 'network' };
      await sleep(clampDelay(delays[i]));
    }
  }
}

/** One request to Microsoft may not hang forever: a stuck call would hold every page call behind it. */
export const RENEW_TIMEOUT_MS = 15_000;

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('renew timed out'), { name: 'RenewTimeout' })), clampDelay(ms));
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

/** Keeps a timer delay sane: never 0 or negative (fires at once), NaN, or more than 10 minutes. */
export function clampDelay(ms: number, min = 250, max = 10 * 60 * 1000): number {
  return Number.isFinite(ms) ? Math.min(Math.max(ms, min), max) : min;
}

/** After "sign in again", do not ask Microsoft again for this long (page calls would each start a new request). */
export const INTERACTION_COOLDOWN_MS = 60_000;
/** Kill switch: this many failures in a row (no success between) and renewal stops until the person acts. */
export const MAX_FAILS = 5;

/**
 * The rules around one renewal. Pure (injected clock), so it is tested without a browser.
 * - one request at a time per kind; a forced renewal waits for a normal one, so there are never more than two
 * - after "sign in again" no new request for a minute; after MAX_FAILS failures none until reset (the kill switch)
 */
export function createRenewer(run: (force: boolean) => Promise<RenewResult>, now: () => number = Date.now) {
  let fails = 0;
  let quietUntil = 0;
  let halted = false;
  const flight: { normal?: Promise<RenewResult>; force?: Promise<RenewResult> } = {};

  const once = async (force: boolean): Promise<RenewResult> => {
    if (halted) return { ok: false, reason: 'halted' };
    if (now() < quietUntil) return { ok: false, reason: 'interaction' };
    const r = await run(force);
    if (r.ok) {
      fails = 0;
      quietUntil = 0;
    } else {
      fails++;
      if (r.reason === 'interaction') quietUntil = now() + INTERACTION_COOLDOWN_MS;
      if (fails >= MAX_FAILS) halted = true;
    }
    return r;
  };

  return {
    /** manual = the person pressed Sign in / Try again: clears the kill switch and the quiet minute. */
    renew(force = false, manual = false): Promise<RenewResult> {
      if (manual) {
        fails = 0;
        halted = false;
        quietUntil = 0;
      }
      if (force) {
        return (flight.force ??= (flight.normal ? flight.normal.catch(() => {}).then(() => once(true)) : once(true)).finally(() => {
          delete flight.force;
        }));
      }
      if (flight.normal) return flight.normal;
      if (flight.force) return flight.force;
      return (flight.normal = once(false).finally(() => {
        delete flight.normal;
      }));
    },
    state: () => ({ fails, halted, quietUntil }),
  };
}
