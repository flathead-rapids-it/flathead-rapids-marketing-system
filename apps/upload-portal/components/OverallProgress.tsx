'use client';

import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../lib/files';
import type { Stats } from './useUploads';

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
  const pct = stats.totalBytes ? Math.min(100, Math.round((stats.sentBytes / stats.totalBytes) * 100)) : 0;
  const line = `${stats.done} of ${stats.total} files, ${formatBytes(stats.sentBytes)} of ${formatBytes(stats.totalBytes)}`;
  const eta = busy ? `${stats.timeLeft}${stats.speed ? ` · ${stats.speed}` : ''}` : '';
  const spoken = useCalmText(`${line}. ${busy ? stats.timeLeft : 'Done.'}`);

  return (
    <div className="sticky top-0 z-10 -mx-4 border-b border-neutral-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/95">
      <p className="text-base font-semibold">{line}</p>
      <div
        role="progressbar"
        aria-label="Overall upload progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="mt-2 h-3 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
      >
        <div className="h-full bg-brand transition-[width] motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </div>
      {eta && <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{eta}</p>}
      <p aria-live="polite" className="sr-only">
        {spoken}
      </p>
    </div>
  );
}
