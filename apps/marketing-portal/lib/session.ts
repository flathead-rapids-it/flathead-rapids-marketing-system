/** Rules for an expired Microsoft sign-in. Pure, so they can be tested. */

export const REDIRECT_FLAG = 'frys.signin.redirected';

/** True when a page has typed-in text that a redirect would throw away. */
export function hasUnsavedInput(fields: Iterable<{ value: string; type?: string; defaultValue?: string }>): boolean {
  for (const f of fields) {
    if (f.type === 'hidden' || f.type === 'checkbox' || f.type === 'radio' || f.type === 'file') continue;
    if (f.value !== (f.defaultValue ?? '')) return true;
  }
  return false;
}

/** Redirect on its own only once per tab, and never over unsaved text. Otherwise show the button. */
export function shouldAutoRedirect(opts: { alreadyRedirected: boolean; unsavedInput: boolean }): boolean {
  return !opts.alreadyRedirected && !opts.unsavedInput;
}

/** How often an open, visible tab checks its sign-in. MSAL only calls Microsoft when under 5 min is left, so this is cheap. */
export const RENEW_EVERY_MS = 4 * 60 * 1000;
/** Tab-return, focus and online events can fire together; run once per this window. */
export const RENEW_MIN_GAP_MS = 20 * 1000;

type Target = { addEventListener: (t: string, f: () => void) => void; removeEventListener: (t: string, f: () => void) => void };

/**
 * Renews the sign-in before it expires and when the person comes back to the tab (visible, focus, online).
 * Returns a stop function. Free of React so a test can drive it with fake targets.
 */
export function startQuietRenewal(opts: {
  renew: () => Promise<unknown>;
  doc: Target;
  win: Target;
  isVisible: () => boolean;
  now?: () => number;
}): () => void {
  const now = opts.now ?? Date.now;
  let last = -Infinity;
  const run = (force: boolean) => {
    if (!opts.isVisible()) return;
    if (!force && now() - last < RENEW_MIN_GAP_MS) return;
    last = now();
    void opts.renew().catch(() => {});
  };
  const onBack = () => run(false);
  const tick = () => run(true);
  opts.doc.addEventListener('visibilitychange', onBack);
  opts.win.addEventListener('focus', onBack);
  opts.win.addEventListener('online', onBack);
  const timer = setInterval(tick, RENEW_EVERY_MS);
  run(true);
  return () => {
    opts.doc.removeEventListener('visibilitychange', onBack);
    opts.win.removeEventListener('focus', onBack);
    opts.win.removeEventListener('online', onBack);
    clearInterval(timer);
  };
}
