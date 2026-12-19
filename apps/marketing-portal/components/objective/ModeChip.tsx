'use client';

import { MODE_LABEL, type PostMode } from '../../lib/campaigns';

const TONE: Record<PostMode, string> = {
  practice: 'bg-neutral-100 text-neutral-900 border-neutral-300 dark:bg-neutral-900 dark:text-neutral-100 dark:border-neutral-700',
  live: 'bg-red-700 text-white border-red-700',
  paused: 'bg-amber-100 text-amber-950 border-amber-400 dark:bg-amber-950 dark:text-amber-100',
  mixed: 'bg-amber-100 text-amber-950 border-amber-400 dark:bg-amber-950 dark:text-amber-100',
};

/** Shows the mode in words, never by colour alone. `band` is the full-width form for a panel. */
export default function ModeChip({ mode, band = false }: { mode: PostMode; band?: boolean }) {
  return (
    <p data-mode={mode} className={`${band ? 'w-full rounded-md px-3 py-2' : 'w-fit rounded-full px-3 py-1'} border text-sm font-semibold ${TONE[mode]}`}>
      {MODE_LABEL[mode]}
    </p>
  );
}
