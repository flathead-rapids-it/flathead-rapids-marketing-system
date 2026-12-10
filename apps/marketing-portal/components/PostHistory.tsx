'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import VariantThumb from './VariantThumb';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import NotFound from './NotFound';
import Wait from './Wait';
import { useQueryParam } from './useQueryParam';
import { ApiError, type PostStatus, type PublishedPost } from '../lib/api';
import { useAuth } from './AuthProvider';
import { POST_STATUS_LABEL } from '../lib/campaigns';
import { canDeletePost, deleteConfirmText, isReelPost, pageIndex, pageParamValue, postLink, reelPostLabel, reelPostsBusy, statusParam } from '../lib/posts';
import { POST_POLL_MS } from '../lib/campaigns';
import { setParams } from '../lib/deeplink';
import { PAGE_SHELL } from './PageShell';
import { formatWhen } from '../lib/library';
import { csvFilename, downloadCsv, postsCsv } from '../lib/csv';

const LIMIT = 50;
const CHANNEL = { facebook: 'Facebook', instagram: 'Instagram' } as const;
const STATUSES = Object.keys(POST_STATUS_LABEL) as PostStatus[];
const alertCls = 'rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200';

function Badge({ status, label }: { status: PostStatus; label?: string }) {
  const tone =
    status === 'published' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
    : status === 'failed' ? 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
    : status === 'unknown' || status === 'pending' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
    : 'bg-neutral-100 dark:bg-neutral-900';
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${tone}`}>{label ?? POST_STATUS_LABEL[status] ?? status}</span>;
}

/** View live post and Delete, side by side with space between. Delete asks in a sheet, not a browser dialog. */
function Actions({ post, onDeleted }: { post: PublishedPost; onDeleted: () => void }) {
  const api = useApi();
  const { account } = useAuth();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = postLink(post);
  const canDelete = canDeletePost(account, post);
  if (!link && !canDelete) return null;

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deletePost(post.id);
      setAsking(false);
      onDeleted();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not delete the post.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {link && (
          <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-lg border border-neutral-300 px-4 text-sm font-semibold dark:border-neutral-700">
            View live post on {CHANNEL[post.channel]}
          </a>
        )}
        {canDelete && (
          <button type="button" disabled={busy} onClick={() => setAsking(true)} className="min-h-11 rounded-lg border border-red-700 px-4 text-sm font-semibold text-red-700 disabled:opacity-40 dark:text-red-300">
            Delete from {CHANNEL[post.channel]}
          </button>
        )}
      </div>
      {asking && (
        <div role="alertdialog" aria-label="Confirm delete" className="grid gap-3 rounded-lg border border-red-700 p-3 text-sm">
          <p>{deleteConfirmText(post)}</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={remove} autoFocus className="min-h-12 flex-1 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">
              {busy ? 'Deleting…' : 'Delete'}
            </button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)} className="min-h-12 px-4 font-medium underline">Keep post</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className={alertCls}>{error}</p>}
    </div>
  );
}

function Detail({ id, onClose, onDeleted }: { id: string; onClose: () => void; onDeleted: () => void }) {
  const api = useApi();
  const [post, setPost] = useState<PublishedPost | null>(null);
  const [tries, setTries] = useState(0);
  const [error, setError] = useState<{ status: number | null; text: string } | null>(null);

  // A Reel that Meta is still making is read again every 15 seconds.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setPost(null);
    setError(null);
    const tick = () =>
      api.post(id).then((p) => {
        if (!live) return;
        setPost(p);
        if (reelPostsBusy([p])) timer = setTimeout(tick, POST_POLL_MS);
      }).catch((e) => live && setError({ status: e instanceof ApiError ? e.status : null, text: e instanceof ApiError ? e.message : 'Could not load the post.' }));
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, id, tries]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label="Post detail" className="fixed inset-0 z-[55] flex justify-end bg-black/50" onClick={onClose}>
      <div className="flex h-full w-full max-w-xl flex-col gap-4 overflow-y-auto bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Post detail</h2>
          <button type="button" onClick={onClose} autoFocus className="min-h-11 px-3 font-medium underline">Close</button>
        </div>
        {error && (error.status === 404 || error.status === 403 ? (
          <NotFound what="post" id={id} kind={error.status === 403 ? 'forbidden' : 'not_found'} backHref="/posts/" backLabel="Back to Post history" />
        ) : (
          <Wait active={false} message="" error={error.text} onRetry={() => setTries((n) => n + 1)} />
        ))}
        {!post && !error && <Wait active message="Loading the post" scroll={false} />}
        {post && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <IdChip id={post.id} label="Post ID" />
              <CopyLink params={{ id: post.id }} />
            </div>
            <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
              <dt className="text-neutral-500">Channel</dt><dd>{CHANNEL[post.channel]}</dd>
              <dt className="text-neutral-500">Result</dt><dd><Badge status={post.status} label={isReelPost(post) ? reelPostLabel(post) : undefined} /></dd>
              <dt className="text-neutral-500">Posted</dt><dd>{formatWhen(post.published_at, 'Not posted')}</dd>
              <dt className="text-neutral-500">Tried</dt><dd>{formatWhen(post.created_at)}</dd>
              <dt className="text-neutral-500">Meta post id</dt>
              <dd className="break-words [overflow-wrap:anywhere]">{post.channel_post_id ? <IdChip id={post.channel_post_id} label="Meta post ID" length={12} /> : '—'}</dd>
              {isReelPost(post) && (<><dt className="text-neutral-500">Kind</dt><dd>Reel</dd></>)}
              <dt className="text-neutral-500">Campaign</dt>
              <dd className="break-words [overflow-wrap:anywhere]">
                <a href={`/objectives/?id=${encodeURIComponent(post.campaign_id)}${post.post_id && post.post_id !== post.campaign_id ? `&tab=posts&item=${encodeURIComponent(post.post_id)}` : ""}`} className="inline-flex min-h-11 items-center font-medium text-brand underline dark:text-sky-400">Open objective</a>
              </dd>
              <dt className="text-neutral-500">Caption</dt><dd className="whitespace-pre-wrap break-words">{post.caption || '—'}</dd>
            </dl>
            {post.error && <p role="alert" className={alertCls}>{post.error}</p>}
            <Actions post={post} onDeleted={onDeleted} />
            {isReelPost(post) ? (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                {post.status === 'pending' ? 'Meta is making the Reel. This page checks again by itself.' : 'Reel. Open the campaign to see the video.'}
              </p>
            ) : (
              <ul className="grid grid-cols-2 gap-2" aria-label="Post images">
                {post.asset_variant_ids.map((v) => (
                  <li key={v}><VariantThumb variantId={v} className="aspect-square w-full rounded-md" /></li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default function PostHistory() {
  const api = useApi();
  // Filter, page and the open post live in the address bar: shareable, and Back closes the detail.
  const [statusRaw, , ready] = useQueryParam('status');
  const [pageRaw] = useQueryParam('page');
  const [open, setOpen] = useQueryParam('id');
  const status = statusParam(statusRaw, STATUSES) as PostStatus | '';
  const page = pageIndex(pageRaw);
  const [posts, setPosts] = useState<PublishedPost[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    const q = new URLSearchParams({ limit: String(LIMIT), offset: String(page * LIMIT) });
    if (status) q.set('status', status);
    try {
      const r = await api.posts(q.toString());
      setPosts(r.data);
      setTotal(r.total);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load post history.');
    } finally {
      setLoading(false);
    }
  }, [api, status, page]);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  // While a Reel is processing at Meta, refresh the list quietly every 15 seconds.
  const busy = reelPostsBusy(posts);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(true), POST_POLL_MS);
    return () => clearInterval(t);
  }, [busy, load]);
  const noRows = loading || posts.length === 0;
  const pages = Math.max(Math.ceil(total / LIMIT), 1);
  const goPage = (i: number) => setParams({ page: pageParamValue(i) }, 'replace');
  const closeDetail = useCallback(() => setOpen(null, 'push'), [setOpen]);
  const afterDelete = useCallback(() => {
    setOpen(null, 'replace');
    void load();
  }, [setOpen, load]);

  return (
    <main className={PAGE_SHELL}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Post history</h1>
        <label className="flex items-center gap-2 text-sm">
          Show
          <select value={status} onChange={(e) => setParams({ status: e.target.value || null, page: null }, 'replace')} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{POST_STATUS_LABEL[s]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p aria-live="polite" className="text-sm text-neutral-600 dark:text-neutral-400">{loading || error ? '' : `${total} post${total === 1 ? '' : 's'}`}</p>
        <button
          type="button"
          disabled={noRows}
          aria-describedby={noRows ? 'csv-why' : undefined}
          onClick={() => downloadCsv(csvFilename('posts'), postsCsv(posts))}
          className="min-h-11 rounded-lg border border-neutral-300 px-4 text-sm font-semibold disabled:opacity-40 dark:border-neutral-700"
        >
          {noRows ? 'Download CSV' : `Download the ${posts.length} row${posts.length === 1 ? '' : 's'} shown (CSV)`}
        </button>
        {noRows && <span id="csv-why" className="basis-full text-xs text-neutral-500">{loading ? 'Wait for the list to load.' : 'There are no posts to download.'}</span>}
      </div>
      {loading && <Wait active message="Loading posts" usually="Usually about 2 s." className="mb-3" scroll={false} />}
      {error && <Wait active={false} message="" error={error} onRetry={() => void load()} className="mb-3" />}

      <ul className="grid gap-2">
        {posts.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => setOpen(p.id, 'push')} className="grid min-h-14 w-full gap-1 rounded-lg border border-neutral-200 p-3 text-left md:grid-cols-[8rem_9rem_1fr_12rem] md:items-center dark:border-neutral-800">
              <span className="font-medium">{CHANNEL[p.channel]}{isReelPost(p) ? ' Reel' : ''}</span>
              <span><Badge status={p.status} label={isReelPost(p) ? reelPostLabel(p) : undefined} /></span>
              <span className="truncate text-sm">{p.caption || '—'}</span>
              <span className="text-xs text-neutral-500">{formatWhen(p.published_at ?? p.created_at)}</span>
            </button>
          </li>
        ))}
      </ul>

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-4 flex items-center justify-center gap-4">
          <button type="button" disabled={page === 0} onClick={() => goPage(page - 1)} className="min-h-11 px-3 font-medium underline disabled:opacity-40">← Newer</button>
          <span className="text-sm">Page {page + 1} of {pages}</span>
          <button type="button" disabled={page >= pages - 1} onClick={() => goPage(page + 1)} className="min-h-11 px-3 font-medium underline disabled:opacity-40">Older →</button>
        </nav>
      )}
      {open && <Detail id={open} onClose={closeDetail} onDeleted={afterDelete} />}
    </main>
  );
}
