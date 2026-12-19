'use client';

import { useEffect, useState } from 'react';

/**
 * Grey placeholder bars for a whole panel or list that is loading. Shown only after `delay` ms so a fast load never flashes.
 * The pulse stops when the person prefers less motion. `label` is read out once; the bars are hidden from screen readers.
 * <Skeleton label="Loading the objective" rows={4} />
 */
export default function Skeleton({ label, rows = 3, card = false, delay = 300, className = '' }: { label: string; rows?: number; card?: boolean; delay?: number; className?: string }) {
  const [show, setShow] = useState(delay <= 0);
  useEffect(() => {
    if (delay <= 0) return;
    const t = setTimeout(() => setShow(true), delay);
    return () => clearTimeout(t);
  }, [delay]);
  return (
    <div role="status" aria-busy="true" aria-live="polite" className={`min-h-24 ${className}`}>
      <span className="sr-only">{label}</span>
      {show && (
        <div aria-hidden className="grid gap-2 motion-safe:animate-pulse">
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className={`rounded-lg bg-neutral-200 dark:bg-neutral-800 ${card ? 'h-16' : i === 0 ? 'h-6 w-2/3' : 'h-4'} ${!card && i > 0 && i === rows - 1 ? 'w-1/2' : ''}`} />
          ))}
        </div>
      )}
    </div>
  );
}
