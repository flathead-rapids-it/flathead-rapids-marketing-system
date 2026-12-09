'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useShortcuts } from './LibraryContext';
import { ApiError, type Asset, type AssetPatch, type createApi } from '../lib/api';
import type { ShortcutHandlers } from '../lib/shortcuts';

type Api = ReturnType<typeof createApi>;
type Flag = 'pick' | 'reject' | null;

/**
 * Star rating (0 to 5) and Pick / Reject. Tap the same star again to clear it. Saves at once and puts the old
 * value back if the save fails. While it is on screen the keys 1 to 5, 0, P, X and U work (shortcut registry in U1).
 */
export default function RatingFlag({ asset, api, onSaved }: { asset: Asset; api: Api; onSaved: (patch: Partial<Asset>) => void }) {
  const [rating, setRating] = useState(asset.rating ?? 0);
  const [flag, setFlag] = useState<Flag>(asset.flag ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRating(asset.rating ?? 0);
    setFlag(asset.flag ?? null);
  }, [asset.rating, asset.flag]);

  const save = useCallback(
    async (patch: AssetPatch) => {
      const before = { rating, flag };
      if (patch.rating !== undefined) setRating(patch.rating);
      if (patch.flag !== undefined) setFlag(patch.flag);
      setBusy(true);
      setError(null);
      try {
        const res = await api.patchAsset(asset.id, patch);
        onSaved({ rating: res.rating, flag: res.flag, updated_at: res.updated_at });
      } catch (e) {
        setRating(before.rating);
        setFlag(before.flag);
        setError(e instanceof ApiError ? e.message : 'Could not save.');
      } finally {
        setBusy(false);
      }
    },
    [api, asset.id, rating, flag, onSaved]
  );

  const handlers = useMemo<ShortcutHandlers>(
    () => ({
      rate: (a) => !busy && a.value !== rating && void save({ rating: a.value }),
      flag: (a) => !busy && a.value !== flag && void save({ flag: a.value }),
    }),
    [busy, rating, flag, save]
  );
  useShortcuts(handlers);

  const flagBtn = (value: 'pick' | 'reject', label: string) => (
    <button
      type="button"
      disabled={busy}
      aria-pressed={flag === value}
      onClick={() => void save({ flag: flag === value ? null : value })}
      className={`min-h-11 rounded-lg border px-4 font-medium disabled:opacity-60 ${flag === value ? (value === 'pick' ? 'border-green-700 bg-green-50 text-green-900 dark:bg-green-950 dark:text-green-100' : 'border-red-700 bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100') : 'border-neutral-300 dark:border-neutral-700'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-medium">Rating and flag</h3>
      <div role="group" aria-label="Rating" className="flex flex-wrap items-center gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            disabled={busy}
            aria-pressed={rating === n}
            aria-label={`${n} star${n === 1 ? '' : 's'}${rating === n ? ', tap to clear' : ''}`}
            onClick={() => void save({ rating: rating === n ? 0 : n })}
            className="min-h-11 min-w-11 text-2xl leading-none disabled:opacity-60"
          >
            <span aria-hidden="true" className={n <= rating ? 'text-amber-500' : 'text-neutral-400'}>
              {n <= rating ? '★' : '☆'}
            </span>
          </button>
        ))}
        <span className="ml-1 text-sm text-neutral-600 dark:text-neutral-400">{rating ? `${rating} of 5` : 'Not rated'}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {flagBtn('pick', 'Pick')}
        {flagBtn('reject', 'Reject')}
      </div>
      {error && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}
    </div>
  );
}
