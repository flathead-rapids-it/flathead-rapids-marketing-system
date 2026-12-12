/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useState } from 'react';
import Wait from './Wait';
import { useApi } from './Shell';
import VariantThumb from './VariantThumb';
import { Alert, msg } from './ui';
import type { Asset, Variant } from '../lib/api';
import { PRESET_LABEL } from '../lib/crop';
import { usableVariants } from '../lib/postImages';
import { postErrorText } from '../lib/campaignPosts';

/** Pick the one photo of an image post: choose a photo, then one of its post images. Tap a post image to use it. */
export default function PostPhoto({ campaignId, postId, replace, onChosen }: { campaignId: string; postId: string; /** The photo now in the post. An image post holds one, so it is taken out first. */ replace?: string; onChosen: (variantId: string) => void }) {
  const api = useApi();
  const [photos, setPhotos] = useState<Asset[] | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.assets('media_type=photo&limit=24').then((r) => live && setPhotos(r.data)).catch((e) => live && (setPhotos([]), setError(msg(e, 'Could not load photos.'))));
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => {
    if (!asset) return;
    let live = true;
    setVariants(null);
    api.variants(asset.id).then((r) => live && setVariants(usableVariants(r.data))).catch((e) => live && (setVariants([]), setError(msg(e, 'Could not load post images.'))));
    return () => {
      live = false;
    };
  }, [api, asset]);

  async function choose(v: Variant) {
    setBusy(true);
    setError(null);
    try {
      if (replace && replace !== v.id) await api.removePostAsset(campaignId, postId, replace);
      await api.setPostAsset(campaignId, postId, v.id);
      onChosen(v.id);
    } catch (e) {
      setError(postErrorText(e, 'Could not use that image.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2 text-sm">
      {!asset ? (
        <>
          {photos === null && <p aria-live="polite">Loading photos…</p>}
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
            {photos?.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => setAsset(a)} className="block min-h-11 w-full overflow-hidden rounded-md border border-neutral-200 dark:border-neutral-800">
                  {a.thumb_url || a.view_url ? <img src={(a.thumb_url ?? a.view_url)!} alt={a.title ?? a.original_name} loading="lazy" className="aspect-square w-full object-cover" /> : <span className="block p-4">No preview</span>}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="grid gap-2">
          <button type="button" onClick={() => setAsset(null)} className="min-h-11 self-start font-medium underline">← Other photos</button>
          {variants === null && <Wait active message="Loading the photo" scroll={false} />}
          {variants?.length === 0 && <p>This photo has no post images yet. Make them from a new campaign or the Library first.</p>}
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {variants?.map((v) => (
              <li key={v.id}>
                <button type="button" disabled={busy} onClick={() => void choose(v)} className="grid min-h-11 w-full gap-1 rounded-md border border-neutral-200 p-1 text-left disabled:opacity-50 dark:border-neutral-800">
                  <VariantThumb variantId={v.id} className="aspect-square w-full rounded" />
                  <span>{PRESET_LABEL[v.preset]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
