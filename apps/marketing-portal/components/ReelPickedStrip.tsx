'use client';

import Media from './Media';
import { secondary } from './ui';
import type { Asset } from '../lib/api';
import { gridUrl } from '../lib/library';
import { moveItem, pickedCounter } from '../lib/picked-photos';
import { MIN_PHOTOS } from '../lib/reels';
import { REVEAL_MARGIN } from '../lib/scroll';

/** DOM id of the strip heading. "Use these photos" scrolls here (see ReelSuggest). */
export const PICKED_STRIP_ID = 'reel-picked-strip';

/**
 * The photos picked so far, in Reel order, with Move earlier, Move later and Remove on each (44 px, no dragging needed),
 * and a Clear button. One status line says how many are picked and what the limit is.
 */
export default function ReelPickedStrip({ selected, onChange }: { selected: Asset[]; onChange: (next: Asset[]) => void }) {
  return (
    <section aria-labelledby={PICKED_STRIP_ID} className={`grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700 ${REVEAL_MARGIN}`}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <h3 id={PICKED_STRIP_ID} tabIndex={-1} className="text-sm font-semibold">Your photos, in order</h3>
        <button type="button" disabled={selected.length === 0} onClick={() => onChange([])} className={`${secondary} text-sm`}>Clear</button>
      </div>
      <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{pickedCounter(selected.length, MIN_PHOTOS)}</p>
      {selected.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">Tap photos below, or use Suggest photos above.</p>
      ) : (
        <ol className="flex gap-2 overflow-x-auto pb-1">
          {selected.map((a, i) => {
            const name = a.title ?? a.original_name;
            return (
              <li key={a.id} className="grid w-28 shrink-0 content-start gap-1">
                <div className="relative">
                  <Media url={gridUrl(a)} mime={a.mime_type} alt="" thumb className="aspect-[3/4] w-full" />
                  <span className="absolute top-1 left-1 flex size-7 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white">{i + 1}</span>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button type="button" disabled={i === 0} aria-label={`Move ${name} earlier`} onClick={() => onChange(moveItem(selected, i, -1))} className={`${secondary} !px-0`}>←</button>
                  <button type="button" disabled={i === selected.length - 1} aria-label={`Move ${name} later`} onClick={() => onChange(moveItem(selected, i, 1))} className={`${secondary} !px-0`}>→</button>
                </div>
                <button type="button" aria-label={`Remove ${name}`} onClick={() => onChange(selected.filter((s) => s.id !== a.id))} className={`${secondary} text-sm`}>Remove</button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
