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
