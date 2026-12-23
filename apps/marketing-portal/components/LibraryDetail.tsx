'use client';

import { BusyButton } from './ui';
import Link from 'next/link';
import { useState } from 'react';
import { useQueryParam } from './useQueryParam';
import { secondsParam } from '../lib/faces-api';
import Media from './Media';
import PostImages from './PostImages';
import TagEditor from './TagEditor';
import RatingFlag from './RatingFlag';
import ActivityList from './ActivityList';
import ConsentCard from './ConsentCard';
import FaceChips from './FaceChips';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import DuplicatesCard from './DuplicatesCard';
import { ApiError, type Asset, type createApi } from '../lib/api';
import { PURGE_WORD, formatSize, formatWhen, purgeAllowed, uploaderLabel } from '../lib/library';

const input = 'min-h-11 min-w-0 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

type Api = ReturnType<typeof createApi>;

/**
 * The slide-over panel for one photo. The page owns opening, closing, the address bar and focus.
 * `onDone` runs after a hide, restore or purge worked: the page closes the panel and reloads the list.
 * Keyed by photo id by the page, so the typed word and any error start fresh for each photo.
 */
export default function LibraryDetail({
  asset,
  hiddenView,
  admin,
  canHide,
  api,
  onClose,
  onDone,
  onHold,
  onUpdated,
  onOpenAsset,
}: {
  asset: Asset;
  hiddenView: boolean;
  admin: boolean;
  canHide: boolean;
  api: Api;
  onClose: () => void;
  onDone: () => Promise<void> | void;
  /** Delete: the page closes the panel and hides the photo for 8 s with Undo. The API call comes after the hold. */
  onHold: (asset: Asset) => void;
  /** A tag, rating or flag was saved: the page puts the new values in the grid. */
  onUpdated: (id: string, patch: Partial<Asset>) => void;
  /** Opens another photo in this panel (a link from the Duplicates card). */
  onOpenAsset: (id: string) => void;
}) {
  const [tQ] = useQueryParam('t');
  const startAt = asset.media_type === 'video' ? secondsParam(tQ) : undefined;
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  // Counts saves, so the History list reloads and shows the new row.
  const [saves, setSaves] = useState(0);
  const saved = (patch: Partial<Asset>) => {
    onUpdated(asset.id, patch);
    setSaves((n) => n + 1);
  };
  const name = asset.title ?? asset.original_name;

  /** Runs one delete/restore call, then lets the page close the panel and reload. Errors (such as 409 "in a campaign") show here. */
  async function act(run: () => Promise<unknown>, failText: string) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await run();
      await onDone();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : failText);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={name} className="fixed inset-0 z-10 flex justify-end bg-black/50" onClick={onClose}>
      <div className="flex h-full w-full max-w-2xl scroll-pb-8 flex-col gap-4 overflow-y-auto overscroll-contain bg-white p-4 dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="min-w-0 truncate text-lg font-semibold">{name}</h2>
          <button type="button" onClick={onClose} className="min-h-11 px-3 font-medium underline" autoFocus>
            Close
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <IdChip id={asset.id} label="Asset ID" showLabel />
          <CopyLink params={{ asset: asset.id, ...(hiddenView ? { hidden: '1' } : {}) }} />
        </div>
        <Media startAt={startAt} url={asset.view_url} poster={asset.poster_url} playbackReady={asset.playback_ready} mime={asset.mime_type} alt={name} className="max-h-[60dvh] w-full rounded-lg bg-neutral-100 object-contain dark:bg-neutral-900" />
        <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
          <dt className="text-neutral-500">Taken</dt>
          <dd>{formatWhen(asset.captured_at, 'Not in the file')}</dd>
          <dt className="text-neutral-500">Uploaded</dt>
          <dd>{formatWhen(asset.created_at)}</dd>
          <dt className="text-neutral-500">Uploaded by</dt>
          <dd className="[overflow-wrap:anywhere]">{uploaderLabel(asset)}</dd>
          <dt className="text-neutral-500">Type</dt>
          <dd>
            {asset.mime_type} · {formatSize(asset.size_bytes)}
          </dd>
          <dt className="text-neutral-500">File name</dt>
          <dd className="[overflow-wrap:anywhere]">{asset.original_name}</dd>
          {hiddenView && asset.tags.length > 0 && (
            <>
              <dt className="text-neutral-500">Tags</dt>
              <dd className="flex flex-wrap gap-1">
                {asset.tags.map((t) => (
                  <span key={t} className="rounded bg-neutral-100 px-2 py-0.5 dark:bg-neutral-900">
                    {t}
                  </span>
                ))}
              </dd>
            </>
          )}
        </dl>
        {!hiddenView && (
          <>
            <RatingFlag key={`r-${asset.id}`} asset={asset} api={api} onSaved={saved} />
            <TagEditor key={`t-${asset.id}`} asset={asset} api={api} onSaved={saved} />
          </>
        )}
        {!hiddenView && asset.media_type === 'photo' && <FaceChips key={`f-${asset.id}`} assetId={asset.id} api={api} />}
        {!hiddenView && (asset.media_type === 'photo' || asset.media_type === 'video') && (
          <Link href={`/reels/?${asset.media_type}=${encodeURIComponent(asset.id)}`} className="inline-flex min-h-11 items-center self-start rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
            Make a Reel
          </Link>
        )}
        {!hiddenView && asset.media_type === 'photo' && ((asset.dup_total ?? 0) > 0 || asset.dup_of) && (
          <DuplicatesCard key={`d-${asset.id}`} assetId={asset.id} api={api} onOpen={onOpenAsset} onChanged={onDone} />
        )}
        {actionError && (
          <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
            {actionError}
          </p>
        )}
        {!hiddenView && canHide && (
          <div className="mt-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <button
              type="button"
              disabled={busy}
              onClick={() => onHold(asset)}
              className="min-h-11 self-start rounded-lg border border-red-700 px-4 font-semibold text-red-700 disabled:opacity-40 dark:border-red-300 dark:text-red-300"
            >
              Delete
            </button>
          </div>
        )}
        {hiddenView && admin && (
          <div className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
            <BusyButton busy={busy} busyLabel="Restoring…" onClick={() => act(() => api.restoreAsset(asset.id), 'Could not restore the photo.')} className="self-start">Restore</BusyButton>
            <label className="grid gap-1 text-sm">
              Delete forever removes the file and its post images. It cannot be undone. Type {PURGE_WORD} to turn the button on.
              <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className={input} />
            </label>
            <button
              type="button"
              disabled={busy || !purgeAllowed(typed)}
              onClick={() => act(() => api.purgeAsset(asset.id), 'Could not delete the photo forever.')}
              className="min-h-11 self-start rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-40"
            >
              Delete forever
            </button>
          </div>
        )}
        {!hiddenView && <PostImages key={asset.id} asset={asset} />}
        <ConsentCard assetId={asset.id} api={api} />
        <ActivityList assetId={asset.id} api={api} refreshKey={saves} />
      </div>
    </div>
  );
}
