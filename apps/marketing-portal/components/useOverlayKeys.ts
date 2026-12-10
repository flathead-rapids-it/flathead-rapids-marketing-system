import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keys for a modal opened above a page (palette, shortcuts sheet).
 * Runs in the capture phase and stops every key, so page handlers (Library's Esc, j/k/a/r, 1-5) never see it.
 * Esc closes only this modal. Tab stays inside it. Focus goes back to whatever had it before.
 */
export function useOverlayKeys(box: RefObject<HTMLElement | null>, onClose: () => void, onKey?: (e: KeyboardEvent) => void) {
  const close = useRef(onClose);
  close.current = onClose;
  const extra = useRef(onKey);
  extra.current = onKey;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close.current();
      } else if (e.key === 'Tab' && box.current) {
        const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (items.length === 0) {
          e.preventDefault();
        } else {
          const first = items[0];
          const last = items[items.length - 1];
          const inside = box.current.contains(document.activeElement);
          if (e.shiftKey && (document.activeElement === first || !inside)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
            e.preventDefault();
            first.focus();
          }
        }
      } else extra.current?.(e);
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      opener?.focus?.();
    };
  }, [box]);
}
