/**
 * Copy-fit. Pure, deterministic, no model.
 * Length is counted in grapheme clusters AND in code points; the larger count must fit
 * (conservative: no vendor says how it counts).
 */

const URL_RE = /\bhttps?:\/\/[^\s]+|\bwww\.[^\s]+/gi;

export interface CountOptions {
  /** X counts every link as a fixed length (23). Pass 23 to apply it. */
  linkWeight?: number;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function countText(text: string, opts: CountOptions = {}): number {
  let s = text;
  if (opts.linkWeight !== undefined) {
    // Replace each link by a run of "x" of the weighted length.
    s = s.replace(URL_RE, 'x'.repeat(opts.linkWeight));
  }
  let graphemes = 0;
  for (const _ of segmenter.segment(s)) graphemes++;
  const codePoints = Array.from(s).length;
  return Math.max(graphemes, codePoints);
}

export function fits(text: string, limit: number, opts: CountOptions = {}): boolean {
  return countText(text, opts) <= limit;
}

/** The longest candidate that fits, so wide placements get the richer text. null when none fits. */
export function pickLongestFit(candidates: readonly string[], limit: number, opts: CountOptions = {}): string | null {
  let best: string | null = null;
  let bestLen = -1;
  for (const c of candidates) {
    const t = c.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    const n = countText(t, opts);
    if (n <= limit && n > bestLen) {
      best = t;
      bestLen = n;
    }
  }
  return best;
}

export interface Suggestion {
  text: string;
  /** How it was made. Always a cut at a clause boundary or trailing punctuation: never mid-word, never an ellipsis. */
  kind: 'whitespace' | 'punctuation' | 'clause';
}

const BOUNDARY = /(?<=[.!?;:])\s+|\s+[-\u2013\u2014|]\s+|,\s+/g;
const TRAIL = /[\s.,;:!?\-\u2013\u2014|]+$/u;

/**
 * Deterministic shorter versions of one string. Meaning is kept by only ever
 * keeping a leading run of whole clauses. Longest first. Empty when none fits:
 * the caller then marks the slot blocked (copy too long) and shows the overage.
 */
export function suggestShorter(text: string, limit: number, opts: CountOptions = {}): Suggestion[] {
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const add = (t: string, kind: Suggestion['kind']) => {
    const v = t.trim();
    if (v && !seen.has(v) && countText(v, opts) <= limit && v !== text) {
      seen.add(v);
      out.push({ text: v, kind });
    }
  };
  const norm = text.replace(/\s+/g, ' ').trim();
  add(norm, 'whitespace');
  add(norm.replace(/[!?.]+$/u, ''), 'punctuation');
  // Leading runs of whole clauses.
  const cuts: number[] = [];
  for (const m of norm.matchAll(BOUNDARY)) cuts.push(m.index ?? 0);
  for (const at of cuts) add(norm.slice(0, at).replace(TRAIL, ''), 'clause');
  return out.sort((a, b) => countText(b.text, opts) - countText(a.text, opts) || (a.text < b.text ? -1 : 1));
}

/** How many characters over the limit (0 when it fits). For "headline is 4 over". */
export function overBy(text: string, limit: number, opts: CountOptions = {}): number {
  return Math.max(0, countText(text, opts) - limit);
}
