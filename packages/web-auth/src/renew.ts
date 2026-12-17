// Quiet token renewal rules. Pure (no MSAL import) so they can be tested without a browser.

/**
 * ok = a token.
 * interaction = only a sign-in page can fix it (refresh token ended, 24 h for SPAs, or the hidden-iframe renew could not run).
 * network = Microsoft could not be reached (offline or a real network error). Worth a "Try again", never a sign-in redirect.
 */
export type RenewResult = { ok: true; token: string } | { ok: false; reason: 'interaction' | 'network' };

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
  acquire: () => Promise<string>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  delays: number[] = [1000, 3000],
  offline: () => boolean = isOffline,
): Promise<RenewResult> {
  for (let i = 0; ; i++) {
    try {
      return { ok: true, token: await acquire() };
    } catch (e) {
      // A timeout while the browser is offline is a network problem; online, it is the blocked-iframe case.
      const off = offline();
      if (!off && isInteractionError(e)) return { ok: false, reason: 'interaction' };
      if (!isNetworkError(e, off)) return { ok: false, reason: 'interaction' };
      if (i >= delays.length) return { ok: false, reason: 'network' };
      await sleep(delays[i]);
    }
  }
}
