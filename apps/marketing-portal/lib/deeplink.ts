/**
 * Shared helpers for visible IDs and query-param deep links.
 * Pure functions (no React) so they test in node; the hook lives in components/useQueryParam.ts.
 *
 * Param names (one per object, same everywhere):
 *   library ?asset=  moderation ?item=  campaigns ?id= (+ view=)  posts ?id=  measure ?id=
 */

/** Characters kept for a short ID. */
export const SHORT_ID_LENGTH = 8;

/**
 * Last `length` characters of an ID, upper-cased for easy reading aloud.
 * IDs of that length or shorter come back whole. Non-strings give ''.
 */
export function shortId(id: string | null | undefined, length: number = SHORT_ID_LENGTH): string {
  if (typeof id !== 'string') return '';
  const clean = id.trim();
  return (clean.length <= length ? clean : clean.slice(-length)).toUpperCase();
}

/** Value of one query param in a search string ('' or '?a=b'), or null when absent or empty. */
export function readParam(search: string, name: string): string | null {
  const v = new URLSearchParams(search).get(name);
  return v === null || v === '' ? null : v;
}

/**
 * Search string ('?a=b', or '' when nothing is set) after applying `changes` to `search`.
 * A null, undefined or empty value removes the param. Other params are kept in order.
 */
export function withParams(search: string, changes: Record<string, string | null | undefined>): string {
  const p = new URLSearchParams(search);
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === undefined || v === '') p.delete(k);
    else p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/**
 * Absolute link to a view: origin + pathname + the params that define it.
 * `params` with null/empty values are skipped. Any existing search on `base` is dropped.
 */
export function buildLink(
  base: { origin: string; pathname: string },
  params: Record<string, string | null | undefined> = {},
): string {
  return `${base.origin}${base.pathname}${withParams('', params)}`;
}

/** Link to the current page with `params` set (others in the address are dropped). */
export function currentLink(params: Record<string, string | null | undefined>): string {
  return buildLink(window.location, params);
}

/**
 * Update one or more params of the address bar without reloading.
 * mode 'push' adds a history entry (Back closes a detail view); 'replace' does not (filters).
 * Fires a 'frys:urlchange' event so every useQueryParam on the page re-reads the URL.
 */
export function setParams(changes: Record<string, string | null | undefined>, mode: 'push' | 'replace' = 'replace'): void {
  if (typeof window === 'undefined') return;
  const search = withParams(window.location.search, changes);
  if (search === window.location.search) return;
  const url = `${window.location.pathname}${search}${window.location.hash}`;
  if (mode === 'push') window.history.pushState(null, '', url);
  else window.history.replaceState(null, '', url);
  window.dispatchEvent(new Event(URL_EVENT));
}

export const URL_EVENT = 'frys:urlchange';

/**
 * Copy text. Uses the async clipboard when present, else a hidden textarea.
 * Returns true when the text was copied.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the textarea route (clipboard blocked or not secure context)
  }
  if (typeof document === 'undefined') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}
