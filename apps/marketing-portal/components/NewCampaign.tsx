/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import CropPreview from './CropPreview';
import { Alert, input, msg, primary } from './ui';
import type { Asset, Campaign, Channel, Variant } from '../lib/api';
import { CAPTION_MAX, buildCampaignInput, createProblem } from '../lib/campaigns';
import { PRESET_LABEL, toRect } from '../lib/crop';

type Picked = { variant: Variant; asset: Asset };

/** Name, caption, channels and post images. Saves a draft; submitting is a separate step. */
export default function NewCampaign({ onCreated, onCancel }: { onCreated: (c: Campaign, warning?: string) => void; onCancel: () => void }) {
  const api = useApi();
  const [name, setName] = useState('');
  const [caption, setCaption] = useState('');
  const [targets, setTargets] = useState<Channel[]>([]);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [photos, setPhotos] = useState<Asset[] | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.assets('media_type=photo&limit=24').then((r) => setPhotos(r.data)).catch((e) => (setPhotos([]), setError(msg(e, 'Could not load photos.'))));
  }, [api]);

  useEffect(() => {
    if (!asset) return;
    setVariants(null);
    api.variants(asset.id).then((r) => setVariants(r.data.filter((v) => v.status === 'complete'))).catch((e) => (setVariants([]), setError(msg(e, 'Could not load post images.'))));
  }, [api, asset]);

  const toggleTarget = (c: Channel) => setTargets((t) => (t.includes(c) ? t.filter((x) => x !== c) : [...t, c]));
  const isPicked = (id: string) => picked.some((p) => p.variant.id === id);
  const togglePick = (p: Picked) => setPicked((l) => (isPicked(p.variant.id) ? l.filter((x) => x.variant.id !== p.variant.id) : [...l, p]));

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const problem = createProblem({ name, caption, targets, variantCount: picked.length });
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    let campaign: Campaign;
    try {
      campaign = await api.createCampaign(buildCampaignInput({ name, caption, targets }));
    } catch (err) {
      setBusy(false);
      return setError(msg(err, 'Could not create the campaign.'));
    }
    // The draft exists now. If an image is refused (for example by consent rules), keep the draft and say so.
    const failed: string[] = [];
    for (const p of picked) {
      try {
        await api.addCampaignAsset(campaign.id, p.variant.id);
      } catch (err) {
        failed.push(`${PRESET_LABEL[p.variant.preset]}: ${msg(err, 'not added')}`);
      }
    }
    setBusy(false);
    onCreated(campaign, failed.length ? `Draft saved, but some images were not added. ${failed.join(' ')}` : undefined);
  }

  return (
    <form onSubmit={create} className="grid max-w-3xl gap-4" aria-label="New campaign">
      <h2 className="text-lg font-semibold">New campaign</h2>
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
      </fieldset>

      <fieldset className="grid gap-2 text-sm">
        <legend className="mb-1">Post images ({picked.length} picked)</legend>
        {!asset ? (
          <>
            <p className="text-neutral-600 dark:text-neutral-400">Choose a photo, then pick its post images. Make them first in the Library.</p>
            {photos === null && <p aria-live="polite">Loading photos…</p>}
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              {photos?.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => setAsset(a)} className="block w-full overflow-hidden rounded-md border border-neutral-200 dark:border-neutral-800">
                    {a.view_url ? <img src={a.view_url} alt={a.title ?? a.original_name} loading="lazy" className="aspect-square w-full object-cover" /> : <span className="block p-4">No preview</span>}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="grid gap-2">
            <button type="button" onClick={() => setAsset(null)} className="min-h-11 self-start font-medium underline">← Other photos</button>
            {variants === null && <p aria-live="polite">Loading…</p>}
            {variants?.length === 0 && <p>This photo has no post images yet. Create them in the Library first.</p>}
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {variants?.map((v) => (
                <li key={v.id}>
                  <label className="grid cursor-pointer gap-1">
                    {asset.view_url && <CropPreview url={asset.view_url} rect={toRect(v)} alt={PRESET_LABEL[v.preset]} className="w-full rounded-md" />}
                    <span className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" checked={isPicked(v.id)} onChange={() => togglePick({ variant: v, asset })} className="size-5" />
                      {PRESET_LABEL[v.preset]}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}
      </fieldset>

      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={primary}>{busy ? 'Saving…' : 'Save draft'}</button>
        <button type="button" onClick={onCancel} className="min-h-11 px-3 font-medium underline">Cancel</button>
      </div>
    </form>
  );
}
