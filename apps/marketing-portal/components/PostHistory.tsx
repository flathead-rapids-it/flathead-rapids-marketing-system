'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import VariantThumb from './VariantThumb';
import { ApiError, type PostStatus, type PublishedPost } from '../lib/api';
import { useAuth } from './AuthProvider';
import { POST_STATUS_LABEL } from '../lib/campaigns';
import { canDeletePost, deleteConfirmText, isReelPost, postLink, reelPostLabel, reelPostsBusy } from '../lib/posts';
import { POST_POLL_MS } from '../lib/campaigns';
import { formatWhen } from '../lib/library';

const LIMIT = 50;
const CHANNEL = { facebook: 'Facebook', instagram: 'Instagram' } as const;
const alertCls = 'rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200';

function Badge({ status, label }: { status: PostStatus; label?: string }) {
  const tone =
    status === 'published' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
    : status === 'failed' ? 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
    : status === 'unknown' || status === 'pending' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
    : 'bg-neutral-100 dark:bg-neutral-900';
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${tone}`}>{label ?? POST_STATUS_LABEL[status] ?? status}</span>;
}

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const api = useApi();
  const [post, setPost] = useState<PublishedPost | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A Reel that Meta is still making is read again every 15 seconds.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () =>
      api.post(id).then((p) => {
        if (!live) return;
        setPost(p);
        if (reelPostsBusy([p])) timer = setTimeout(tick, POST_POLL_MS);
      }).catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load the post.'));
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label="Post detail" className="fixed inset-0 z-10 flex justify-end bg-black/50" onClick={onClose}>
      <div className="flex h-full w-full max-w-xl flex-col gap-4 overflow-y-auto bg-white p-4 dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Post detail</h2>
          <button type="button" onClick={onClose} autoFocus className="min-h-11 px-3 font-medium underline">Close</button>
        </div>
        {error && <p role="alert" className={alertCls}>{error}</p>}
        {!post && !error && <p aria-live="polite">Loading…</p>}
        {post && (
          <>
            <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
              <dt className="text-neutral-500">Channel</dt><dd>{CHANNEL[post.channel]}</dd>
              <dt className="text-neutral-500">Result</dt><dd><Badge status={post.status} label={isReelPost(post) ? reelPostLabel(post) : undefined} /></dd>
              <dt className="text-neutral-500">Posted</dt><dd>{formatWhen(post.published_at, 'Not posted')}</dd>
              <dt className="text-neutral-500">Tried</dt><dd>{formatWhen(post.created_at)}</dd>
              <dt className="text-neutral-500">Meta post id</dt><dd className="break-all">{post.channel_post_id ?? '—'}</dd>
              {isReelPost(post) && (<><dt className="text-neutral-500">Kind</dt><dd>Reel</dd></>)}
              <dt className="text-neutral-500">Campaign</dt><dd className="break-all">{post.campaign_id}</dd>
              <dt className="text-neutral-500">Caption</dt><dd className="whitespace-pre-wrap break-words">{post.caption || '—'}</dd>
            </dl>
            {post.error && <p role="alert" className={alertCls}>{post.error}</p>}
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

function RowActions({ post, onDeleted }: { post: PublishedPost; onDeleted: () => void }) {
  const api = useApi();
  const { account } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = postLink(post);
  const canDelete = canDeletePost(account, post);
  if (!link && !canDelete) return null;

  async function remove() {
    if (busy || !window.confirm(deleteConfirmText(post))) return;
    setBusy(true);
    setError(null);
    try {
      await api.deletePost(post.id);
      onDeleted();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not delete the post.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 px-1">
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer" className="min-h-11 content-center text-sm font-medium underline">
          View live post on {CHANNEL[post.channel]}
        </a>
      )}
      {canDelete && (
        <button type="button" disabled={busy} onClick={remove} className="min-h-11 px-3 text-sm font-medium text-red-700 underline disabled:opacity-40 dark:text-red-300">
          {busy ? 'Deleting…' : `Delete from ${CHANNEL[post.channel]}`}
        </button>
      )}
      {error && <p role="alert" className={alertCls}>{error}</p>}
    </div>
  );
}

export default function PostHistory() {
  const api = useApi();
  const [status, setStatus] = useState<PostStatus | ''>('');
  const [page, setPage] = useState(0);
  const [posts, setPosts] = useState<PublishedPost[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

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

  useEffect(() => void load(), [load]);

  // While a Reel is processing at Meta, refresh the list quietly every 15 seconds.
  const busy = reelPostsBusy(posts);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(true), POST_POLL_MS);
    return () => clearInterval(t);
  }, [busy, load]);
  const pages = Math.max(Math.ceil(total / LIMIT), 1);

  return (
    <main className="min-w-0 flex-1 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Post history</h1>
        <label className="flex items-center gap-2 text-sm">
          Show
          <select value={status} onChange={(e) => { setStatus(e.target.value as PostStatus | ''); setPage(0); }} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
            <option value="">All</option>
            {(Object.keys(POST_STATUS_LABEL) as PostStatus[]).map((s) => (
              <option key={s} value={s}>{POST_STATUS_LABEL[s]}</option>
            ))}
          </select>
        </label>
      </div>
      <p aria-live="polite" className="mb-3 text-sm text-neutral-600 dark:text-neutral-400">{loading ? 'Loading…' : `${total} post${total === 1 ? '' : 's'}`}</p>
      {error && <p role="alert" className={`mb-3 ${alertCls}`}>{error}</p>}

      <ul className="grid gap-2">
        {posts.map((p) => (
          <li key={p.id} className="grid gap-1">
            <button type="button" onClick={() => setOpen(p.id)} className="grid min-h-14 w-full gap-1 rounded-lg border border-neutral-200 p-3 text-left md:grid-cols-[8rem_9rem_1fr_12rem] md:items-center dark:border-neutral-800">
              <span className="font-medium">{CHANNEL[p.channel]}{isReelPost(p) ? ' Reel' : ''}</span>
              <span><Badge status={p.status} label={isReelPost(p) ? reelPostLabel(p) : undefined} /></span>
              <span className="truncate text-sm">{p.caption || '—'}</span>
              <span className="text-xs text-neutral-500">{formatWhen(p.published_at ?? p.created_at)}</span>
            </button>
            <RowActions post={p} onDeleted={load} />
          </li>
        ))}
      </ul>

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-4 flex items-center justify-center gap-4">
          <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="min-h-11 px-3 font-medium underline disabled:opacity-40">← Newer</button>
          <span className="text-sm">Page {page + 1} of {pages}</span>
          <button type="button" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} className="min-h-11 px-3 font-medium underline disabled:opacity-40">Older →</button>
        </nav>
      )}
      {open && <Detail id={open} onClose={() => setOpen(null)} />}
    </main>
  );
}
