'use client';

import { useEffect, useRef, useState } from 'react';
import Media from './Media';
import DensityToggle from './DensityToggle';
import { DEFAULT_DENSITY, densityFromSearch, gridClass, readDensity, writeDensity, type Density } from '../lib/density';
import { useLibraryContext } from './LibraryContext';
import { useRoles } from './objective/useObjApi';
import { VIEW_ONLY_LINE } from '../lib/post-screen';
import { gridUrl } from '../lib/library';
import { addable, rangeIds } from '../lib/selection';
import type { Asset } from '../lib/api';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** A press that lasts this long on a phone starts selecting. */
const LONG_PRESS_MS = 500;
/** Moving more than this many pixels while pressing is a scroll, not a press. */
const MOVE_PX = 10;

/**
 * The photo grid: two columns on a phone, up to five on a wide screen. A tap opens the photo.
 * "Select" turns on selection mode: a tap picks a photo, shift-click picks a range, a long press on a phone starts it.
 * The selection lives in LibraryContext. The bar that acts on it is BulkBar.
 */
export default function LibraryGrid({ assets, dateBy, hiddenView, onOpen }: { assets: Asset[]; dateBy: 'taken' | 'added'; hiddenView: boolean; onOpen: (a: Asset, opener: HTMLElement) => void }) {
  const { selecting, selected, setSelecting, toggle } = useLibraryContext();
  const { canWrite } = useRoles();
  const last = useRef<string | null>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const swallow = useRef(false);
  const [density, setDensity] = useState<Density>(DEFAULT_DENSITY);
  const compact = density === 'compact';

  // Read after mount so the static page and the first render match. A ?density= link wins over the stored choice.
  useEffect(() => {
    setDensity(densityFromSearch(window.location.search) ?? readDensity());
  }, []);

  function chooseDensity(d: Density) {
    setDensity(d);
    writeDensity(d);
  }

  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  function pick(a: Asset, shift: boolean) {
    if (shift && last.current) {
      const { add } = addable(selected, rangeIds(assets.map((x) => x.id), last.current, a.id));
      add.forEach(toggle);
    } else {
      toggle(a.id);
    }
    last.current = a.id;
  }

  return (
    <>
      {assets.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
          <DensityToggle value={density} onChange={chooseDensity} />
          {!hiddenView && !canWrite && <span className="mr-auto text-sm text-neutral-600 dark:text-neutral-400">{VIEW_ONLY_LINE}</span>}
          {!hiddenView && canWrite && (
          <button type="button" aria-pressed={selecting} onClick={() => setSelecting(!selecting)} className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
            {selecting ? 'Done selecting' : 'Select'}
          </button>
          )}
        </div>
      )}
      <ul className={`grid ${compact ? 'gap-2' : 'gap-3'} ${gridClass(density)} ${selecting ? 'pb-72 md:pb-44' : ''}`}>
        {assets.map((a) => {
          const on = selected.has(a.id);
          return (
            <li key={a.id} className="relative min-w-0">
              <button
                type="button"
                aria-pressed={selecting ? on : undefined}
                onClick={(e) => {
                  if (swallow.current) {
                    swallow.current = false;
                    return;
                  }
                  if (selecting) pick(a, e.shiftKey);
                  else onOpen(a, e.currentTarget);
                }}
                onPointerDown={(e) => {
                  if (hiddenView || !canWrite || selecting || e.pointerType === 'mouse') return;
                  cancelPress();
                  press.current = {
                    x: e.clientX,
                    y: e.clientY,
                    timer: setTimeout(() => {
                      press.current = null;
                      swallow.current = true;
                      setSelecting(true);
                      pick(a, false);
                    }, LONG_PRESS_MS),
                  };
                }}
                onPointerMove={(e) => {
                  const p = press.current;
                  if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > MOVE_PX) cancelPress();
                }}
                onPointerUp={() => {
                  cancelPress();
                  // The click that follows a long press is swallowed. If none follows, do not swallow the next tap.
                  if (swallow.current) setTimeout(() => (swallow.current = false), 400);
                }}
                onPointerCancel={cancelPress}
                onContextMenu={(e) => (selecting || swallow.current) && e.preventDefault()}
                className={`block w-full select-none overflow-hidden rounded-lg border text-left [-webkit-touch-callout:none] ${on ? 'border-brand ring-4 ring-brand' : 'border-neutral-200 dark:border-neutral-800'}`}
              >
                <Media url={gridUrl(a)} mime={a.mime_type} alt={a.title ?? a.original_name} thumb className="aspect-[4/3] w-full" />
                <span className={`block ${compact ? 'p-1 text-xs' : 'p-2 text-sm'}`}>
                  <span className="block truncate">{a.title ?? a.original_name}</span>
                  <span className={`truncate text-xs text-neutral-500 ${compact ? 'hidden' : 'block'}`}>
                    {dateBy === 'taken' ? `Taken ${a.captured_at ? day(a.captured_at) : 'unknown'}` : `Uploaded ${day(a.created_at)}`} · {a.tags.slice(0, 3).join(', ')}
                  </span>
                </span>
                {(a.dup_copies ?? 0) > 0 && (
                  <span className="absolute right-2 top-2 rounded bg-black/70 px-2 py-0.5 text-xs font-medium text-white">
                    {a.dup_copies === 1 ? '1 duplicate' : `${a.dup_copies} duplicates`}
                  </span>
                )}
                {a.dup_state === 'hidden' && (
                  <span className="absolute right-2 top-2 rounded bg-amber-700 px-2 py-0.5 text-xs font-medium text-white">Hidden copy</span>
                )}
                {selecting && (
                  <span aria-hidden="true" className={`absolute left-2 top-2 flex size-8 items-center justify-center rounded-full border-2 text-lg font-bold ${on ? 'border-brand bg-brand text-white' : 'border-white bg-black/40 text-transparent'}`}>
                    ✓
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
