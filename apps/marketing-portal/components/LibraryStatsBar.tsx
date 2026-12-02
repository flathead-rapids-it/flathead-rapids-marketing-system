'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import type { LibraryStats } from '../lib/api';
import { statsCells } from '../lib/library';

/**
 * Library totals above the grid. The cells are always drawn (dashes until the numbers arrive
 * or if the call fails), so the page never jumps. A failure is quiet: the grid still works.
 */
export default function LibraryStatsBar({ admin, refreshKey }: { admin: boolean; refreshKey: number }) {
  const api = useApi();
  const [stats, setStats] = useState<LibraryStats | null>(null);

  // refreshKey changes when a page of photos loads or a photo is hidden, so the numbers follow.
  useEffect(() => {
    let live = true;
    api
      .libraryStats()
      .then((s) => live && setStats(s))
      .catch(() => live && setStats(null));
    return () => {
      live = false;
    };
  }, [api, refreshKey]);

  const cells = statsCells(stats, admin);
  return (
    <dl aria-label="Library totals" className={`mb-3 grid gap-2 ${cells.length === 5 ? 'grid-cols-3 sm:grid-cols-5' : 'grid-cols-2 sm:grid-cols-4'}`}>
      {cells.map((c) => (
        <div key={c.label} className="min-w-0 rounded-md border border-neutral-200 px-2 py-1.5 dark:border-neutral-800">
          <dt className="truncate text-xs text-neutral-600 dark:text-neutral-400">{c.label}</dt>
          <dd className="text-lg font-semibold tabular-nums">{c.value}</dd>
        </div>
      ))}
    </dl>
  );
}
