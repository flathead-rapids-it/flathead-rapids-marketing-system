'use client';

import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../lib/files';
import { barTone } from '../lib/summary';
import type { Stats } from './useUploads';
import { useOnline } from './useOnline';

const LIVE_MS = 5000;

/** Screen readers hear the status at most every few seconds, not on every byte. */
function useCalmText(text: string, ms = LIVE_MS) {
  const latest = useRef(text);
  latest.current = text;
  const [spoken, setSpoken] = useState(text);
  useEffect(() => {
    const id = setInterval(() => setSpoken(latest.current), ms);
    return () => clearInterval(id);
  }, [ms]);
  return spoken;
}

export default function OverallProgress({ stats, busy }: { stats: Stats; busy: boolean }) {
  const online = useOnline();
  const pct = stats.totalBytes ? Math.min(100, Math.round((stats.sentBytes / stats.totalBytes) * 100)) : 0;
  const line = `${stats.done} of ${stats.total} files, ${formatBytes(stats.sentBytes)} of ${formatBytes(stats.totalBytes)}`;
  const eta = busy && online ? `${stats.timeLeft}${stats.speed ? ` · ${stats.speed}` : ''}` : '';
  const spoken = useCalmText(`${line}. ${busy ? stats.timeLeft : 'Done.'}`);

  return (
    // Static on short (landscape) screens: a pinned card there would take a quarter of the view.
    <div className="sticky top-0 z-10 [@media(max-height:480px)]:static -mx-4 border-b border-neutral-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/95">
      <p className="text-base font-semibold">{line}</p>
      <div
        role="progressbar"
        aria-label="Overall upload progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="mt-2 h-3 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
      >
        <div className={`h-full transition-[width] motion-reduce:transition-none ${barTone(stats.failed) === 'warn' ? 'bg-amber-500' : 'bg-brand'}`} style={{ width: `${pct}%` }} />
      </div>
      {!online && (
        <p role="status" className="mt-2 rounded-lg bg-amber-100 px-3 py-2 text-sm font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          No signal. Your files wait here and go when it is back.
        </p>
      )}
      {stats.failed > 0 && (
        <p className="mt-1 text-sm font-medium text-amber-800 dark:text-amber-300">
          {stats.failed} {stats.failed === 1 ? 'file' : 'files'} did not go through.
        </p>
      )}
      {busy && online && (
        <p role="note" className="mt-1 text-sm text-amber-900 dark:text-amber-200">
          Keep this page open and your screen on until it says Done.
        </p>
      )}
      {eta && <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{eta}</p>}
      <p aria-live="polite" className="sr-only">
        {spoken}
      </p>
    </div>
  );
}
