'use client';

import { useEffect, useRef } from 'react';
import DensityToggle from './DensityToggle';
import IdChip from './IdChip';
import Media from './Media';
import { useReelDensity } from './useReelDensity';
import { secondary } from './ui';
import type { Asset } from '../lib/api';
import { gridUrl } from '../lib/library';
import { moveItem, pickedCounter } from '../lib/picked-photos';
import { REEL_GRID } from '../lib/reel-pick-flow';
import { MIN_PHOTOS } from '../lib/reels';
import { REVEAL_MARGIN } from '../lib/scroll';

/** DOM id of the review heading. */
export const PICKED_STRIP_ID = 'reel-picked-strip';

/**
 * The Review screen: the picked photos in Reel order as small tiles. Each has Move earlier, Move later and Remove
 * (44 px, no dragging needed). Above them: how many are picked, Add more, Pick for me again and Clear.
 */
export default function ReelPickedStrip({ selected, onChange, onAddMore, onPickAgain, replaced, onUndo }: {
  selected: Asset[];
  onChange: (next: Asset[]) => void;
  onAddMore?: () => void;
  onPickAgain?: () => void;
  /** How many hand picks the last "Use" replaced, with an Undo for it. */
  replaced?: number;
  onUndo?: () => void;
}) {
  const [density, setDensity] = useReelDensity();
  // After Remove, focus moves to the Remove button now at that place, so a keyboard user keeps their spot.
  const focusAt = useRef<number | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (focusAt.current == null) return;
    const i = Math.min(focusAt.current, selected.length - 1);
    focusAt.current = null;
    listRef.current?.querySelector<HTMLButtonElement>(`[data-remove="${i}"]`)?.focus();
  }, [selected]);
  return (
    <section aria-labelledby={PICKED_STRIP_ID} className={`grid gap-3 ${REVEAL_MARGIN}`}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <h2 id={PICKED_STRIP_ID} tabIndex={-1} className="text-base font-semibold">Your photos, in order</h2>
        <div className="flex flex-wrap gap-2">
          {onAddMore && <button type="button" onClick={onAddMore} className={`${secondary} text-sm`}>Add more</button>}
          {onPickAgain && <button type="button" onClick={onPickAgain} className={`${secondary} text-sm`}>Pick for me again</button>}
          <button type="button" disabled={selected.length === 0} onClick={() => onChange([])} className={`${secondary} text-sm`}>Clear</button>
          <DensityToggle value={density} onChange={setDensity} />
        </div>
      </div>
      <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{pickedCounter(selected.length, MIN_PHOTOS)} Move a photo with the arrows, or remove it.</p>
      {!!replaced && onUndo && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          This set replaced the {replaced} {replaced === 1 ? 'photo' : 'photos'} you had.
          <button type="button" className={`${secondary} text-sm`} onClick={onUndo}>Undo</button>
        </p>
      )}
      {selected.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">No photos yet. Use Add more or Pick for me again.</p>
      ) : (
        <ol ref={listRef} className={`grid gap-2 ${REEL_GRID[density]}`}>
          {selected.map((a, i) => {
            const name = a.title ?? a.original_name;
            return (
              <li key={a.id} className="grid content-start gap-1">
                <div className="relative">
                  <Media url={gridUrl(a)} mime={a.mime_type} alt="" thumb className="aspect-[3/4] w-full" />
                  <button type="button" data-remove={i} aria-label={`Remove ${name}`} onClick={() => { focusAt.current = i; onChange(selected.filter((x) => x.id !== a.id)); }} className="absolute top-0 right-0 flex size-11 items-center justify-center" >
                    <span aria-hidden className="flex size-7 items-center justify-center rounded-full bg-black/70 text-sm text-white">✕</span>
                  </button>
                  <span className="absolute top-1 left-1 flex size-7 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white">{i + 1}</span>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button type="button" disabled={i === 0} aria-label={`Move ${name} earlier`} onClick={() => onChange(moveItem(selected, i, -1))} className={`${secondary} !px-0`}>←</button>
                  <button type="button" disabled={i === selected.length - 1} aria-label={`Move ${name} later`} onClick={() => onChange(moveItem(selected, i, 1))} className={`${secondary} !px-0`}>→</button>
                </div>
                <IdChip id={a.id} label="Photo ID" length={4} className="[&_button]:w-full [&_button]:justify-center [&_button]:px-1" />
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
