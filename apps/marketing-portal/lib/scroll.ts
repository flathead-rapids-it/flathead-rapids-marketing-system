/**
 * Scroll helper for "a click changed a section somewhere else". One place for the motion rule.
 *
 * Use: after a click fills or opens a section that may be off screen, call `revealSection(el)`
 * (or the `useReveal` hook in components/useReveal.ts). It scrolls smoothly, or at once when the
 * person asked for less motion, and moves focus to the section so keyboard and screen reader users follow.
 * Give the section `className={REVEAL_MARGIN}` so it does not land under the sticky action bar.
 * Do not call it for page loads the person did not start (they may be reading).
 */

/** Classes for a section that will be revealed: room above, and room below for the action bar and phone tabs. */
export const REVEAL_MARGIN = 'scroll-mt-4 scroll-mb-[calc(var(--tabbar-h,0px)+5rem)]';

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

export type RevealOptions = {
  /** Move focus to the section (default true). It gets tabindex -1 when it cannot take focus yet. */
  focus?: boolean;
  /** Where the section lands. 'nearest' (default) does not move a section that is already in view. */
  block?: ScrollLogicalPosition;
};

/** Brings `el` into view and, by default, focuses it. Safe to call with null or in a test without a DOM. */
export function revealSection(el: HTMLElement | null | undefined, opts: RevealOptions = {}): void {
  if (!el) return;
  const { focus = true, block = 'nearest' } = opts;
  el.scrollIntoView?.({ behavior: scrollBehavior(), block });
  if (focus) {
    if (!el.hasAttribute('tabindex') && !el.matches?.('a[href],button,input,select,textarea,[contenteditable]')) el.setAttribute('tabindex', '-1');
    el.focus?.({ preventScroll: true });
  }
}
