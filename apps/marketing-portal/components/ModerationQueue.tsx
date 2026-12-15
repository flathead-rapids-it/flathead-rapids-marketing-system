'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi, useSetWaiting } from './Shell';
import Media from './Media';
import LoadingImage from './LoadingImage';
import ModThumb from './ModThumb';
import { cachedThumb, loadThumb, upcoming, type ThumbReply } from '../lib/thumbs';
import ScoreBars, { ScoreBadge } from './ScoreBars';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import NotFound from './NotFound';
import Wait from './Wait';
import { useQueryParam } from './useQueryParam';
import { ApiError, type ModerationItem } from '../lib/api';
import { actionFor, afterRemoval, holdDecision, indexForItem, isHeld, move, restoreItems, scheduleDecision, selectState, toggleAll, withoutHeld } from '../lib/review';
import { formatSize, formatWhen, uploaderLabel } from '../lib/library';

// Preview links work for 5 minutes. Refresh the queue before they run out.
const REFRESH_MS = 4 * 60 * 1000;

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// On a phone on its side the photo takes the left half and everything else the right half.
const side = 'max-md:landscape:col-start-2';

export default function ModerationQueue() {
  const api = useApi();
  const setWaiting = useSetWaiting();
  const fetchThumb = useCallback((id: string) => api.request<ThumbReply>('GET', `/guard/v1/moderation/queue/${encodeURIComponent(id)}/thumb`), [api]);
  const [items, setItems] = useState<ModerationItem[]>([]);
  const [itemParam, setItemParam, ready] = useQueryParam('item');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Set when the queue itself could not load. The count is hidden then: "0 waiting" would be false. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  /** Items waiting for a reject note, or null when the note box is closed. */
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const [note, setNote] = useState('');
  const noteRef = useRef<HTMLTextAreaElement>(null);

  // The address bar names the open item (?item=). With no link, the first one is open.
  const index = indexForItem(items, itemParam);
  const current = index >= 0 ? items[index] : undefined;
  const missing = ready && !loading && !loadError && !!itemParam && !current;
  const go = useCallback((i: number) => setItemParam(items[i]?.id ?? null), [items, setItemParam]);

  const load = useCallback(async () => {
    setError(null);
    try {
      // Items in an undo hold are not on the server's side yet: keep them off the screen and out of the count.
      const data = withoutHeld((await api.moderationQueue()).data);
      setItems(data);
      setWaiting(data.length);
      setLoadError(null);
      setSelected((s) => new Set([...s].filter((id) => data.some((i) => i.id === id))));
    } catch (e) {
      setWaiting(null);
      setLoadError(e instanceof ApiError ? e.message : 'Could not load the queue.');
    } finally {
      setLoading(false);
    }
  }, [api, setWaiting]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  /** Selected items, or the current one when nothing is selected. */
  const targets = useCallback(() => (selected.size ? [...selected] : current ? [current.id] : []), [selected, current]);

  // The hold outlives this page, so its callbacks reach the screen through refs (a no-op once unmounted).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const setItemsRef = useRef(setItems);
  setItemsRef.current = setItems;
  const setWaitingRef = useRef(setWaiting);
  setWaitingRef.current = setWaiting;

  /** Takes the items off the screen now. The server is called after the 8 s hold, unless Undo. */
  const decide = useCallback(
    (ids: string[], verdict: 'approve' | 'reject', why?: string) => {
      const fresh = ids.filter((id) => !isHeld(id));
      if (!fresh.length) return;
      setError(null);
      const { restore } = holdDecision(items, fresh);
      const next = afterRemoval(items, new Set(fresh), current?.id);
      setItems(next.items);
      setWaiting(next.items.length);
      // Keep the link in step with the open item, once a link exists.
      if (itemParam || next.items.length === 0) setItemParam(next.items[next.index]?.id ?? null);
      setSelected((s) => new Set([...s].filter((id) => !fresh.includes(id))));
      const put = (rs: typeof restore) => {
        setItemsRef.current((cur) => {
          const out = restoreItems(cur, rs);
          setWaitingRef.current(out.length);
          return out;
        });
      };
      const n = fresh.length;
      scheduleDecision({
        ids: fresh,
        text: `${n} ${n === 1 ? 'photo' : 'photos'} ${verdict === 'approve' ? 'approved' : 'rejected'}. Not saved yet.`,
        call: (id) => (verdict === 'approve' ? api.approve(id) : api.reject(id, why ?? '')),
        // 404: someone else already decided it. It stays gone.
        isGone: (e) => e instanceof ApiError && e.status === 404,
        errorText: (e) => (e instanceof ApiError ? e.message : 'Something went wrong.'),
        onUndo: () => {
          put(restore);
          if (mounted.current) setItemParam(fresh[0]);
          if (verdict === 'reject') {
            // Give the typed note back; the person can reject again or cancel.
            setNote(why ?? '');
            setRejecting(fresh);
          }
        },
        onSettled: ({ failed, failure }) => {
          if (failed.length) put(restore.filter((r) => failed.includes(r.item.id)));
          if (failure) setError(failure);
        },
      });
    },
    [api, items, current, itemParam, setItemParam, setWaiting]
  );

  const startReject = useCallback(() => {
    const ids = targets();
    if (!ids.length) return;
    setNote('');
    setRejecting(ids);
    setTimeout(() => noteRef.current?.focus({ preventScroll: true }), 0);
  }, [targets]);

  const toggle = useCallback((id: string) => {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      const typing = !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || (el as HTMLElement).isContentEditable);
      if (rejecting) return;
      const action = actionFor(e, typing);
      if (!action) return;
      e.preventDefault();
      // A held key must not approve or reject a stack of photos nobody looked at.
      if (e.repeat && (action === 'approve' || action === 'reject')) return;
      if (action === 'next') go(move(index, items.length, 1));
      if (action === 'prev') go(move(index, items.length, -1));
      if (action === 'approve') decide(targets(), 'approve');
      if (action === 'reject') startReject();
      if (action === 'toggle' && current) toggle(current.id);
      if (action === 'toggleAll') setSelected((s) => toggleAll(items, s));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rejecting, items, index, go, decide, targets, startReject, toggle, current]);

  // While this photo is on screen: fetch the next 2 in full, and the next 6 as thumbnails (the list shows those).
  const nextFull = upcoming(items, index, 2).map((i) => i.preview_url).filter(Boolean).join(' ');
  useEffect(() => {
    for (const u of nextFull.split(' ')) if (u) new Image().src = u;
  }, [nextFull]);
  const nextThumbs = upcoming(items, index, 6).map((i) => i.id).join(' ');
  useEffect(() => {
    for (const id of nextThumbs.split(' ')) if (id) loadThumb(fetchThumb, id).catch(() => undefined);
  }, [nextThumbs, fetchThumb]);

  const count = selected.size || (current ? 1 : 0);
  const drawable = !!current?.preview_url && !!current.mime_type?.startsWith('image/') && !/hei[cf]|tiff/i.test(current.mime_type);

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-neutral-200 p-4 dark:border-neutral-800">
        <h1 className="text-xl font-semibold">Moderation</h1>
        <span className="text-sm text-neutral-600 dark:text-neutral-400">{loading || loadError ? '' : `${items.length} waiting`}</span>
        <button type="button" onClick={() => void load()} className="ml-auto min-h-11 px-3 text-sm font-medium text-brand underline dark:text-sky-400">
          Refresh
        </button>
        <button type="button" aria-expanded={showKeys} aria-controls="mod-keys" onClick={() => setShowKeys((v) => !v)} className="min-h-11 px-3 text-sm font-medium underline">
          Keys
        </button>
        {showKeys && (
          <p id="mod-keys" className="w-full text-xs text-neutral-500">
            Keys: ↑ ↓ or J K move · A approve · R reject · X select · Shift+X select all loaded · Undo works for 8 s. Approve and reject act on the selected items, or the open one.
          </p>
        )}
      </header>

      <div aria-live="polite" className="grid gap-3 px-4 empty:hidden">
        {loading && <Wait active message="Loading the queue" usually="Usually about 2 s." className="mt-3" scroll={false} />}
        {loadError && <Wait active={false} message="" error={loadError} onRetry={() => void load()} className="mt-3" />}
        {error && <p className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
      </div>

      {missing && (
        <div className="p-4">
          <NotFound what="upload" id={itemParam ?? ''} backHref="/moderation/" backLabel="Back to the queue" />
        </div>
      )}

      {!loading && !missing && items.length === 0 && !error && !loadError && (
        <div className="m-auto p-8 text-center">
          <p className="text-lg font-semibold">All caught up.</p>
          <p className="text-neutral-600 dark:text-neutral-400">No uploads are waiting for review.</p>
          <a href="/library/" className="mt-3 inline-flex min-h-11 items-center font-medium text-brand underline dark:text-sky-400">
            Open Library
          </a>
        </div>
      )}

      {items.length > 0 && !missing && (
        <div className="flex flex-wrap items-center gap-x-3 border-b border-neutral-200 px-4 dark:border-neutral-800">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              aria-label={`Select all ${items.length} loaded uploads`}
              checked={selectState(items, selected) === 'all'}
              ref={(el) => {
                if (el) el.indeterminate = selectState(items, selected) === 'some';
              }}
              onChange={() => setSelected((s) => toggleAll(items, s))}
              className="size-6"
            />
            Select all
          </label>
          <span className="text-sm text-neutral-600 dark:text-neutral-400">
            {selected.size} of {items.length} selected · loaded items only
          </span>
        </div>
      )}

      {items.length > 0 && !missing && (
        <div className="flex min-h-0 flex-1">
          <ul aria-label="Waiting for review" className="hidden w-80 shrink-0 overflow-y-auto border-r border-neutral-200 md:block dark:border-neutral-800">
            {items.map((item, i) => (
              <li key={item.id} className={`flex items-center gap-2 border-b border-neutral-100 px-3 dark:border-neutral-900 ${i === index ? 'bg-neutral-100 dark:bg-neutral-900' : ''}`}>
                <input
                  type="checkbox"
                  aria-label={`Select upload from ${when(item.created_at)}`}
                  checked={selected.has(item.id)}
                  onChange={() => toggle(item.id)}
                  className="size-5"
                />
                <button type="button" onClick={() => go(i)} aria-current={i === index ? 'true' : undefined} className="flex min-h-16 flex-1 items-center gap-3 text-left">
                  <ModThumb id={item.id} mime={item.mime_type} className="size-12" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm">Taken {formatWhen(item.captured_at)}</span>
                    <span className="truncate text-xs text-neutral-500">Uploaded {when(item.created_at)}</span>
                    <ScoreBadge item={item} />
                  </span>
                </button>
              </li>
            ))}
          </ul>

          {current && (
            <section aria-label="Open upload" className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 max-md:landscape:grid max-md:landscape:grid-cols-2 max-md:landscape:content-start">
              {drawable ? (
                // A fixed-height box, so the page does not jump. The small copy shows blurred until the full photo is drawn.
                <LoadingImage
                  key={current.id}
                  src={current.preview_url!}
                  alt={`Upload from ${when(current.created_at)}`}
                  fit="contain"
                  eager
                  placeholder={cachedThumb(current.id)}
                  className="h-[55dvh] w-full rounded-lg max-md:landscape:col-start-1 max-md:landscape:row-span-4 max-md:landscape:row-start-1 max-md:landscape:h-[calc(100dvh-8rem)]"
                />
              ) : (
                <Media
                  url={current.preview_url}
                  mime={current.mime_type}
                  alt={`Upload from ${when(current.created_at)}`}
                  className="max-h-[55dvh] w-full rounded-lg bg-neutral-100 object-contain max-md:landscape:col-start-1 max-md:landscape:row-span-4 max-md:landscape:row-start-1 max-md:landscape:max-h-[calc(100dvh-8rem)] dark:bg-neutral-900"
                />
              )}
              <div className={`flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-neutral-600 dark:text-neutral-400 ${side}`}>
                <IdChip id={current.id} label="Upload ID" />
                <CopyLink params={{ item: current.id }} />
                <span>
                  <strong className="font-medium text-neutral-900 dark:text-neutral-100">Taken:</strong> {formatWhen(current.captured_at)}
                </span>
                <span>
                  <strong className="font-medium text-neutral-900 dark:text-neutral-100">Uploaded:</strong> {when(current.created_at)}
                </span>
                <span>
                  <strong className="font-medium text-neutral-900 dark:text-neutral-100">Uploaded by:</strong> <span className="break-words [overflow-wrap:anywhere]">{uploaderLabel(current)}</span>
                </span>
                <span>{current.mime_type ?? 'unknown type'}</span>
                <span>{formatSize(current.size_bytes)}</span>
                <span className="md:hidden">
                  {index + 1} of {items.length}
                </span>
              </div>
              <div className={side}>
                <ScoreBars item={current} />
              </div>

              {rejecting ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!note.trim()) return;
                    const ids = rejecting;
                    setRejecting(null);
                    decide(ids, 'reject', note.trim());
                  }}
                  className="fixed inset-x-0 bottom-0 z-[55] grid gap-2 border-t border-neutral-200 bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl md:static md:z-auto md:border-0 md:bg-transparent md:p-0 md:shadow-none dark:border-neutral-800 dark:bg-neutral-950"
                >
                  <label htmlFor="note" className="text-sm font-medium">
                    Why reject {rejecting.length > 1 ? `these ${rejecting.length}` : 'this'}? The file is deleted after 8 s unless you tap Undo.
                  </label>
                  <textarea
                    id="note"
                    ref={noteRef}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && setRejecting(null)}
                    required
                    rows={2}
                    className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700 dark:bg-neutral-900"
                  />
                  <div className="flex gap-2">
                    <button type="submit" disabled={!note.trim()} className="min-h-12 flex-1 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">
                      Reject
                    </button>
                    <button type="button" onClick={() => setRejecting(null)} className="min-h-12 px-4 font-medium underline">
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div className={`sticky bottom-0 z-10 -mx-4 flex gap-2 border-t border-neutral-200 bg-white/95 px-4 py-3 md:static md:mx-0 md:border-0 md:bg-transparent md:p-0 dark:border-neutral-800 dark:bg-neutral-950/95 ${side}`}>
                  <button type="button" onClick={() => decide(targets(), 'approve')} className="min-h-12 flex-1 rounded-lg bg-emerald-700 px-4 font-semibold text-white">
                    Approve{count > 1 ? ` ${count}` : ''}
                  </button>
                  <button type="button" onClick={startReject} className="min-h-12 flex-1 rounded-lg border border-red-700 px-4 font-semibold text-red-700 dark:text-red-400">
                    Reject{count > 1 ? ` ${count}` : ''}
                  </button>
                </div>
              )}

              <div className={`flex justify-between md:hidden ${side}`}>
                <button type="button" onClick={() => go(move(index, items.length, -1))} disabled={index === 0} className="min-h-12 px-4 font-medium underline disabled:opacity-40">
                  ← Previous
                </button>
                <button type="button" onClick={() => go(move(index, items.length, 1))} disabled={index >= items.length - 1} className="min-h-12 px-4 font-medium underline disabled:opacity-40">
                  Next →
                </button>
              </div>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
