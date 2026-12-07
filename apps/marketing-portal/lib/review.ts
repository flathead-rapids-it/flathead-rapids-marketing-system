// Pure logic for the moderation screen, kept apart from React so it is easy to test.

export type Level = 'high' | 'medium' | 'low';

const num = (v: string | number | null | undefined) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};

export type ScoreSource = {
  score_explicit: string | number | null;
  score_violence: string | number | null;
  score_hate: string | number | null;
};

/** The three AI scores (0-100), named for people. */
export function scoresOf(item: ScoreSource) {
  return [
    { label: 'Nudity', value: num(item.score_explicit) },
    { label: 'Violence', value: num(item.score_violence) },
    { label: 'Hate symbols', value: num(item.score_hate) },
  ];
}

/** True when no AI score exists: the file type or size could not be screened. A person must decide. */
export function isUnscreened(item: ScoreSource) {
  return item.score_explicit == null && item.score_violence == null && item.score_hate == null;
}

/** How worried to be. Same cut-offs as the guard service: 90+ auto-rejects, 50+ needs review. */
export function levelOf(score: number): Level {
  if (score >= 90) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
}

/** The worst of the three scores. */
export function topScore(item: ScoreSource) {
  return scoresOf(item).reduce((top, s) => (s.value > top.value ? s : top));
}

export type Key = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean };

export type Action = 'next' | 'prev' | 'approve' | 'reject' | 'toggle' | null;

/**
 * Keyboard shortcuts: arrows or j/k move, a approves, r rejects, x selects.
 * Ignored while typing or with a modifier, so Ctrl+R still reloads the page.
 */
export function actionFor(e: Key, typing: boolean): Action {
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case 'ArrowDown':
    case 'j':
      return 'next';
    case 'ArrowUp':
    case 'k':
      return 'prev';
    case 'a':
    case 'A':
      return 'approve';
    case 'r':
    case 'R':
      return 'reject';
    case 'x':
      return 'toggle';
    default:
      return null;
  }
}

/** Moves the cursor, staying inside the list. */
export function move(index: number, length: number, step: 1 | -1): number {
  if (length === 0) return 0;
  return Math.min(Math.max(index + step, 0), length - 1);
}

/** After items leave the queue, keeps the cursor on a sensible neighbour. */
export function afterRemoval<T extends { id: string }>(items: T[], removed: Set<string>, currentId: string | undefined) {
  const left = items.filter((i) => !removed.has(i.id));
  if (!currentId || left.length === 0) return { items: left, index: 0 };
  const stillThere = left.findIndex((i) => i.id === currentId);
  if (stillThere >= 0) return { items: left, index: stillThere };
  // Current item went away: land on the next one that remains, else the last.
  const oldIndex = items.findIndex((i) => i.id === currentId);
  const next = items.slice(oldIndex + 1).find((i) => !removed.has(i.id));
  return { items: left, index: next ? left.indexOf(next) : left.length - 1 };
}

/** The item a `?item=` link points at. With no link the first item is open. -1 means it is not in the queue. */
export function indexForItem(items: { id: string }[], id: string | null): number {
  if (!id) return items.length ? 0 : -1;
  return items.findIndex((i) => i.id === id);
}

/** The preview of the next item, when it is a photo a browser can draw. Loaded early so Next feels instant. */
export function prefetchUrl(items: { preview_url: string | null; mime_type: string | null }[], index: number): string | null {
  const next = items[index + 1];
  if (!next?.preview_url || !next.mime_type?.startsWith('image/')) return null;
  return next.preview_url;
}
