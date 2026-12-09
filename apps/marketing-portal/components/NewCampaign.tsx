/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import CropPreview from './CropPreview';
import CropEditor from './CropEditor';
import { ReelCard, useRender } from './CampaignReel';
import { Alert, input, msg, primary } from './ui';
import type { Asset, Campaign, Channel, Variant } from '../lib/api';
import { CAPTION_MAX, buildCampaignInput, buildReelCampaignInput, buildReelInput, createProblem, isRenderId, reelCreateProblem } from '../lib/campaigns';
import { PRESET_LABEL, toRect } from '../lib/crop';
import { FEED_CROP_HINT, STORY_BLOCKED_TEXT, createErrorText, eachLimited, storyBlocked, usableVariants } from '../lib/postImages';

type Picked = { variant: Variant; asset: Asset };

/** Name, caption, channels and post images. Saves a draft; submitting is a separate step. */
export default function NewCampaign({ onCreated, onCancel, initialReelId }: { onCreated: (c: Campaign, warning?: string) => void; onCancel: () => void; initialReelId?: string }) {
  const api = useApi();
  const [kind, setKind] = useState<'image' | 'reel'>(initialReelId ? 'reel' : 'image');
  const [reelId, setReelId] = useState(initialReelId ?? '');
  const reelIdText = reelId.trim();
  const { render, error: renderError } = useRender(kind === 'reel' && isRenderId(reelIdText) ? reelIdText : null);
  const [name, setName] = useState('');
  const [caption, setCaption] = useState('');
  const [targets, setTargets] = useState<Channel[]>([]);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [photos, setPhotos] = useState<Asset[] | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  /** Photo id -> number of post images, filled in as each photo is checked. */
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    let live = true;
    api
      .assets('media_type=photo&limit=24')
      .then((r) => {
        if (!live) return;
        setPhotos(r.data);
        // Badge only: a failed check just leaves that photo without a badge.
        void eachLimited(r.data, 4, async (a) => {
          const n = usableVariants((await api.variants(a.id)).data).length;
          if (live) setCounts((c) => ({ ...c, [a.id]: n }));
        });
      })
      .catch((e) => live && (setPhotos([]), setError(msg(e, 'Could not load photos.'))));
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => {
    if (!asset) return;
    setVariants(null);
    setCreateError(null);
    setEditing(null);
    api.variants(asset.id).then((r) => setVariants(usableVariants(r.data))).catch((e) => (setVariants([]), setError(msg(e, 'Could not load post images.'))));
  }, [api, asset]);

  async function createPostImages(a: Asset) {
    setCreating(true);
    setCreateError(null);
    try {
      const list = usableVariants((await api.autoVariants(a.id)).data);
      setVariants(list);
      setCounts((c) => ({ ...c, [a.id]: list.length }));
      if (!list.length) setCreateError('No post images were made. Please try again.');
    } catch (e) {
      setCreateError(createErrorText(e));
    } finally {
      setCreating(false);
    }
  }

  const editVariant = variants?.find((v) => v.id === editing);
  const toggleTarget = (c: Channel) => {
    const next = targets.includes(c) ? targets.filter((x) => x !== c) : [...targets, c];
    setTargets(next);
    // A Story crop that was ticked before Instagram was added would only be refused by the server.
    setPicked((l) => l.filter((p) => !storyBlocked(p.variant.preset, next)));
  };
  const isPicked = (id: string) => picked.some((p) => p.variant.id === id);
  const togglePick = (p: Picked) => setPicked((l) => (isPicked(p.variant.id) ? l.filter((x) => x.variant.id !== p.variant.id) : [...l, p]));

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const reel = kind === 'reel';
    const problem = reel
      ? reelCreateProblem({ name, caption, targets, renderId: reelIdText, render })
      : createProblem({ name, caption, targets, variantCount: picked.length });
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    let campaign: Campaign;
    try {
      campaign = await api.createCampaign((reel ? buildReelCampaignInput : buildCampaignInput)({ name, caption, targets }));
    } catch (err) {
      setBusy(false);
      return setError(msg(err, 'Could not create the campaign.'));
    }
    if (reel) {
      // The draft exists now. If the Reel is refused, keep the draft and say so.
      let warning: string | undefined;
      try {
        await api.setCampaignReel(campaign.id, buildReelInput(reelIdText));
      } catch (err) {
        warning = `Draft saved, but the Reel was not attached. ${msg(err, 'Try again from the campaign.')}`;
      }
      setBusy(false);
      return onCreated(campaign, warning);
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
        <legend className="mb-1">Kind of post</legend>
        {([['image', 'Photo post'], ['reel', 'Reel']] as const).map(([k, label]) => (
          <label key={k} className="flex min-h-11 items-center gap-2">
            <input type="radio" name="post-kind" checked={kind === k} onChange={() => setKind(k)} className="size-5" />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-1 text-sm">
        <legend className="mb-1">Post to</legend>
        {(['facebook', 'instagram'] as Channel[]).map((c) => (
          <label key={c} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={targets.includes(c)} onChange={() => toggleTarget(c)} className="size-5" />
            {c === 'facebook' ? 'Facebook' : 'Instagram'}
          </label>
        ))}
      </fieldset>

      {kind === 'reel' && (
        <div className="grid gap-2 text-sm">
          <label className="grid gap-1">
            Reel id (from the Reel builder)
            <input value={reelId} onChange={(e) => setReelId(e.target.value)} className={`${input} max-w-sm`} spellCheck={false} autoComplete="off" />
          </label>
          {reelIdText && !isRenderId(reelIdText) && <p className="text-neutral-600 dark:text-neutral-400">That does not look like a Reel id.</p>}
          {renderError && <Alert>{renderError}</Alert>}
          {isRenderId(reelIdText) && <ReelCard renderId={reelIdText} targets={targets} reel={null} />}
        </div>
      )}
      {kind === 'image' && (
      <fieldset className="grid gap-2 text-sm">
        <legend className="mb-1">Post images ({picked.length} picked)</legend>
        {!asset ? (
          <>
            <p className="text-neutral-600 dark:text-neutral-400">Choose a photo, then pick its post images. A photo without them can get them here.</p>
            {photos === null && <p aria-live="polite">Loading photos…</p>}
            <p className="text-xs text-neutral-600 dark:text-neutral-400">✓ has post images, ! none yet.</p>
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              {photos?.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => setAsset(a)} className="relative block min-h-11 w-full overflow-hidden rounded-md border border-neutral-200 dark:border-neutral-800">
                    {a.view_url ? <img src={a.view_url} alt={a.title ?? a.original_name} loading="lazy" className="aspect-square w-full object-cover" /> : <span className="grid aspect-square place-items-center p-1 text-center text-xs">No preview</span>}
                    {counts[a.id] !== undefined && (
                      <span
                        role="img"
                        aria-label={counts[a.id] ? 'Has post images' : 'No post images'}
                        title={counts[a.id] ? 'Has post images' : 'No post images'}
                        className={`absolute bottom-1 left-1 grid size-6 place-items-center rounded-full text-xs font-bold ${counts[a.id] ? 'bg-green-100 text-green-900' : 'bg-amber-100 text-amber-900'}`}
                      >
                        <span aria-hidden>{counts[a.id] ? '✓' : '!'}</span>
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="grid gap-2">
            <button type="button" onClick={() => setAsset(null)} className="min-h-11 self-start font-medium underline">← Other photos</button>
            {variants === null && <p aria-live="polite">Loading…</p>}
            {variants?.length === 0 && (
              <div className="grid gap-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
                <p>This photo has no post images yet.</p>
                <button type="button" onClick={() => createPostImages(asset)} disabled={creating} className={`${primary} self-start`}>
                  {creating ? 'Creating… this can take up to 30 seconds' : createError ? 'Try again' : 'Create post images'}
                </button>
                {creating && <p aria-live="polite" className="text-xs text-neutral-500">Please wait. Keep this page open.</p>}
                {createError && <Alert>{createError}</Alert>}
              </div>
            )}
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {variants?.map((v) => (
                <li key={v.id}>
                  <label className="grid cursor-pointer gap-1">
                    {asset.view_url && <CropPreview url={asset.view_url} rect={toRect(v)} alt={PRESET_LABEL[v.preset]} className="w-full rounded-md" />}
                    <span className="flex min-h-11 items-center gap-2">
                      <input type="checkbox" checked={isPicked(v.id)} disabled={storyBlocked(v.preset, targets)} onChange={() => togglePick({ variant: v, asset })} className="size-5" />
                      {PRESET_LABEL[v.preset]}
                    </span>
                    {storyBlocked(v.preset, targets) && <span className="text-xs text-neutral-600 dark:text-neutral-400">{STORY_BLOCKED_TEXT}</span>}
                  </label>
                  <button type="button" onClick={() => setEditing(v.id)} className="hidden min-h-11 font-medium text-brand underline dark:text-sky-400 md:block">Adjust crop</button>
                </li>
              ))}
            </ul>
            {variants?.length ? <p className="text-sm text-neutral-600 dark:text-neutral-400">{FEED_CROP_HINT}</p> : null}
            {variants?.length ? <p className="text-sm text-neutral-600 md:hidden dark:text-neutral-400">Adjust crops on a desktop.</p> : null}
            {editVariant && asset.view_url && (
              <div className="hidden rounded-lg border border-neutral-200 p-3 md:block dark:border-neutral-800">
                <CropEditor key={editVariant.id} variant={editVariant} imageUrl={asset.view_url} onSaved={(nv) => setVariants((vs) => (vs ?? []).map((x) => (x.id === nv.id ? nv : x)))} onClose={() => setEditing(null)} />
              </div>
            )}
          </div>
        )}
      </fieldset>
      )}

      {error && <Alert>{error}</Alert>}
      <div className="sticky bottom-[var(--tabbar-h)] z-10 -mx-4 flex gap-2 border-t border-neutral-200 bg-white/95 px-4 py-2 md:static md:mx-0 md:border-0 md:bg-transparent md:p-0 dark:border-neutral-800 dark:bg-neutral-950/95 md:dark:bg-transparent">
        <button type="submit" disabled={busy} className={primary}>{busy ? 'Saving…' : 'Save draft'}</button>
        <button type="button" onClick={onCancel} className="min-h-11 px-3 font-medium underline">Cancel</button>
      </div>
    </form>
  );
}
