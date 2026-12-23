// Command palette logic (UX PR-4). Pure functions, no React, so they test in node.
import { FEEDBACK_ADMIN_HREF } from './feedback';
import { isTyping, SHORTCUT_HELP, type KeyInfo } from './shortcuts';
import type { NavItem } from './nav';
import { EMAIL_VIEW, GROUPS, OPTED_OUT_VIEW, OVERVIEW, PEOPLE, PERSON_VIEW, TEAM_VIEW, TEMPLATE_DESIGN } from './mail-routes';

/** "g then a letter" jumps. The letters avoid every key in lib/shortcuts.ts and lib/review.ts only by being a two-key sequence. */
export const GO_KEYS: Record<string, string> = {
  '/today/': 't',
  '/calendar/': 'c',
  '/approvals/': 'a',
  '/moderation/': 'm',
  '/library/': 'l',
  '/reels/': 'r',
  '/objectives/': 'o',
  '/posts/': 'p',
  '/measure/': 's',
  '/settings/': 'e',
};

export type Command =
  | { id: string; label: string; hint?: string; type: 'go'; href: string }
  | { id: string; label: string; hint?: string; type: 'copy-link' | 'shortcuts' | 'open-by-id' | 'feedback' };

/** Every page this person can open (taken from navFor, not copied), then the page-independent actions. */
export function buildCommands(nav: NavItem[]): Command[] {
  const pages: Command[] = nav.map((n) => ({
    id: `go:${n.href}`,
    label: `Go to ${n.label}`,
    hint: GO_KEYS[n.href] ? `g ${GO_KEYS[n.href]}` : undefined,
    type: 'go',
    href: n.href,
  }));
  // Admins (who see Settings) also get the page that lists the feedback.
  const admin: Command[] = nav.some((n) => n.href === '/settings/')
    ? [{ id: 'go:feedback-admin', label: 'Go to Settings > Feedback', type: 'go', href: FEEDBACK_ADMIN_HREF }]
    : [];
  return [
    ...pages,
    ...admin,
    { id: 'feedback', label: 'Send feedback', type: 'feedback' },
    { id: 'open-by-id', label: 'Open by ID…', type: 'open-by-id' },
    { id: 'copy-link', label: 'Copy link to this page', type: 'copy-link' },
    { id: 'shortcuts', label: 'Show keyboard shortcuts', hint: '?', type: 'shortcuts' },
  ];
}

/** Score of a query against a label: 0 = no match. Prefix of a word beats a plain substring beats scattered letters. */
function score(label: string, query: string): number {
  const l = label.toLowerCase();
  const q = query.toLowerCase();
  if (l.startsWith(q)) return 100;
  const words = l.split(/[^a-z0-9]+/);
  if (words.some((w) => w.startsWith(q))) return 80 - l.indexOf(q.charAt(0)) * 0.01;
  if (l.includes(q)) return 60;
  let i = 0;
  for (const c of l) if (c === q[i]) i++;
  return i === q.length ? 20 : 0;
}

/** Commands that match, best first. An empty query gives all, in their own order. Ties keep the original order. */
export function matchCommands(commands: Command[], query: string): Command[] {
  const q = query.trim();
  if (!q) return commands;
  return commands
    .map((c, i) => {
      // For pages, match the page name too, so "lib" finds "Go to Library" at the top.
      const bare = c.type === 'go' ? score(c.label.replace(/^Go to /, ''), q) : 0;
      return { c, i, s: Math.max(score(c.label, q), bare ? bare + 1 : 0) };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}

/**
 * What an ID could be. An ID does not say what it is, and there is no lookup route, so the person picks the type.
 * Each type maps to the param its page already reads (see lib/deeplink.ts). Not an ID: empty list.
 */
export const ID_TYPES: { label: string; path: string; gate?: string; param: string }[] = [
  { label: 'Photo or video (Library)', path: '/library/', param: 'asset' },
  { label: 'Moderation item', path: '/moderation/', param: 'item' },
  { label: 'Post', path: '/posts/', param: 'id' },
  { label: 'Objective or campaign', path: '/objectives/', param: 'id' },
  { label: 'Measure item', path: '/measure/', param: 'id' },
  // Email and People. The page comes from the route constants (a PR that moves a page moves the link). `gate` is the menu item that must be visible.
  { label: 'Email', path: EMAIL_VIEW, gate: OVERVIEW, param: 'id' },
  { label: 'Template', path: TEMPLATE_DESIGN, gate: OVERVIEW, param: 'id' },
  { label: 'Person', path: PERSON_VIEW, gate: PEOPLE, param: 'id' },
  { label: 'Team', path: TEAM_VIEW, gate: PEOPLE, param: 'id' },
  { label: 'Group or segment', path: GROUPS, gate: PEOPLE, param: 'open' },
  { label: 'Feedback', path: FEEDBACK_ADMIN_HREF, gate: '/settings/', param: 'id' },
  { label: 'Opted-out address', path: OPTED_OUT_VIEW, gate: OVERVIEW, param: 'id' },
];

const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/;

/** Links for a pasted ID, one per type, only for the pages this person can see. Bad text gives []. */
export function idTargets(raw: string, nav: NavItem[]): { label: string; href: string }[] {
  const id = raw.trim();
  if (!ID_SHAPE.test(id)) return [];
  return ID_TYPES.filter((t) => nav.some((n) => n.href === (t.gate ?? t.path))).map((t) => ({
    label: t.label,
    href: `${t.path}?${t.param}=${encodeURIComponent(id)}`,
  }));
}

/** A key press: a browser KeyboardEvent fits (its target is any EventTarget). */
type Ev = Omit<KeyInfo, 'target'> & { shiftKey?: boolean; target?: unknown };

/** How long a pending "g" waits for its letter. */
export const GO_TIMEOUT_MS = 1000;

export type GoState = { pendingAt: number | null };
export type GoResult = { state: GoState; href: string | null; consumed: boolean };

/**
 * The "g then letter" machine. Any key with a modifier, or while typing, does nothing and clears the wait.
 * "g" starts a wait. The next key, within GO_TIMEOUT_MS, jumps if it is a go letter; any other key clears the wait.
 */
export function goStep(state: GoState, e: Ev, now: number, nav: NavItem[]): GoResult {
  const idle: GoState = { pendingAt: null };
  if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target as KeyInfo['target'])) return { state: idle, href: null, consumed: false };
  const k = e.key.toLowerCase();
  const waiting = state.pendingAt !== null && now - state.pendingAt <= GO_TIMEOUT_MS;
  if (waiting) {
    const item = nav.find((n) => GO_KEYS[n.href] === k);
    return { state: idle, href: item ? item.href : null, consumed: !!item };
  }
  if (k === 'g' && e.key.length === 1) return { state: { pendingAt: now }, href: null, consumed: true };
  return { state: idle, href: null, consumed: false };
}

/** Keys the Moderation page uses (lib/review.ts actionFor). Listed here so the sheet can show them and a test can compare. */
export const MODERATION_HELP: { keys: string; does: string }[] = [
  { keys: 'J or ↓', does: 'Next item' },
  { keys: 'K or ↑', does: 'Previous item' },
  { keys: 'A', does: 'Approve' },
  { keys: 'R', does: 'Reject' },
  { keys: 'X', does: 'Select' },
];

export const GLOBAL_HELP: { keys: string; does: string }[] = [
  { keys: 'Ctrl+K or ⌘K', does: 'Open the command palette' },
  { keys: '?', does: 'This list (on Library, ? opens the Library list)' },
  { keys: 'g then a letter', does: 'Go to a page (see the palette)' },
  { keys: 'Esc', does: 'Close' },
];

/** Keys for the page you are on, or [] when the page has none. */
export function pageHelp(path: string | null): { title: string; rows: { keys: string; does: string }[] } | null {
  if (path?.startsWith('/library')) return { title: 'Library', rows: SHORTCUT_HELP };
  if (path?.startsWith('/moderation')) return { title: 'Moderation', rows: MODERATION_HELP };
  return null;
}

/** True when a key press should open the palette (Ctrl or Cmd + K). Works while typing, like most palettes. */
export function isPaletteKey(e: Ev): boolean {
  return !!(e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
}

/** "?" opens the sheet, except on Library which owns "?" (its own list). Not while typing or with Ctrl/Cmd/Alt. */
export function isSheetKey(e: Ev, path: string | null): boolean {
  if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target as KeyInfo['target'])) return false;
  return !path?.startsWith('/library');
}

/** Single keys the page tables use, lower case. Used by the overlap test. */
export const GO_LETTERS = Object.values(GO_KEYS);
