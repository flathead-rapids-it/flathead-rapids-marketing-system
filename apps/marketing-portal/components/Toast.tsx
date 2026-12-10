'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { dismissToast, getToasts, pauseToast, resumeToast, reverseToast, subscribeToasts, undoLatest, undoToast, type Toast } from '../lib/toast';

// Layering (see the plan review): the phone tab bar is z-50, the Moderation reject form z-[55], the skip link
// z-[60]. The host sits at z-[70] so Undo is never covered. On phones it hangs from the TOP of the screen
// (below the network banner), so no bottom bar, bulk bar or reject form can sit on it. From md up it sits
// bottom-left, where nothing fixed lives.
//
// The region is always in the DOM (a live region must exist before its text changes), is not inside <main>,
// and never takes focus when a toast appears.

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

/** Thin countdown so a hold longer than 3 s is never silent. Decorative; the text carries the meaning. */
function Countdown({ t }: { t: Toast }) {
  const from = Math.min(1, t.remaining / t.ms);
  const [w, setW] = useState(from);
  useEffect(() => {
    if (t.paused) {
      setW(from);
      return;
    }
    setW(from);
    const raf = requestAnimationFrame(() => setW(0));
    return () => cancelAnimationFrame(raf);
  }, [t.tick, t.paused, from]);
  return (
    <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1 bg-white/20 motion-reduce:hidden">
      <span
        className="block h-full bg-sky-300"
        style={{ width: `${w * 100}%`, transition: t.paused || w === from ? 'none' : `width ${t.remaining}ms linear` }}
      />
    </span>
  );
}

function Item({ t }: { t: Toast }) {
  return (
    <div
      data-toast={t.id}
      onMouseEnter={() => pauseToast(t.id)}
      onMouseLeave={() => resumeToast(t.id)}
      onFocus={() => pauseToast(t.id)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) resumeToast(t.id);
      }}
      className="pointer-events-auto relative flex items-center gap-2 overflow-hidden rounded-lg bg-neutral-900 py-1 pl-4 pr-1 text-sm text-white shadow-xl dark:bg-neutral-100 dark:text-neutral-900"
    >
      <p className="min-w-0 flex-1 py-2">
        {t.text}
        {t.waiting ? ' Waiting for the network.' : ''}
      </p>
      {t.undoLabel ? (
        <button
          type="button"
          onClick={() => undoToast(t.id)}
          aria-keyshortcuts="Z"
          className="min-h-11 min-w-11 shrink-0 rounded-md px-3 font-semibold text-sky-300 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 dark:text-sky-700"
        >
          {t.undoLabel} <span className="hidden text-xs font-normal opacity-70 md:inline">(Z)</span>
        </button>
      ) : null}
      {t.reverseLabel ? (
        <button
          type="button"
          onClick={() => reverseToast(t.id)}
          className="min-h-11 min-w-11 shrink-0 rounded-md px-3 font-semibold text-sky-300 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 dark:text-sky-700"
        >
          {t.reverseLabel}
        </button>
      ) : null}
      {!t.undoLabel || t.persist ? (
        <button
          type="button"
          onClick={() => dismissToast(t.id)}
          aria-label="Close message"
          className="min-h-11 min-w-11 shrink-0 rounded-md px-3 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
        >
          <span aria-hidden="true">×</span>
        </button>
      ) : null}
      {t.undoLabel && !t.persist && !t.waiting ? <Countdown t={t} /> : null}
    </div>
  );
}

export default function ToastHost() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts);

  // Keyboard path to Undo: Z undoes the newest held action (ignored while typing or with a modifier).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'z' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
      if (undoLatest()) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      aria-label="Messages"
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+4.5rem)] z-[70] flex flex-col gap-2 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] md:inset-x-auto md:bottom-4 md:left-4 md:top-auto md:w-96 md:max-w-[calc(100vw-2rem)] md:p-0"
    >
      {toasts.map((t) => (
        <Item key={t.id} t={t} />
      ))}
    </div>
  );
}
