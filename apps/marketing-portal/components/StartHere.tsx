'use client';

import { useEffect, useState } from 'react';
import { browserStore, dismissTips, resetTips, showTips, tipKey, type EmptyKind } from '../lib/startHere';

/** Shows a first-run card until it is dismissed. Read after mount (storage is a browser thing), so the first paint never shows it. */
export function useStartHere(page: string, who: string | undefined) {
  const key = tipKey(page, who);
  const [shown, setShown] = useState(false);
  useEffect(() => setShown(showTips(browserStore(), key)), [key]);
  return {
    shown,
    dismiss: () => (dismissTips(browserStore(), key), setShown(false)),
    again: () => (resetTips(browserStore(), key), setShown(true)),
  };
}

/** First-run card for a page. Not a modal. The person dismisses it with "Got it". */
export default function StartHere({ title, lines, onDismiss }: { title: string; lines: string[]; onDismiss: () => void }) {
  return (
    <section aria-label={title} className="mb-3 rounded-lg border border-neutral-300 bg-neutral-50 p-3 text-sm dark:border-neutral-700 dark:bg-neutral-900">
      <h2 className="mb-1 font-semibold">{title}</h2>
      <ul className="mb-2 list-disc space-y-1 pl-5">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <button type="button" onClick={onDismiss} className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
        Got it
      </button>
    </section>
  );
}

/** The Library's empty list. There is no upload URL in the portal config, so the text points to an admin instead of a link. */
export function LibraryEmpty({ kind, onClear }: { kind: EmptyKind; onClear: () => void }) {
  return (
    <div className="text-sm text-neutral-600 dark:text-neutral-400">
      {kind === 'none' && <p>No photos yet. Photos arrive from the upload link. Ask an admin for it.</p>}
      {kind === 'nothing-hidden' && <p>No photos are hidden.</p>}
      {kind === 'filtered' && <p>No photos match.</p>}
      {kind !== 'none' && (
        <button type="button" onClick={onClear} className="mt-2 min-h-11 rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
          Clear filters
        </button>
      )}
    </div>
  );
}
