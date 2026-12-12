'use client';

import { useEffect, useRef } from 'react';

/**
 * A confirm sheet: slides up from the bottom over the tab bar, with a dimmed backdrop. Focus moves into it, Tab stays inside,
 * Escape or a tap on the backdrop closes it, and focus goes back to the button that opened it.
 * `initialFocus`: which button gets focus first. 'first' (default) or 'last'. A delete sheet that lists Delete first
 * passes 'last' so Cancel has focus and a stray Enter cannot delete.
 */
export function BottomSheet({ label, onClose, children, initialFocus = 'first' }: { label: string; onClose: () => void; children: React.ReactNode; initialFocus?: 'first' | 'last' }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const focusable = () => [...(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href]') ?? [])];
    const start = focusable();
    (initialFocus === 'last' ? start[start.length - 1] : start[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab') return;
      const f = focusable();
      if (!f.length) return;
      const at = f.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && at <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && at === f.length - 1) { e.preventDefault(); f[0].focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={label} className="grid max-h-[85dvh] w-full max-w-lg gap-3 overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm shadow-2xl md:mb-8 md:rounded-2xl dark:bg-neutral-950">
        {children}
      </div>
    </div>
  );
}
