'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import Media from './Media';
import ScoreBars, { ScoreBadge } from './ScoreBars';
import { ApiError, type ModerationItem } from '../lib/api';
import { actionFor, afterRemoval, move } from '../lib/review';
import { formatSize, formatWhen, uploaderLabel } from '../lib/library';

// Preview links work for 5 minutes. Refresh the queue before they run out.
const REFRESH_MS = 4 * 60 * 1000;

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export default function ModerationQueue() {
  const api = useApi();
  const [items, setItems] = useState<ModerationItem[]>([]);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  /** Items waiting for a reject note, or null when the note box is closed. */
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const [note, setNote] = useState('');
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const currentIdRef = useRef<string | undefined>(undefined);

  const current = items[index];
  currentIdRef.current = current?.id;

  const load = useCallback(async () => {
    setError(null);
    try {
      const { data } = await api.moderationQueue();
      setItems(data);
      // Stay on the same item after a refresh when it is still there.
      const at = data.findIndex((i) => i.id === currentIdRef.current);
      setIndex(at >= 0 ? at : 0);
      setSelected((s) => new Set([...s].filter((id) => data.some((i) => i.id === id))));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the queue.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  /** Selected items, or the current one when nothing is selected. */
  const targets = useCallback(() => (selected.size ? [...selected] : current ? [current.id] : []), [selected, current]);

  const decide = useCallback(
    async (ids: string[], verdict: 'approve' | 'reject', why?: string) => {
      if (!ids.length) return;
      setBusy(true);
      setError(null);
      const done = new Set<string>();
      let failure: string | null = null;
      for (const id of ids) {
        try {
          if (verdict === 'approve') await api.approve(id);
          else await api.reject(id, why ?? '');
          done.add(id);
        } catch (e) {
          // 404: someone else already decided it. Drop it from the list too.
          if (e instanceof ApiError && e.status === 404) done.add(id);
          else failure = e instanceof ApiError ? e.message : 'Something went wrong.';
        }
      }
      const next = afterRemoval(items, done, current?.id);
      setItems(next.items);
      setIndex(next.index);
      setSelected((s) => new Set([...s].filter((id) => !done.has(id))));
      setMessage(`${done.size} ${verdict === 'approve' ? 'approved and sent to the library' : 'rejected and deleted'}.`);
      if (failure) setError(failure);
      setBusy(false);
    },
    [api, items, current]
  );

  const startReject = useCallback(() => {
    const ids = targets();
    if (!ids.length) return;
    setNote('');
    setRejecting(ids);
    setTimeout(() => noteRef.current?.focus(), 0);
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
      if (busy || rejecting) return;
      const action = actionFor(e, typing);
      if (!action) return;
      e.preventDefault();
      if (action === 'next') setIndex((i) => move(i, items.length, 1));
      if (action === 'prev') setIndex((i) => move(i, items.length, -1));
      if (action === 'approve') void decide(targets(), 'approve');
      if (action === 'reject') startReject();
      if (action === 'toggle' && current) toggle(current.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, rejecting, items.length, decide, targets, startReject, toggle, current]);

  const count = selected.size || (current ? 1 : 0);

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-neutral-200 p-4 dark:border-neutral-800">
        <h1 className="text-xl font-semibold">Moderation</h1>
        <span className="text-sm text-neutral-600 dark:text-neutral-400">{loading ? 'Loading…' : `${items.length} waiting`}</span>
        <button type="button" onClick={() => void load()} className="ml-auto min-h-11 px-3 text-sm font-medium text-brand underline dark:text-sky-400">
          Refresh
        </button>
        <p className="hidden w-full text-xs text-neutral-500 lg:block">
          Keys: ↑ ↓ or J K move · A approve · R reject · X select. Approve and reject act on the selected items, or the open one.
        </p>
      </header>

      <div aria-live="polite" className="px-4">
        {error && <p className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
        {message && !error && <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">{message}</p>}
      </div>

      {!loading && items.length === 0 && !error && (
        <div className="m-auto p-8 text-center">
          <p className="text-lg font-semibold">All clear</p>
          <p className="text-neutral-600 dark:text-neutral-400">No uploads are waiting for review.</p>
        </div>
      )}

      {items.length > 0 && (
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
                <button type="button" onClick={() => setIndex(i)} aria-current={i === index ? 'true' : undefined} className="flex min-h-16 flex-1 items-center gap-3 text-left">
                  <Media url={item.preview_url} mime={item.mime_type} alt="" thumb className="size-12 shrink-0 rounded" />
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
            <section aria-label="Open upload" className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
              <Media
                url={current.preview_url}
                mime={current.mime_type}
                alt={`Upload from ${when(current.created_at)}`}
                className="max-h-[60dvh] w-full rounded-lg bg-neutral-100 object-contain dark:bg-neutral-900"
              />
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-neutral-600 dark:text-neutral-400">
                <span>
                  <strong className="font-medium text-neutral-900 dark:text-neutral-100">Taken:</strong> {formatWhen(current.captured_at)}
                </span>
                <span>
                  <strong className="font-medium text-neutral-900 dark:text-neutral-100">Uploaded:</strong> {when(current.created_at)}
                </span>
                <span>
                  <strong className="font-medium text-neutral-900 dark:text-neutral-100">Uploaded by:</strong> <span className="break-all">{uploaderLabel(current)}</span>
                </span>
                <span>{current.mime_type ?? 'unknown type'}</span>
                <span>{formatSize(current.size_bytes)}</span>
                <span className="md:hidden">
                  {index + 1} of {items.length}
                </span>
              </div>
              <ScoreBars item={current} />

              {rejecting ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!note.trim()) return;
                    const ids = rejecting;
                    setRejecting(null);
                    void decide(ids, 'reject', note.trim());
                  }}
                  className="grid gap-2"
                >
                  <label htmlFor="note" className="text-sm font-medium">
                    Why reject {rejecting.length > 1 ? `these ${rejecting.length}` : 'this'}? The file is deleted.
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
                    <button type="submit" disabled={!note.trim() || busy} className="min-h-12 flex-1 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">
                      Reject and delete
                    </button>
                    <button type="button" onClick={() => setRejecting(null)} className="min-h-12 px-4 font-medium underline">
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void decide(targets(), 'approve')} className="min-h-12 flex-1 rounded-lg bg-emerald-700 px-4 font-semibold text-white disabled:opacity-50">
                    Approve{count > 1 ? ` ${count}` : ''}
                  </button>
                  <button type="button" disabled={busy} onClick={startReject} className="min-h-12 flex-1 rounded-lg border border-red-700 px-4 font-semibold text-red-700 disabled:opacity-50 dark:text-red-400">
                    Reject{count > 1 ? ` ${count}` : ''}
                  </button>
                </div>
              )}

              <div className="flex justify-between md:hidden">
                <button type="button" onClick={() => setIndex((i) => move(i, items.length, -1))} disabled={index === 0} className="min-h-12 px-4 font-medium underline disabled:opacity-40">
                  ← Previous
                </button>
                <button type="button" onClick={() => setIndex((i) => move(i, items.length, 1))} disabled={index >= items.length - 1} className="min-h-12 px-4 font-medium underline disabled:opacity-40">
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
