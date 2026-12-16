'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import Media from './Media';
import Wait from './Wait';
import DensityToggle from './DensityToggle';
import { useReelDensity } from './useReelDensity';
import { BusyButton } from './ui';
import { ApiError, type Asset } from '../lib/api';
import { NO_FILTERS, appendUnique, gridUrl, toQuery } from '../lib/library';
import { MAX_PHOTOS, MIN_PHOTOS } from '../lib/reels';
import { pickedCounter } from '../lib/picked-photos';
import { REEL_GRID } from '../lib/reel-pick-flow';

/**
 * Library grid for the Reel builder. Photos: tap to add or remove (up to 12, in tap order).
 * Video: tap one. Only approved photos get post images later; a refusal shows when you continue.
 */
export default function ReelMediaPicker({ mode, selected, onChange }: { mode: 'photo' | 'video'; selected: Asset[]; onChange: (next: Asset[]) => void }) {
  const api = useApi();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const [density, setDensity] = useReelDensity();
  const filters = { ...NO_FILTERS, mediaType: mode };

  const first = useCallback(async () => {
    const mine = ++run.current;
    setLoading(true);
    setError(null);
    try {
      const r = await api.assets(toQuery({ ...NO_FILTERS, mediaType: mode }));
      if (mine !== run.current) return;
      setAssets(r.data);
      setCursor(r.next_cursor ?? null);
    } catch (e) {
      if (mine === run.current) setError(e instanceof ApiError ? e.message : 'Could not load the library.');
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, [api, mode]);
  useEffect(() => void first(), [first]);

  async function loadMore() {
    if (!cursor || more) return;
    setMore(true);
    try {
      const r = await api.assets(toQuery(filters, cursor));
      setAssets((have) => appendUnique(have, r.data));
      setCursor(r.next_cursor ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load more.');
    } finally {
      setMore(false);
    }
  }

  const order = (id: string) => selected.findIndex((s) => s.id === id);

  function tap(a: Asset) {
    const i = order(a.id);
    if (mode === 'video') return onChange(i >= 0 ? [] : [a]);
    if (i >= 0) return onChange(selected.filter((s) => s.id !== a.id));
    if (selected.length >= MAX_PHOTOS) return;
    onChange([...selected, a]);
  }

  return (
    <section aria-label={mode === 'photo' ? 'Pick photos' : 'Pick a video'} className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" aria-live="polite" className="text-sm text-neutral-700 dark:text-neutral-300">{mode === 'photo' ? pickedCounter(selected.length, MIN_PHOTOS) : selected.length ? 'Video picked.' : 'Pick one video.'}</p>
        <DensityToggle value={density} onChange={setDensity} />
      </div>
      {mode === 'photo' && selected.length > 0 && (
        // The tray: what is picked so far, in order. A tap on a tile takes it out. Reordering happens on the Review screen.
        <ol aria-label="Picked photos" className="flex gap-1 overflow-x-auto pb-1">
          {selected.map((a, i) => (
            <li key={a.id} className="shrink-0">
              <button type="button" aria-label={`Remove ${a.title ?? a.original_name}, number ${i + 1}`} onClick={() => tap(a)} className="relative block h-16 w-12 overflow-hidden rounded-md">
                <Media url={gridUrl(a)} mime={a.mime_type} alt="" thumb className="h-16 w-12" />
                <span className="absolute top-0.5 left-0.5 flex size-5 items-center justify-center rounded-full bg-brand text-xs font-semibold text-white">{i + 1}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {/* Load more shows its wait inside the button, so the page stays where the person is. */}
      <Wait active={loading} message="Loading the Library" usually="This takes a few seconds." error={error} onRetry={() => (assets.length ? void loadMore() : void first())} scroll={!more && assets.length === 0} />
      <ul className={`grid gap-2 ${REEL_GRID[density]}`}>
        {assets.map((a) => {
          const i = order(a.id);
          const on = i >= 0;
          return (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => tap(a)}
                aria-pressed={on}
                aria-label={`${a.title ?? a.original_name}${on ? (mode === 'photo' ? `, number ${i + 1}` : ', picked') : ''}`}
                className={`relative block min-h-11 w-full overflow-hidden rounded-lg border-2 text-left ${on ? 'border-brand' : 'border-transparent'}`}
              >
                <Media url={mode === 'video' ? a.poster_url ?? null : gridUrl(a)} mime={mode === 'video' ? 'image/jpeg' : a.mime_type} alt="" thumb className="aspect-[3/4] w-full" />
                {mode === 'video' && !a.poster_url && <span className="absolute inset-0 flex items-center justify-center bg-neutral-900 text-3xl text-white">▶</span>}
                {on && <span className="absolute top-1 left-1 flex size-6 items-center justify-center rounded-full bg-brand text-xs font-semibold text-white">{mode === 'photo' ? i + 1 : '✓'}</span>}
                <span className="block truncate p-0.5 text-xs">{a.title ?? a.original_name}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {cursor && (
        <BusyButton variant="secondary" busy={more} busyLabel="Loading…" onClick={() => void loadMore()} className="justify-self-center px-6">
          Load more
        </BusyButton>
      )}
      {!loading && !error && assets.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">Nothing here.</p>}
    </section>
  );
}
