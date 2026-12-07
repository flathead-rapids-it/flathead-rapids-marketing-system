'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Copies `text` to the clipboard. `what` names it for screen readers ("Copy ID"). Shows "Copied" for a moment.
 * Some in-app browsers refuse the clipboard: then the text appears in a read-only box, selected, with "Press and hold to copy".
 */
export default function CopyButton({ text, label, what }: { text: string; label: string; what: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
      timer.current = setTimeout(() => setState('idle'), 2500);
    } catch {
      setState('manual');
    }
  }

  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <button type="button" onClick={() => void copy()} aria-label={`Copy ${what}`} className="min-h-11 rounded-lg border border-neutral-300 px-3 text-sm font-medium dark:border-neutral-700">
        {label}
      </button>
      <span role="status" className="text-sm text-green-800 dark:text-green-300">{state === 'copied' ? 'Copied' : ''}</span>
      {state === 'manual' && (
        <input readOnly value={text} aria-label={what} onFocus={(e) => e.currentTarget.select()} autoFocus className="min-h-11 w-full min-w-0 rounded-md border border-neutral-300 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900" />
      )}
      {state === 'manual' && <span className="text-xs text-neutral-600 dark:text-neutral-400">Press and hold to copy.</span>}
    </span>
  );
}
