'use client';

import { SORT_CHOICES, SORT_LABELS, type LibraryFilters, type SortChoice } from '../lib/library';
import type { LibraryFacets } from '../lib/api';

/**
 * Sort choice and direction. Name and rating are offered only when the API says every photo has a value
 * for them (sorts_ready). The sort in use always stays in the list, so the box never shows a blank.
 */
export default function LibrarySort({ filters, ready, onChange }: { filters: LibraryFilters; ready: LibraryFacets['sorts_ready'] | null; onChange: (patch: Partial<LibraryFilters>) => void }) {
  const offered = SORT_CHOICES.filter((s) => (s === 'name' ? ready?.name !== false : s === 'rating' ? ready?.rating !== false : true) || s === filters.sort);
  return (
    <div className="flex items-center gap-2">
      <label className="sr-only" htmlFor="library-sort">Sort by</label>
      <select id="library-sort" value={filters.sort} onChange={(e) => onChange({ sort: e.target.value as SortChoice })} className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
        {offered.map((s) => (
          <option key={s} value={s}>
            Sort: {SORT_LABELS[s]}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => onChange({ dir: filters.dir === 'desc' ? 'asc' : 'desc' })}
        aria-label={filters.dir === 'desc' ? 'Newest or largest first. Tap to reverse.' : 'Oldest or smallest first. Tap to reverse.'}
        className="min-h-11 min-w-11 rounded-md border border-neutral-300 px-3 dark:border-neutral-700"
      >
        <span aria-hidden="true">{filters.dir === 'desc' ? '↓' : '↑'}</span>
      </button>
    </div>
  );
}
