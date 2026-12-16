// Quiet token renewal rules. Pure (no MSAL import) so they can be tested without a browser.

/** ok = a token. interaction = Entra needs the person (refresh token ended, 24 h for SPAs). transient = network or timeout, worth retrying later. */
export type RenewResult = { ok: true; token: string } | { ok: false; reason: 'interaction' | 'transient' };

// MSAL error codes that mean "only a sign-in page can fix this". Anything else is treated as a glitch.
const INTERACTION_CODES = new Set([
  'interaction_required',
  'login_required',
  'consent_required',
  'no_tokens_found',
  'no_account_error',
  'invalid_grant',
  'bad_token',
  'token_refresh_required',
]);

export function isInteractionError(e: unknown): boolean {
  const err = e as { name?: string; errorCode?: string } | null;
  if (!err) return false;
  return err.name === 'InteractionRequiredAuthError' || (!!err.errorCode && INTERACTION_CODES.has(err.errorCode));
}

/**
 * Asks for a token. A glitch (offline after sleep, slow network) is retried after 1 s and 3 s before it is
 * reported as transient. A real "sign in again" answer is never retried.
 */
export async function renewToken(
  acquire: () => Promise<string>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  delays: number[] = [1000, 3000],
): Promise<RenewResult> {
  for (let i = 0; ; i++) {
    try {
      return { ok: true, token: await acquire() };
    } catch (e) {
      if (isInteractionError(e)) return { ok: false, reason: 'interaction' };
      if (i >= delays.length) return { ok: false, reason: 'transient' };
      await sleep(delays[i]);
    }
  }
}
