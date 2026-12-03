'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import { ApiError, type ReelRenderSummary } from '../lib/api';
import { reelDeleteConfirmText, reelLength, shortId } from '../lib/reels';

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-3 text-sm font-medium dark:border-neutral-700';

/** Copies `text` and says so for two seconds. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className={`${btn} justify-self-start`}
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => setDone('ok'), () => setDone('fail')).finally(() => setTimeout(() => setDone('idle'), 2000));
      }}
    >
      {done === 'ok' ? 'Copied' : done === 'fail' ? 'Could not copy' : label}
    </button>
  );
}

const PAGE = 20;

/** Every Reel made so far, newest first, 20 at a time: picture, time, kind, length, status, the error, Open and Delete. */
export default function ReelRecent({ onOpen, onDeleted, openId }: { onOpen: (id: string) => void; onDeleted?: (id: string) => void; openId?: string | null }) {
  const api = useApi();
  const [rows, setRows] = useState<ReelRenderSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .reelRenders(PAGE)
      .then((r) => {
        if (!live) return;
        setRows(r.data);
        setCursor(r.next_cursor ?? null);
      })
      .catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load recent Reels.'));
    return () => {
      live = false;
    };
  }, [api]);

  async function loadMore() {
    setBusy('more');
    setError(null);
    try {
      const r = await api.reelRenders(PAGE, cursor);
      setRows((cur) => [...(cur ?? []), ...r.data]);
      setCursor(r.next_cursor ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load more Reels.');
    } finally {
      setBusy(null);
    }
  }

  async function remove(r: ReelRenderSummary) {
    if (busy || !window.confirm(reelDeleteConfirmText(r.id))) return;
    setBusy(r.id);
    setError(null);
    try {
      await api.deleteReel(r.id);
      setRows((cur) => (cur ?? []).filter((x) => x.id !== r.id));
      onDeleted?.(r.id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not delete the Reel.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Recent Reels" className="grid gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
      <h2 className="text-sm font-semibold">Recent Reels</h2>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {rows && rows.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No Reels yet.</p>}
      <ul className="grid gap-1">
        {(rows ?? []).map((r) => (
          <li key={r.id} className={`flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm ${r.id === openId ? 'border-neutral-900 dark:border-neutral-100' : 'border-neutral-200 dark:border-neutral-800'}`}>
            {r.poster_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={r.poster_url} alt="" className="h-16 w-9 rounded object-cover" />
            ) : (
              <span aria-hidden className="grid h-16 w-9 place-items-center rounded bg-neutral-200 text-xs dark:bg-neutral-800">{r.kind === 'video' ? '▶' : '▤'}</span>
            )}
            <time dateTime={r.created_at} className="text-xs text-neutral-600 dark:text-neutral-400">{new Date(r.created_at).toLocaleString()}</time>
            <code title={r.id}>{shortId(r.id)}</code>
            <span className="text-xs">{r.kind === 'video' ? 'Video' : 'Slideshow'}{r.duration_ms ? ` · ${reelLength(r.duration_ms)}` : ''}</span>
            <span className="rounded-full border border-neutral-400 px-2 text-xs">{r.status}</span>
            {r.error && <span className="min-w-0 flex-1 truncate text-xs text-red-700 dark:text-red-300" title={r.error}>{r.error}</span>}
            <span className="ml-auto flex gap-2">
              <button type="button" className={btn} onClick={() => onOpen(r.id)}>Open</button>
              <button type="button" className={btn} disabled={busy !== null} onClick={() => void remove(r)} aria-label={`Delete Reel ${shortId(r.id)}`}>Delete</button>
            </span>
          </li>
        ))}
      </ul>
      {cursor && <button type="button" className={`${btn} justify-self-start`} disabled={busy !== null} onClick={() => void loadMore()}>{busy === 'more' ? 'Loading…' : 'Show older Reels'}</button>}
    </section>
  );
}
