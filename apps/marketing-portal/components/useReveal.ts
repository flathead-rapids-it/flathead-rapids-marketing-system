'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { revealSection, type RevealOptions } from '../lib/scroll';

/**
 * Reveals `ref.current` each time `when` changes to a truthy value, but never on the first render.
 * Pass a value that changes on a click (a counter, an id, a boolean the click sets), for example
 * `useReveal(photosRef, pickedCount > 0 && usedAt)`. See lib/scroll.ts for the motion and focus rules.
 */
export function useReveal<T extends HTMLElement>(ref: RefObject<T | null>, when: unknown, opts?: RevealOptions): void {
  const first = useRef(true);
  const { focus, block } = opts ?? {};
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (when) revealSection(ref.current, { focus, block });
  }, [when, ref, focus, block]);
}
