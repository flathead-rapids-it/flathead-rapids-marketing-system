/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useState } from 'react';
import Wait from '../Wait';
import { useApi } from '../Shell';
import CropPreview from '../CropPreview';
import { Alert, msg, primary } from '../ui';
import type { Asset, Channel, Variant } from '../../lib/api';
import { PRESET_LABEL, toRect } from '../../lib/crop';
import { FEED_CROP_HINT, STORY_BLOCKED_TEXT, createErrorText, eachLimited, storyBlocked, usableVariants } from '../../lib/postImages';

/** Choose one photo from the Library, then one of its post images (a crop). Calls onPick with the variant id. */
export default function PhotoPicker({ channels, onPick, onCancel }: { channels: Channel[]; onPick: (variantId: string) => void; onCancel: () => void }) {
  const api = useApi();
  const [photos, setPhotos] = useState<Asset[] | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.assets('media_type=photo&limit=24').then((r) => {
      if (!live) return;
      setPhotos(r.data);
      void eachLimited(r.data, 4, async (a) => {
        const n = usableVariants((await api.variants(a.id)).data).length;
        if (live) setCounts((c) => ({ ...c, [a.id]: n }));
      });
    }).catch((e) => live && (setPhotos([]), setError(msg(e, 'Could not load photos.'))));
    return () => { live = false; };
  }, [api]);

  useEffect(() => {
    if (!asset) return;
    setVariants(null);
    api.variants(asset.id).then((r) => setVariants(usableVariants(r.data))).catch((e) => (setVariants([]), setError(msg(e, 'Could not load post images.'))));
  }, [api, asset]);

  async function create(a: Asset) {
    setCreating(true);
    setError(null);
    try {
      const list = usableVariants((await api.autoVariants(a.id)).data);
      setVariants(list);
      setCounts((c) => ({ ...c, [a.id]: list.length }));
      if (!list.length) setError('No post images were made. Please try again.');
    } catch (e) {
      setError(createErrorText(e));
    } finally {
      setCreating(false);
    }
  }

  return (
    <section aria-label="Choose a photo" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h4 className="font-semibold">Choose a photo</h4>
      {!asset ? (
        <>
          {photos === null && <p aria-live="polite" className="text-sm">Loading photos…</p>}
          <p className="text-xs text-neutral-600 dark:text-neutral-400">✓ has post images, ! none yet.</p>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {photos?.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => setAsset(a)} className="relative block min-h-11 w-full overflow-hidden rounded-md border border-neutral-200 dark:border-neutral-800">
                  {a.view_url ? <img src={a.view_url} alt={a.title ?? a.original_name} loading="lazy" className="aspect-square w-full object-cover" /> : <span className="grid aspect-square place-items-center p-1 text-center text-xs">No preview</span>}
                  {counts[a.id] !== undefined && (
                    <span role="img" aria-label={counts[a.id] ? 'Has post images' : 'No post images'} className={`absolute bottom-1 left-1 grid size-6 place-items-center rounded-full text-xs font-bold ${counts[a.id] ? 'bg-green-100 text-green-900' : 'bg-amber-100 text-amber-900'}`}>
                      <span aria-hidden>{counts[a.id] ? '✓' : '!'}</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <button type="button" onClick={() => { setAsset(null); setError(null); }} className="min-h-11 self-start font-medium underline">← Other photos</button>
          {variants === null && <Wait active message="Loading the photos" scroll={false} />}
          {variants?.length === 0 && (
            <div className="grid gap-2 rounded-md border border-neutral-200 p-3 text-sm dark:border-neutral-800">
              <p>This photo has no post images yet.</p>
              <button type="button" onClick={() => void create(asset)} disabled={creating} className={`${primary} self-start`}>{creating ? 'Creating… up to 30 seconds' : 'Create post images'}</button>
            </div>
          )}
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {variants?.map((v) => {
              const blocked = storyBlocked(v.preset, channels);
              return (
                <li key={v.id} className="grid gap-1">
                  {asset.view_url && <CropPreview url={asset.view_url} rect={toRect(v)} alt={PRESET_LABEL[v.preset]} className="w-full rounded-md" />}
                  <button type="button" disabled={blocked} onClick={() => onPick(v.id)} className="min-h-11 rounded-lg border border-neutral-300 px-2 text-sm font-medium disabled:opacity-50 dark:border-neutral-700">Use {PRESET_LABEL[v.preset]}</button>
                  {blocked && <span className="text-xs text-neutral-600 dark:text-neutral-400">{STORY_BLOCKED_TEXT}</span>}
                </li>
              );
            })}
          </ul>
          {variants?.length ? <p className="text-sm text-neutral-600 dark:text-neutral-400">{FEED_CROP_HINT}</p> : null}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <button type="button" onClick={onCancel} className="min-h-11 self-start px-1 font-medium underline">Close</button>
    </section>
  );
}
