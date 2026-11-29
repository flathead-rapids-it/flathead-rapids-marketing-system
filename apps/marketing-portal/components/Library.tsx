'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import Media from './Media';
import PostImages from './PostImages';
import { ApiError, type Asset } from '../lib/api';
import { NO_FILTERS, PAGE_SIZE, formatSize, formatWhen, senderLabel, toQuery, type DateBy, type LibraryFilters, type MediaType } from '../lib/library';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

const input = 'min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

export default function Library() {
  const api = useApi();
  const [draft, setDraft] = useState<LibraryFilters>(NO_FILTERS);
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [page, setPage] = useState(0);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Asset | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.assets(toQuery(filters, page));
      setAssets(res.data);
      setTotal(res.total);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the library.');
    } finally {
      setLoading(false);
    }
  }, [api, filters, page]);

  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const pages = Math.max(Math.ceil(total / PAGE_SIZE), 1);

  return (
    <main className="flex min-h-0 flex-1 flex-col md:flex-row">
      <form
        aria-label="Filters"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(0);
          setFilters(draft);
        }}
        className="grid shrink-0 gap-3 border-b border-neutral-200 p-4 md:w-64 md:content-start md:border-r md:border-b-0 dark:border-neutral-800"
      >
        <h1 className="text-xl font-semibold">Library</h1>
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
        <fieldset className="grid gap-1 text-sm">
          <legend className="mb-1">Dates are</legend>
          {(['taken', 'added'] as DateBy[]).map((v) => (
            <label key={v} className="flex min-h-9 items-center gap-2">
              <input type="radio" name="dateBy" value={v} checked={draft.dateBy === v} onChange={() => setDraft({ ...draft, dateBy: v })} className="size-4" />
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
        <div className="flex gap-2">
          <button type="submit" className="min-h-11 flex-1 rounded-lg bg-brand px-4 font-semibold text-white">
            Show
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(NO_FILTERS);
              setFilters(NO_FILTERS);
              setPage(0);
            }}
            className="min-h-11 px-3 font-medium underline"
          >
            Clear
          </button>
        </div>
      </form>

      <section aria-label="Results" className="min-w-0 flex-1 overflow-y-auto p-4">
        <p aria-live="polite" className="mb-3 text-sm text-neutral-600 dark:text-neutral-400">
          {loading ? 'Loading…' : `${total} item${total === 1 ? '' : 's'}`}
        </p>
        {error && <p className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}

        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
          {assets.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => setOpen(a)} className="block w-full overflow-hidden rounded-lg border border-neutral-200 text-left dark:border-neutral-800">
                <Media url={a.view_url} mime={a.mime_type} alt={a.title ?? a.original_name} thumb className="aspect-[4/3] w-full" />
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

        {pages > 1 && (
          <nav aria-label="Pages" className="mt-4 flex items-center justify-center gap-4">
            <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="min-h-11 px-3 font-medium underline disabled:opacity-40">
              ← Newer
            </button>
            <span className="text-sm">
              Page {page + 1} of {pages}
            </span>
            <button type="button" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} className="min-h-11 px-3 font-medium underline disabled:opacity-40">
              Older →
            </button>
          </nav>
        )}
      </section>

      {open && (
        <div role="dialog" aria-modal="true" aria-label={open.title ?? open.original_name} className="fixed inset-0 z-10 flex justify-end bg-black/50" onClick={() => setOpen(null)}>
          <div className="flex h-full w-full max-w-2xl flex-col gap-4 overflow-y-auto bg-white p-4 dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="truncate text-lg font-semibold">{open.title ?? open.original_name}</h2>
              <button type="button" onClick={() => setOpen(null)} className="min-h-11 px-3 font-medium underline" autoFocus>
                Close
              </button>
            </div>
            <Media url={open.view_url} mime={open.mime_type} alt={open.title ?? open.original_name} className="max-h-[60dvh] w-full rounded-lg bg-neutral-100 object-contain dark:bg-neutral-900" />
            <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
              <dt className="text-neutral-500">Taken</dt>
              <dd>{formatWhen(open.captured_at, 'Not in the file')}</dd>
              <dt className="text-neutral-500">Uploaded</dt>
              <dd>{formatWhen(open.created_at)}</dd>
              <dt className="text-neutral-500">Sent by</dt>
              <dd>{senderLabel(open.uploaded_by)}</dd>
              <dt className="text-neutral-500">Type</dt>
              <dd>{open.mime_type} · {formatSize(open.size_bytes)}</dd>
              <dt className="text-neutral-500">File name</dt>
              <dd className="break-all">{open.original_name}</dd>
              <dt className="text-neutral-500">Tags</dt>
              <dd className="flex flex-wrap gap-1">
                {open.tags.map((t) => (
                  <span key={t} className="rounded bg-neutral-100 px-2 py-0.5 dark:bg-neutral-900">{t}</span>
                ))}
              </dd>
            </dl>
            <PostImages key={open.id} asset={open} />
          </div>
        </div>
      )}
    </main>
  );
}
