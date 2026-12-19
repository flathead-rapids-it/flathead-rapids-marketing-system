'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { secondary } from './ui';

export const PICKER_FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand';

/** Tab stops inside a dialog: links, enabled buttons and inputs that are on screen. */
const STOPS = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The one full-screen sheet for the Reel picker and the photo picker.
 * Top: title and Close, then search and filter chips (they stay put). Middle: the scrolling grid. Bottom: the Use bar (it stays put, above the phone's safe area).
 * Focus goes to Close on open and back to the opener on close. Tab stays inside. Escape closes. The page behind does not scroll.
 */
export default function PickerSheet({ title, onClose, search, chips, bar, children }: {
  title: string;
  onClose: () => void;
  /** Search box (and anything beside it). */
  search?: ReactNode;
  /** Filter chips or a one-line hint under the search. */
  chips?: ReactNode;
  /** The Use bar. Pass the content; the shell gives it the border, background and safe-area padding. */
  bar: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const was = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab' || !box.current) return;
      const f = Array.from(box.current.querySelectorAll<HTMLElement>(STOPS)).filter((n) => n.offsetParent !== null && n.tabIndex >= 0);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      const at = document.activeElement;
      if (!box.current.contains(at)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = was;
      opener?.focus?.();
    };
  }, []);

  return (
    <div ref={box} role="dialog" aria-modal="true" aria-labelledby={id} className="fixed inset-0 z-[60] flex flex-col bg-white dark:bg-neutral-950">
      <header className="flex items-center justify-between gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        <button ref={closeRef} type="button" onClick={onClose} className={`${PICKER_FOCUS} ${secondary} px-4`}>Close</button>
      </header>
      {(search || chips) && (
        <div className="grid gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800" data-pick-top>
          {search}
          {chips}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3" data-pick-body>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">{children}</div>
      </div>
      <div className="grid gap-1 border-t border-neutral-200 bg-white px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950" data-pick-bar>
        {bar}
      </div>
    </div>
  );
}

/** Grey tiles shown while a picker's first page loads. aria-hidden: the "Loading" line is what is announced. */
export function PickerSkeleton({ grid, count = 6, ratio = 'aspect-[9/16]' }: { grid: string; count?: number; ratio?: string }) {
  return (
    <ul aria-hidden className={grid}>
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="grid content-start gap-1 rounded-lg border-2 border-neutral-200 p-2 dark:border-neutral-800">
          <span className={`block ${ratio} rounded bg-neutral-200 motion-safe:animate-pulse dark:bg-neutral-800`} />
          <span className="h-4 w-3/4 rounded bg-neutral-200 motion-safe:animate-pulse dark:bg-neutral-800" />
          <span className="h-3 w-1/2 rounded bg-neutral-200 motion-safe:animate-pulse dark:bg-neutral-800" />
        </li>
      ))}
    </ul>
  );
}
