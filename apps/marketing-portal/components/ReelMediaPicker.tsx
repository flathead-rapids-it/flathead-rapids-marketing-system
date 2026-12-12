'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import Media from './Media';
import Wait from './Wait';
import ReelPickedStrip from './ReelPickedStrip';
import { BusyButton } from './ui';
import { ApiError, type Asset } from '../lib/api';
import { NO_FILTERS, appendUnique, gridUrl, toQuery } from '../lib/library';
import { MAX_PHOTOS } from '../lib/reels';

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
      {mode === 'photo' ? (
        <ReelPickedStrip selected={selected} onChange={onChange} />
      ) : (
        <p aria-live="polite" className="text-sm text-neutral-600 dark:text-neutral-400">{selected.length ? 'Video picked.' : 'Pick one video.'}</p>
      )}
      {/* Load more shows its wait inside the button, so the page stays where the person is. */}
      <Wait active={loading} message="Loading the Library" usually="This takes a few seconds." error={error} onRetry={() => (assets.length ? void loadMore() : void first())} scroll={!more && assets.length === 0} />
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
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
                {on && <span className="absolute top-1 left-1 flex size-7 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white">{mode === 'photo' ? i + 1 : '✓'}</span>}
                <span className="block truncate p-1 text-xs">{a.title ?? a.original_name}</span>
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
