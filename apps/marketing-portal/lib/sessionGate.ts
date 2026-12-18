/** Rules for the sign-in gate at the portal root. Pure, so they can be tested. */
import type { RenewResult } from '@frys/web-auth';

export type GateView = 'pass' | 'wait' | 'redirect' | 'button';

/** The blank screen shows "Signing you in..." only after this long, so a fast check never flashes text. */
export const SPLASH_TEXT_MS = 1000;

/**
 * What the gate shows.
 * - enabled false: this build has no sign-in settings; Shell explains that.
 * - not ready: MSAL is still starting (or finishing a sign-in that just came back): blank.
 * - no account / "sign in again": one redirect, unless this tab already redirected recently (then the button, never a loop).
 * - checked = the quiet renewal result for the cached account (null while it runs).
 */
export function gateView(s: {
  enabled: boolean;
  ready: boolean;
  hasAccount: boolean;
  checked: RenewResult | null;
  redirectBlocked: boolean;
}): GateView {
  if (!s.enabled) return 'pass';
  if (!s.ready) return 'wait';
  const needsSignIn = !s.hasAccount || (s.checked !== null && !s.checked.ok && s.checked.reason === 'interaction');
  if (needsSignIn) return s.redirectBlocked ? 'button' : 'redirect';
  if (s.checked === null) return 'wait';
  if (s.checked.ok) return 'pass';
  return 'button'; // network trouble or kill switch: no automatic redirect
}
