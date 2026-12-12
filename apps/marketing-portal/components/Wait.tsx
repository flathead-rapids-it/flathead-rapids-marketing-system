'use client';

import { useEffect, useRef } from 'react';
import { scrollBehavior } from '../lib/scroll';
import { REVEAL_MARGIN } from '../lib/scroll';
import { waitView, type WaitState } from '../lib/wait';

/**
 * One notice for every wait on the Reels pages. While `active` it shows a spinner (a steady one when the
 * person prefers less motion) and a plain message, announced to screen readers. On `error` it shows the
 * reason and a Try again button. It scrolls itself into view when it appears, so nobody has to hunt for it.
 * Its box is the same size in every state, so the page does not jump.
 */
export default function Wait(props: WaitState & { onRetry?: () => void; scroll?: boolean; className?: string; reserve?: boolean }) {
  const { onRetry, scroll = true, className = '', reserve = false, ...state } = props;
  const view = waitView(state);
  const box = useRef<HTMLDivElement>(null);
  const shown = view.kind !== 'idle';
  useEffect(() => {
    if (!shown || !scroll) return;
    box.current?.scrollIntoView?.({ block: 'nearest', behavior: scrollBehavior() });
  }, [shown, scroll, view.kind]);

  // `reserve`: keep the 48 px box when idle so the list below does not jump under a tap.
  if (view.kind === 'idle') return reserve ? <div aria-hidden className="min-h-[4.5rem]" /> : null;
  if (view.kind === 'error') {
    return (
      <div ref={box} role="alert" className={`${REVEAL_MARGIN} flex ${reserve ? 'min-h-[4.5rem]' : 'min-h-12'} flex-wrap items-center gap-3 rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200 ${className}`}>
        <span className="min-w-0 flex-1 break-words">{view.text}</span>
        {onRetry && <button type="button" onClick={onRetry} className="min-h-11 rounded-lg border border-red-700 px-4 font-semibold">Try again</button>}
      </div>
    );
  }
  return (
    <div ref={box} role="status" aria-live="polite" className={`${REVEAL_MARGIN} grid ${reserve ? 'min-h-[4.5rem]' : 'min-h-12'} gap-2 rounded-md border border-neutral-300 p-3 text-sm dark:border-neutral-700 ${className}`}>
      <div className="flex items-center gap-3">
        <span aria-hidden className="size-5 shrink-0 rounded-full border-2 border-neutral-300 border-t-brand motion-safe:animate-spin dark:border-neutral-700 dark:border-t-brand" />
        <span className="min-w-0 flex-1">{view.text}</span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
        {view.progress == null ? (
          <div className="h-full w-1/3 rounded bg-brand motion-safe:animate-pulse" />
        ) : (
          <div className="h-full rounded bg-brand" style={{ width: `${Math.round(view.progress * 100)}%` }} />
        )}
      </div>
    </div>
  );
}
