// Library keyboard shortcuts: one handler, actions injected (Library DAM, design 3.10).
// U1 owns the key table and the handler. The detail panel (rate, flag) and the bulk bar register their
// own actions through LibraryContext, so two places never fight over the same key.

export type ShortcutAction =
  | { type: 'search' }
  | { type: 'help' }
  | { type: 'rate'; value: number }
  | { type: 'flag'; value: 'pick' | 'reject' | null }
  | { type: 'next' }
  | { type: 'previous' };

export type ShortcutKind = ShortcutAction['type'];

export type KeyInfo = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  /** The element that has focus. */
  target?: { tagName?: string; isContentEditable?: boolean } | null;
};

const TEXT_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];

/** True while a person is typing, so a key must be left alone. */
export function isTyping(target: KeyInfo['target']): boolean {
  if (!target) return false;
  return TEXT_TAGS.includes(String(target.tagName).toUpperCase()) || !!target.isContentEditable;
}

/** The action for a key press, or null. Never fires with a modifier key, or while typing. */
export function shortcutFor(e: KeyInfo): ShortcutAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return null;
  const k = e.key;
  if (k === '/') return { type: 'search' };
  if (k === '?') return { type: 'help' };
  if (k >= '0' && k <= '5' && k.length === 1) return { type: 'rate', value: Number(k) };
  const lower = k.toLowerCase();
  if (lower === 'p') return { type: 'flag', value: 'pick' };
  if (lower === 'x') return { type: 'flag', value: 'reject' };
  if (lower === 'u') return { type: 'flag', value: null };
  if (k === 'ArrowRight') return { type: 'next' };
  if (k === 'ArrowLeft') return { type: 'previous' };
  return null;
}

export type ShortcutHandlers = Partial<{ [K in ShortcutKind]: (action: Extract<ShortcutAction, { type: K }>) => void }>;

/** Runs the handler for this key, if one is registered. Returns true when it did (so the caller can preventDefault). */
export function runShortcut(e: KeyInfo, handlers: ShortcutHandlers): boolean {
  const action = shortcutFor(e);
  if (!action) return false;
  const h = handlers[action.type] as ((a: ShortcutAction) => void) | undefined;
  if (!h) return false;
  h(action);
  return true;
}

/** What the "?" sheet lists. */
export const SHORTCUT_HELP: { keys: string; does: string }[] = [
  { keys: '/', does: 'Search' },
  { keys: '1 to 5', does: 'Rate the open photo (0 clears)' },
  { keys: 'P', does: 'Pick' },
  { keys: 'X', does: 'Reject' },
  { keys: 'U', does: 'Clear the flag' },
  { keys: '← →', does: 'Previous and next photo' },
  { keys: 'Esc', does: 'Close' },
  { keys: '?', does: 'This list' },
];
