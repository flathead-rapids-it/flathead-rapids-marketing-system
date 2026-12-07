// Words for the page-level error screen. Pure, so it is tested without a browser.

/** The HTTP status when the error came from the API (see ApiError in lib/api.ts), else null. */
export function statusOf(error: unknown): number | null {
  const s = (error as { status?: unknown } | null)?.status;
  return typeof s === 'number' && s >= 100 && s <= 599 ? s : null;
}

/** Plain words for the person. Names the HTTP status where it is known. */
export function errorText(error: unknown): string {
  const status = statusOf(error);
  const base = 'This page could not load.';
  if (status === 403) return `${base} Your account does not have access to it (403).`;
  if (status === 401) return `${base} Your sign-in may have ended (401). Try again, or sign in again.`;
  if (status === 404) return `${base} It was not found (404).`;
  if (status !== null && status >= 500) return `${base} The server had a problem (${status}). Try again in a moment.`;
  if (status !== null) return `${base} The server answered ${status}.`;
  return `${base} Try again.`;
}

/** Seconds after which a wait shows the notice (same rule as the Reels pages). */
export const WAIT_NOTICE_MS = 3000;
