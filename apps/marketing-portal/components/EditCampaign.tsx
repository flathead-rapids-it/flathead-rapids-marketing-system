/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import CropPreview from './CropPreview';
import VariantThumb from './VariantThumb';
import { Alert, input, primary, secondary } from './ui';
import type { Asset, Campaign, Channel, Variant } from '../lib/api';
import { CAPTION_MAX, buildCampaignPatch, editErrorText, editProblem } from '../lib/campaigns';
import { PRESET_LABEL, toRect } from '../lib/crop';
import { FEED_CROP_HINT, STORY_BLOCKED_TEXT, storyBlocked, usableVariants } from '../lib/postImages';

/**
 * Edit a draft: name, caption, channels and post images.
 * Text and channels save with the Save button. Each image is added or removed at once.
 */
export default function EditCampaign({
  campaign,
  variantIds,
  onVariantIds,
  onSaved,
  onCancel,
}: {
  campaign: Campaign;
  variantIds: string[];
  onVariantIds: (ids: string[]) => void;
  onSaved: (c: Campaign) => void;
  onCancel: () => void;
}) {
  const api = useApi();
  const [name, setName] = useState(campaign.name);
  const [caption, setCaption] = useState(campaign.caption ?? '');
  const [targets, setTargets] = useState<Channel[]>(campaign.targets ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [photos, setPhotos] = useState<Asset[] | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [variants, setVariants] = useState<Variant[] | null>(null);

  useEffect(() => {
    if (!adding || photos) return;
    let live = true;
    api
      .assets('media_type=photo&limit=24')
      .then((r) => live && setPhotos(r.data))
      .catch((e) => live && (setPhotos([]), setImageError(editErrorText(e))));
    return () => {
      live = false;
    };
  }, [api, adding, photos]);

  useEffect(() => {
    if (!asset) return;
    setVariants(null);
    api.variants(asset.id).then((r) => setVariants(usableVariants(r.data))).catch((e) => (setVariants([]), setImageError(editErrorText(e))));
  }, [api, asset]);

  const toggleTarget = (c: Channel) => setTargets((t) => (t.includes(c) ? t.filter((x) => x !== c) : [...t, c]));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const problem = editProblem({ name, caption, targets });
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.updateCampaign(campaign.id, buildCampaignPatch({ name, caption, targets })));
    } catch (err) {
      setError(editErrorText(err));
      setBusy(false);
    }
  }

  async function toggleImage(variantId: string) {
    setBusy(true);
    setImageError(null);
    try {
      if (variantIds.includes(variantId)) {
        await api.removeCampaignAsset(campaign.id, variantId);
        onVariantIds(variantIds.filter((v) => v !== variantId));
      } else {
        await api.addCampaignAsset(campaign.id, variantId);
        onVariantIds([...variantIds, variantId]);
      }
    } catch (err) {
      setImageError(editErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="grid max-w-3xl gap-4" aria-label="Edit campaign">
      <h2 className="text-lg font-semibold">Edit draft</h2>
      <label className="grid gap-1 text-sm">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} className={input} required />
      </label>
      <label className="grid gap-1 text-sm">
        Caption
        <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={4} maxLength={CAPTION_MAX} className={`${input} py-2`} />
        <span className="text-xs text-neutral-500">{caption.length} / {CAPTION_MAX}</span>
      </label>
      <fieldset className="grid gap-1 text-sm">
        <legend className="mb-1">Post to</legend>
        {(['facebook', 'instagram'] as Channel[]).map((c) => (
          <label key={c} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={targets.includes(c)} onChange={() => toggleTarget(c)} className="size-5" />
            {c === 'facebook' ? 'Facebook' : 'Instagram'}
          </label>
        ))}
        <p className="text-xs text-neutral-500">Instagram only takes images from 4:5 to 1.91:1. Check your images if you add it.</p>
      </fieldset>

      <fieldset className="grid gap-2 text-sm">
        <legend className="mb-1">Post images ({variantIds.length})</legend>
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {variantIds.map((v) => (
            <li key={v} className="grid gap-1">
              <VariantThumb variantId={v} className="aspect-square w-full rounded-md" />
              <button type="button" disabled={busy} onClick={() => void toggleImage(v)} className={secondary}>Remove</button>
            </li>
          ))}
          {variantIds.length === 0 && <li className="col-span-full text-neutral-500">No post images. Add at least one before you submit.</li>}
        </ul>
        {!adding ? (
          <button type="button" onClick={() => setAdding(true)} className={`${secondary} self-start`}>Add images</button>
        ) : !asset ? (
          <div className="grid gap-2">
            <p className="text-neutral-600 dark:text-neutral-400">Choose a photo, then pick its post images.</p>
            {photos === null && <p aria-live="polite">Loading photos…</p>}
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              {photos?.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => setAsset(a)} className="block min-h-11 w-full overflow-hidden rounded-md border border-neutral-200 dark:border-neutral-800">
                    {a.view_url ? <img src={a.view_url} alt={a.title ?? a.original_name} loading="lazy" className="aspect-square w-full object-cover" /> : <span className="grid aspect-square place-items-center p-1 text-center text-xs">No preview</span>}
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => setAdding(false)} className="min-h-11 self-start px-3 font-medium underline">Done adding</button>
          </div>
        ) : (
          <div className="grid gap-2">
            <button type="button" onClick={() => setAsset(null)} className="min-h-11 self-start font-medium underline">← Other photos</button>
            {variants === null && <p aria-live="polite">Loading…</p>}
            {variants?.length === 0 && <p>This photo has no post images yet. Create them from New campaign.</p>}
            {variants?.length ? <p className="text-sm text-neutral-600 dark:text-neutral-400">{FEED_CROP_HINT}</p> : null}
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {variants?.map((v) => (
                <li key={v.id}>
                  <label className="grid cursor-pointer gap-1">
                    {asset.view_url && <CropPreview url={asset.view_url} rect={toRect(v)} alt={PRESET_LABEL[v.preset]} className="w-full rounded-md" />}
                    <span className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" checked={variantIds.includes(v.id)} disabled={busy || (storyBlocked(v.preset, targets) && !variantIds.includes(v.id))} onChange={() => void toggleImage(v.id)} className="size-5" />
                      {PRESET_LABEL[v.preset]}
                    </span>
                    {storyBlocked(v.preset, targets) && <span className="text-xs text-neutral-600 dark:text-neutral-400">{STORY_BLOCKED_TEXT}</span>}
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}
        {imageError && <Alert>{imageError}</Alert>}
      </fieldset>

      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={primary}>{busy ? 'Saving…' : 'Save changes'}</button>
        <button type="button" onClick={onCancel} className="min-h-11 px-3 font-medium underline">Cancel</button>
      </div>
    </form>
  );
}
