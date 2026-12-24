import { createHash } from 'node:crypto';

/** Visible text of a page: scripts, styles and tags removed, entities and whitespace folded. */
export function normalizePage(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Reduce page text to what signals a spec change and ignores page noise:
 * long numeric ids (Google) are dropped and words are sorted (Meta shuffles block order between loads).
 * A changed number or limit still changes the result.
 */
export function stable(text: string): string {
  return text
    .split(' ')
    .filter((w) => w && !/^\d{10,}$/.test(w))
    .sort()
    .join(' ');
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export type LockEntry =
  | { status: 'hashed'; sha256: string; chars: number; recorded_on: string }
  /** The page changed between two fetches seconds apart (dynamic content): not a usable signal. */
  | { status: 'unstable'; reason: string; recorded_on: string }
  /** Plain fetch is refused or returns too little text (HTTP error, JS-only page). */
  | { status: 'unfetchable'; reason: string; recorded_on: string };

export type Lock = Record<string, LockEntry>;

/** Fewer characters than this is a shell page with no spec text. */
export const MIN_TEXT = 2000;

export async function fetchText(url: string): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  try {
    const r = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; frys-ad-specs-drift/1.0)', 'accept-language': 'en' },
      redirect: 'follow',
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    const text = stable(normalizePage(await r.text()));
    if (text.length < MIN_TEXT) return { ok: false, reason: `only ${text.length} characters of text` };
    return { ok: true, text };
  } catch (e) {
    return { ok: false, reason: `fetch failed: ${(e as Error).message}` };
  }
}

/** Fetch twice; a page that differs between two fetches is `unstable` and never raises a drift alarm. */
export async function recordEntry(url: string, today: string): Promise<LockEntry> {
  const a = await fetchText(url);
  if (!a.ok) return { status: 'unfetchable', reason: a.reason, recorded_on: today };
  const b = await fetchText(url);
  if (!b.ok) return { status: 'unfetchable', reason: b.reason, recorded_on: today };
  if (a.text !== b.text) return { status: 'unstable', reason: 'text differs between two fetches', recorded_on: today };
  return { status: 'hashed', sha256: sha256(a.text), chars: a.text.length, recorded_on: today };
}
