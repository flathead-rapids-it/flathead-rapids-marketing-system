/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Wait from '../Wait';
import IdChip from '../IdChip';
import LibrarySearch from '../LibrarySearch';
import CropPreview from '../CropPreview';
import { useReveal } from '../useReveal';
import { useApi } from '../Shell';
import { BusyButton, msg, secondary } from '../ui';
import { ApiError, type Asset, type Channel, type Variant } from '../../lib/api';
import { PRESET_LABEL, toRect } from '../../lib/crop';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { addPage, autoCropLine, cropBlockedReason, cropName, createErrorText, photoQuery, photosEmptyText, pickCrop, usableVariants } from '../../lib/postImages';

/** A pick that the parent has not closed after this long gets its button back, so a failed save is not a dead end. */
const PICK_GIVE_UP_MS = 20_000;

/**
 * Choose one photo from the Library for a post, as a full-screen sheet. Search and "Show more" (20 per page).
 * Tapping a photo makes its post images if there are none (up to 30 s) and chooses the right crop for the post's channels.
 * The line under the grid says which crop will be used before the click. Calls onPick with the variant id.
 */
export default function PhotoPicker({ channels, onPick, onCancel }: { channels: Channel[]; onPick: (variantId: string) => void; onCancel: () => void }) {
  const api = useApi();
  const [q, setQ] = useState('');
  const [photos, setPhotos] = useState<Asset[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [asset, setAsset] = useState<Asset | null>(null);
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [making, setMaking] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [crop, setCrop] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const [using, setUsing] = useState(false);
  const legacy = useRef(false);
  const run = useRef(0);
  const prep = useRef(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  const otherRef = useRef<HTMLElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const useTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sheet: focus Close, Escape closes, focus goes back to the opener.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancelRef.current();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (useTimer.current) clearTimeout(useTimer.current);
      opener?.focus?.();
    };
  }, []);

  /** One page. Falls back to the plain list (no search) when the API is older than the portal. */
  const page = useCallback(
    async (cursorIn: string | null) => {
      if (!legacy.current) {
        try {
          return await api.librarySearch(photoQuery(q, cursorIn));
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          legacy.current = true;
        }
      }
      return api.assets(photoQuery('', cursorIn));
    },
    [api, q]
  );

  // First page. The old tiles stay while a new search loads.
  useEffect(() => {
    const mine = ++run.current;
    setError(null);
    setRefreshing(true);
    page(null)
      .then((r) => {
        if (mine !== run.current) return;
        setPhotos(addPage([], r.data));
        setCursor(r.next_cursor ?? null);
      })
      .catch((e) => mine === run.current && setError(msg(e, 'Could not load photos.')))
      .finally(() => mine === run.current && setRefreshing(false));
  }, [page, tries]);

  async function showMore() {
    const mine = run.current;
    setMore({ busy: true, error: null });
    try {
      const r = await page(cursor);
      if (mine !== run.current) return;
      setPhotos((cur) => addPage(cur ?? [], r.data));
      setCursor(r.next_cursor ?? null);
      setMore({ busy: false, error: null });
    } catch (e) {
      if (mine === run.current) setMore({ busy: false, error: msg(e, 'Could not load more photos.') });
    }
  }

  /** Load the photo's post images; make them when there are none. */
  const prepare = useCallback(
    async (a: Asset) => {
      const mine = ++prep.current;
      setVariants(null);
      setPrepError(null);
      setMaking(false);
      setCrop(null);
      setOther(false);
      try {
        let list = usableVariants((await api.variants(a.id)).data);
        if (mine !== prep.current) return;
        if (!list.length) {
          setMaking(true);
          list = usableVariants((await api.autoVariants(a.id)).data);
          if (mine !== prep.current) return;
          if (!list.length) throw new Error('empty');
        }
        setVariants(list);
      } catch (e) {
        if (mine !== prep.current) return;
        setVariants(null);
        setPrepError(e instanceof Error && e.message === 'empty' ? 'No post images were made. Please try again.' : createErrorText(e));
      } finally {
        if (mine === prep.current) setMaking(false);
      }
    },
    [api]
  );

  function choose(a: Asset) {
    if (asset?.id === a.id) return;
    setAsset(a);
    void prepare(a);
  }

  const auto = variants ? pickCrop(variants, channels) : null;
  const chosenVariant = variants?.find((v) => v.id === crop && !cropBlockedReason(v.preset, channels)) ?? auto;
  useReveal(otherRef, other);

  function use() {
    if (!chosenVariant) return;
    setUsing(true);
    if (useTimer.current) clearTimeout(useTimer.current);
    useTimer.current = setTimeout(() => setUsing(false), PICK_GIVE_UP_MS);
    try {
      void Promise.resolve(onPick(chosenVariant.id)).catch(() => setUsing(false));
    } catch {
      setUsing(false);
    }
  }

  const searching = !!q.trim();
  const empty = photos ? photosEmptyText(photos.length, !!cursor, searching) : null;
  const preparing = !!asset && !variants && !prepError;
  const why = !asset ? 'Tap a photo to choose it.' : preparing ? (making ? 'Making post images. This takes up to 30 seconds.' : 'Loading post images…') : null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Choose a photo" className="fixed inset-0 z-[60] flex flex-col bg-white dark:bg-neutral-950">
      <header className="flex items-center justify-between gap-2 border-b border-neutral-200 p-3 dark:border-neutral-800">
        <h2 className="text-lg font-semibold">Choose a photo</h2>
        <button ref={closeRef} type="button" onClick={onCancel} className={`${secondary} px-4`}>Close</button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <LibrarySearch value={q} onSearch={setQ} />
          <p className="text-sm text-neutral-700 dark:text-neutral-300">{autoCropLine(channels)}</p>
          {error && !photos && <Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} />}
          {error && photos && <Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} scroll={false} />}
          {!photos && !error && <Wait active message="Loading photos" usually="This takes a few seconds." scroll={false} />}
          {photos && refreshing && <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">Updating…</p>}
          {empty && <p className="rounded-lg border border-dashed border-neutral-300 p-4 dark:border-neutral-700">{empty}</p>}
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
            {photos?.map((a) => {
              const on = asset?.id === a.id;
              const src = a.thumb_url ?? a.view_url;
              return (
                <li key={a.id} className="grid min-w-0 content-start gap-1">
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => choose(a)}
                    aria-label={`${a.title ?? a.original_name}${on ? ', chosen' : ''}`}
                    className={`relative block min-h-11 w-full overflow-hidden rounded-lg border-2 ${on ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'}`}
                  >
                    {src ? <img src={src} alt="" loading="lazy" className="aspect-square w-full object-cover" /> : <span className="grid aspect-square place-items-center p-1 text-center text-xs">No preview</span>}
                    {on && <span className="absolute left-1 top-1 rounded bg-brand px-2 py-1 text-xs font-semibold text-white">✓ Chosen</span>}
                  </button>
                  <p className="truncate text-xs text-neutral-700 dark:text-neutral-300">{a.title ?? a.original_name}</p>
                  <IdChip id={a.id} label="Photo ID" />
                </li>
              );
            })}
          </ul>
          {more.error && <Wait active={false} message="" error={more.error} onRetry={() => void showMore()} scroll={false} />}
          {cursor && <BusyButton variant="secondary" className="justify-self-start" busy={more.busy} busyLabel="Loading more photos…" onClick={() => void showMore()}>Show more photos</BusyButton>}
          {variants && other && (
            <section ref={otherRef} aria-label="Other crops" className={`grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800 ${REVEAL_MARGIN}`}>
              <h3 className="font-semibold">Other crops</h3>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {variants.map((v) => {
                  const block = cropBlockedReason(v.preset, channels);
                  const on = chosenVariant?.id === v.id;
                  return (
                    <li key={v.id} className="grid content-start gap-1">
                      {asset?.view_url && <CropPreview url={asset.view_url} rect={toRect(v)} alt={PRESET_LABEL[v.preset]} className="w-full rounded-md" />}
                      <button type="button" aria-pressed={on} disabled={!!block} onClick={() => setCrop(v.id)} className={`${secondary} px-2 text-sm disabled:opacity-50 ${on ? 'border-2 border-brand' : ''}`}>{cropName(v.preset)}</button>
                      {block && <span className="text-xs text-neutral-700 dark:text-neutral-300">{block}</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      </div>
      <div className="grid gap-2 border-t border-neutral-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950" data-pick-bar>
        {asset && (
          <p className="truncate text-sm font-medium">{asset.title ?? asset.original_name}</p>
        )}
        {why && (
          <p role="status" className="flex items-center gap-2 text-sm text-neutral-700 dark:text-neutral-300">
            {preparing && <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-neutral-400 border-t-transparent motion-reduce:animate-none" />}
            {why}
          </p>
        )}
        {prepError && asset && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-red-50 p-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
            <span className="min-w-0 flex-1">{prepError}</span>
            <button type="button" onClick={() => void prepare(asset)} className="min-h-11 rounded-lg border border-red-700 px-4 font-semibold">Try again</button>
          </div>
        )}
        {chosenVariant && <p className="text-sm">Will use: <strong>{cropName(chosenVariant.preset)}</strong>{crop && crop === chosenVariant.id ? '' : ' (chosen for you)'}</p>}
        {variants && !chosenVariant && <p role="alert" className="text-sm text-red-800 dark:text-red-300">{cropBlockedReason('story', channels) ?? 'No crop here fits this post.'}</p>}
        <div className="flex flex-wrap gap-2">
          <BusyButton busy={using} busyLabel="Adding…" disabled={!chosenVariant} onClick={use} className="flex-1">Use this photo</BusyButton>
          <button type="button" disabled={!variants} onClick={() => setOther((o) => !o)} aria-expanded={other} className={`${secondary} px-4 disabled:opacity-50`}>{other ? 'Hide other crops' : 'Other crops'}</button>
        </div>
      </div>
    </div>
  );
}
