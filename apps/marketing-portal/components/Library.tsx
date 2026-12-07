'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import { useAuth } from './AuthProvider';
import Media from './Media';
import PostImages from './PostImages';
import LibraryStatsBar from './LibraryStatsBar';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import NotFound from './NotFound';
import Wait from './Wait';
import { useQueryParam } from './useQueryParam';
import { setParams } from '../lib/deeplink';
import { useScrollLock } from './useScrollLock';
import { ApiError, type Asset } from '../lib/api';
import { NO_FILTERS, PURGE_WORD, filterChips, filtersFromSearch, filtersToParams, withoutFilter, appendUnique, canHidePhoto, canManageHidden, formatSize, gridUrl, hideConfirmText, purgeAllowed, formatWhen, uploaderLabel, toQuery, type DateBy, type LibraryFilters, type MediaType } from '../lib/library';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

const input = 'min-h-11 min-w-0 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

export default function Library() {
  const api = useApi();
  const { account } = useAuth();
  const canHide = canHidePhoto(account);
  const admin = canManageHidden(account);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [draft, setDraft] = useState<LibraryFilters>(NO_FILTERS);
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState<Asset | null>(null);
  // The open item lives in the address bar as ?asset=<id>, so reload, Back and a shared link all land on it.
  const [assetId, setAssetId] = useQueryParam('asset');
  const [missing, setMissing] = useState<'not_found' | 'forbidden' | null>(null);
  // Filters are read from the address bar once, before the first load.
  const [urlReady, setUrlReady] = useState(false);
  const [sheet, setSheet] = useState(false);
  // "Loading…" gets a spinner only after 3 s, so a quick load does not flash.
  const [slow, setSlow] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  // Each first-page load gets a number. An answer for an older number is dropped (the filter changed meanwhile).
  const run = useRef(0);

  /** First page for the current filters. Replaces the list and starts the cursor over. */
  const load = useCallback(async () => {
    const mine = ++run.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    try {
      const res = await api.assets(toQuery(filters));
      if (mine !== run.current) return;
      setAssets(res.data);
      setNextCursor(res.next_cursor ?? null);
    } catch (e) {
      if (mine !== run.current) return;
      setError(e instanceof ApiError ? e.message : 'Could not load the library.');
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, [api, filters]);

  useEffect(() => {
    const f = filtersFromSearch(window.location.search, admin);
    setDraft(f);
    setFilters(f);
    setUrlReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (urlReady) void load();
  }, [load, urlReady]);

  useEffect(() => {
    if (!loading) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [loading]);

  // Keeps the panel in step with ?asset=: looks in the loaded list first, then asks the API (a link to an older photo).
  useEffect(() => {
    if (!assetId) {
      setOpen(null);
      setMissing(null);
      setTyped('');
      setActionError(null);
      return;
    }
    if (open?.id === assetId) return;
    const hit = assets.find((a) => a.id === assetId);
    if (hit) {
      setMissing(null);
      setOpen(hit);
      return;
    }
    if (loading || !urlReady) return;
    let live = true;
    api
      .asset(assetId)
      .then((a) => live && (setMissing(null), setOpen(a)))
      .catch((e) => live && (setOpen(null), setMissing(e instanceof ApiError && e.status === 403 ? 'forbidden' : 'not_found')));
    return () => {
      live = false;
    };
  }, [assetId, assets, loading, urlReady, open?.id, api]);

  /** The next page, appended. Does nothing while a load is running or at the end. */
  const loadMore = useCallback(async () => {
    if (!nextCursor || loading || loadingMore) return;
    const mine = run.current;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await api.assets(toQuery(filters, nextCursor));
      if (mine !== run.current) return;
      setAssets((have) => appendUnique(have, res.data));
      setNextCursor(res.next_cursor ?? null);
    } catch (e) {
      if (mine !== run.current) return;
      setError(e instanceof ApiError ? e.message : 'Could not load more.');
    } finally {
      if (mine === run.current) setLoadingMore(false);
    }
  }, [api, filters, nextCursor, loading, loadingMore]);

  // Loads the next page by itself when the bottom of the list comes near. After an error it waits for the button.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !nextCursor || error || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [nextCursor, error, loadMore, assets.length]);

  useScrollLock(!!open || sheet);

  // Focus goes back to the tile that opened the panel.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const from = opener.current;
    return () => {
      if (from?.isConnected) from.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const close = () => {
    setAssetId(null, 'push');
    setOpen(null);
    setTyped('');
    setActionError(null);
  };

  const apply = (f: LibraryFilters) => {
    setDraft(f);
    setFilters(f);
    setSheet(false);
    setParams(filtersToParams(f), 'replace');
  };

  /** Runs one delete/restore call, then closes the panel and reloads. Errors (such as 409 "in a campaign") show in the panel. */
  async function act(run: () => Promise<unknown>, failText: string) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await run();
      close();
      setVersion((v) => v + 1);
      await load();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : failText);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col md:flex-row">
      <form
        aria-label="Filters"
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
        className={`shrink-0 gap-3 p-4 md:static md:grid md:max-h-none md:w-64 md:content-start md:overflow-visible md:rounded-none md:border-r md:border-b-0 md:border-neutral-200 md:bg-transparent dark:md:border-neutral-800 ${
          sheet ? 'fixed inset-x-0 bottom-0 z-40 grid max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-white pb-[max(1rem,env(safe-area-inset-bottom))] dark:bg-neutral-950' : 'hidden'
        }`}
      >
        <div className="flex items-center justify-between">
          <h1 className="hidden text-xl font-semibold md:block">Library</h1>
          <h2 className="text-lg font-semibold md:hidden">Filters</h2>
          <button type="button" onClick={() => setSheet(false)} className="min-h-11 px-3 font-medium underline md:hidden">
            Close
          </button>
        </div>
        <label className="grid gap-1 text-sm">
          Type
          <select value={draft.mediaType} onChange={(e) => setDraft({ ...draft, mediaType: e.target.value as MediaType })} className={input}>
            <option value="">All</option>
            <option value="photo">Photos</option>
            <option value="video">Videos</option>
            <option value="document">Documents</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Tags (any)
          <input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} placeholder="soccer, goal" className={input} />
        </label>
        <label className="grid gap-1 text-sm">
          Uploaded by
          <input value={draft.uploader} onChange={(e) => setDraft({ ...draft, uploader: e.target.value })} placeholder="Name or email" className={input} />
        </label>
        <fieldset className="grid gap-1 text-sm">
          <legend className="mb-1">Dates are</legend>
          {(['taken', 'added'] as DateBy[]).map((v) => (
            <label key={v} className="flex min-h-11 items-center gap-2">
              <input type="radio" name="dateBy" value={v} checked={draft.dateBy === v} onChange={() => setDraft({ ...draft, dateBy: v })} className="size-5" />
              {v === 'taken' ? 'When taken' : 'When uploaded'}
            </label>
          ))}
        </fieldset>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-1">
          <label className="grid gap-1 text-sm">
            From
            <input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} className={input} />
          </label>
          <label className="grid gap-1 text-sm">
            To
            <input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} className={input} />
          </label>
        </div>
        {admin && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.hidden} onChange={(e) => setDraft({ ...draft, hidden: e.target.checked })} className="size-5" />
            Hidden (deleted) photos
          </label>
        )}
        <div className="flex gap-2">
          <button type="submit" className="min-h-11 flex-1 rounded-lg bg-brand px-4 font-semibold text-white">
            Show
          </button>
          <button type="button" onClick={() => apply(NO_FILTERS)} className="min-h-11 px-3 font-medium underline">
            Clear
          </button>
        </div>
      </form>

      {sheet && <div aria-hidden="true" className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setSheet(false)} />}

      <section aria-label="Results" className="min-w-0 flex-1 overflow-y-auto p-4">
        <div className="mb-3 md:hidden">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-xl font-semibold">Library</h1>
            <button type="button" onClick={() => setSheet(true)} className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
              Filters{filterChips(filters).length ? ` (${filterChips(filters).length})` : ''}
            </button>
          </div>
          {filterChips(filters).length > 0 && (
            <ul aria-label="Active filters" className="mt-2 flex flex-wrap gap-2">
              {filterChips(filters).map((c) => (
                <li key={c.key}>
                  <button type="button" onClick={() => apply(withoutFilter(filters, c.key))} aria-label={`Remove filter ${c.label}`} className="min-h-11 max-w-full truncate rounded-full bg-neutral-100 px-4 text-sm dark:bg-neutral-900">
                    {c.label} <span aria-hidden="true">×</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {assetId && missing && <div className="mb-4"><NotFound what="asset" id={assetId} kind={missing} backHref="/library/" backLabel="Back to Library" /></div>}
        <LibraryStatsBar admin={admin} refreshKey={version} />
        <p aria-live="polite" className="mb-3 text-sm text-neutral-600 dark:text-neutral-400">
          {loading ? 'Loading…' : `${assets.length} shown${nextCursor ? ', more below' : ''}`}
        </p>
        <Wait active={loading && slow && assets.length === 0} message="Loading the library" scroll={false} className="mb-3" />
        {error && <Wait active={false} message="" error={error} onRetry={() => void (assets.length && nextCursor ? loadMore() : load())} scroll={false} className="mb-3" />}

        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-5">
          {assets.map((a) => (
            <li key={a.id} className="min-w-0">
              <button type="button" onClick={(e) => { opener.current = e.currentTarget; setOpen(a); setAssetId(a.id, 'push'); }} className="block w-full overflow-hidden rounded-lg border border-neutral-200 text-left dark:border-neutral-800">
                <Media url={gridUrl(a)} mime={a.mime_type} alt={a.title ?? a.original_name} thumb className="aspect-[4/3] w-full" />
                <span className="block p-2 text-sm">
                  <span className="block truncate">{a.title ?? a.original_name}</span>
                  <span className="block truncate text-xs text-neutral-500">
                    {filters.dateBy === 'taken' ? `Taken ${a.captured_at ? day(a.captured_at) : 'unknown'}` : `Uploaded ${day(a.created_at)}`} · {a.tags.slice(0, 3).join(', ')}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>

        {nextCursor && (
          <div ref={sentinel} className="mt-4 flex justify-center">
            <button type="button" disabled={loading || loadingMore} onClick={() => void loadMore()} className="min-h-11 rounded-lg border border-neutral-300 px-6 font-medium disabled:opacity-40 dark:border-neutral-700">
              {loadingMore ? 'Loading…' : 'Load more'}
            </button>
          </div>
        )}
        {!loading && !nextCursor && assets.length === 0 && !error && <p className="text-sm text-neutral-600 dark:text-neutral-400">Nothing here.</p>}
      </section>

      {open && (
        <div role="dialog" aria-modal="true" aria-label={open.title ?? open.original_name} className="fixed inset-0 z-10 flex justify-end bg-black/50" onClick={close}>
          <div className="flex h-full w-full max-w-2xl flex-col gap-4 overflow-y-auto overscroll-contain bg-white p-4 dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="min-w-0 truncate text-lg font-semibold">{open.title ?? open.original_name}</h2>
              <button type="button" onClick={close} className="min-h-11 px-3 font-medium underline" autoFocus>
                Close
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <IdChip id={open.id} label="Asset ID" showLabel />
              <CopyLink params={{ asset: open.id, ...(filters.hidden ? { hidden: '1' } : {}) }} />
            </div>
            <Media url={open.view_url} poster={open.poster_url} playbackReady={open.playback_ready} mime={open.mime_type} alt={open.title ?? open.original_name} className="max-h-[60dvh] w-full rounded-lg bg-neutral-100 object-contain dark:bg-neutral-900" />
            <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
              <dt className="text-neutral-500">Taken</dt>
              <dd>{formatWhen(open.captured_at, 'Not in the file')}</dd>
              <dt className="text-neutral-500">Uploaded</dt>
              <dd>{formatWhen(open.created_at)}</dd>
              <dt className="text-neutral-500">Uploaded by</dt>
              <dd className="[overflow-wrap:anywhere]">{uploaderLabel(open)}</dd>
              <dt className="text-neutral-500">Type</dt>
              <dd>{open.mime_type} · {formatSize(open.size_bytes)}</dd>
              <dt className="text-neutral-500">File name</dt>
              <dd className="[overflow-wrap:anywhere]">{open.original_name}</dd>
              {open.tags.length > 0 && (
                <>
                  <dt className="text-neutral-500">Tags</dt>
                  <dd className="flex flex-wrap gap-1">
                    {open.tags.map((t) => (
                      <span key={t} className="rounded bg-neutral-100 px-2 py-0.5 dark:bg-neutral-900">{t}</span>
                    ))}
                  </dd>
                </>
              )}
            </dl>
            {!filters.hidden && (open.media_type === 'photo' || open.media_type === 'video') && (
              <Link href={`/reels/?${open.media_type}=${encodeURIComponent(open.id)}`} className="inline-flex min-h-11 items-center self-start rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
                Make a Reel
              </Link>
            )}
            {actionError && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{actionError}</p>}
            {!filters.hidden && canHide && (
              <div className="mt-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
              <button
                type="button"
                disabled={busy}
                onClick={() => window.confirm(hideConfirmText(open.title ?? open.original_name)) && act(() => api.deleteAsset(open.id), 'Could not delete the photo.')}
                className="min-h-11 self-start rounded-lg border border-red-700 px-4 font-semibold text-red-700 disabled:opacity-40 dark:border-red-300 dark:text-red-300"
              >
                {busy ? 'Deleting…' : 'Delete'}
              </button>
              </div>
            )}
            {filters.hidden && admin && (
              <div className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <button type="button" disabled={busy} onClick={() => act(() => api.restoreAsset(open.id), 'Could not restore the photo.')} className="min-h-11 self-start rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-40">
                  {busy ? 'Working…' : 'Restore'}
                </button>
                <label className="grid gap-1 text-sm">
                  Delete forever removes the file and its post images. It cannot be undone. Type {PURGE_WORD} to turn the button on.
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className={input} />
                </label>
                <button
                  type="button"
                  disabled={busy || !purgeAllowed(typed)}
                  onClick={() => act(() => api.purgeAsset(open.id), 'Could not delete the photo forever.')}
                  className="min-h-11 self-start rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-40"
                >
                  Delete forever
                </button>
              </div>
            )}
            {!filters.hidden && <PostImages key={open.id} asset={open} />}
          </div>
        </div>
      )}
    </main>
  );
}
