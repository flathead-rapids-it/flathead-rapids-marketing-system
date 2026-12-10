import { filterChips, type LibraryFilters } from './library';

/** What the Library says when the list is empty. */
export type EmptyKind = 'none' | 'nothing-hidden' | 'filtered';

/**
 * Chooses the empty-state words. Filters are counted with filterChips, so the Hidden view, a collection and a search all count.
 * The Hidden view alone means "nothing is hidden", not "no photos yet".
 */
export function emptyKind(f: LibraryFilters): EmptyKind {
  const n = filterChips(f).length;
  if (n === 0) return 'none';
  if (n === 1 && f.hidden) return 'nothing-hidden';
  return 'filtered';
}

/** The part of Storage this file uses, so a test can pass a plain object. */
export type TipStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** One flag per page and per browser. The account id is part of the key, so two people on one computer keep their own. */
export const tipKey = (page: string, who: string | undefined) => `frys.startHere.${page}.${who || 'anon'}`;

/** localStorage, or null when the browser blocks it (private mode, policy). */
export function browserStore(): TipStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** True until the person has dismissed the card. Blocked storage counts as "not dismissed". */
export function showTips(store: TipStore | null, key: string): boolean {
  try {
    return store?.getItem(key) !== '1';
  } catch {
    return true;
  }
}

/** Remembers the dismissal. A blocked store is ignored: the card then returns on the next visit. */
export function dismissTips(store: TipStore | null, key: string): void {
  try {
    store?.setItem(key, '1');
  } catch {
    /* shortcut: no fallback store, the card shows again next visit */
  }
}

/** Brings the card back ("Show tips again"). */
export function resetTips(store: TipStore | null, key: string): void {
  try {
    store?.removeItem(key);
  } catch {
    /* nothing to undo */
  }
}
