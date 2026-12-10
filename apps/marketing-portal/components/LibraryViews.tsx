'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import NotFound from './NotFound';
import Wait from './Wait';
import { useQueryParam } from './useQueryParam';
import { ApiError, type SavedView } from '../lib/api';
import { holdDelete, withHeld, withoutHeld, withoutId } from '../lib/heldDelete';
import { MAX_VIEW_NAME, canSaveView, droppedNote, sanitizeViewQuery, viewLabel } from '../lib/views';

/** `query` is the current address-bar query string (filters only). `onLoad` applies a saved query string. */
export type LibraryViewsProps = { query: string; onLoad: (query: string) => void; admin: boolean };

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';

/**
 * Saved views: a name plus the filters in the address bar. Loading one sets the filters, so the address bar
 * shows them and can be copied. A link with ?view=<id> loads that view once and then drops the param.
 */
export default function LibraryViews({ query, onLoad, admin }: LibraryViewsProps) {
  const api = useApi();
  const [viewParam, setViewParam, paramReady] = useQueryParam('view');
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<SavedView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Views deleted but not saved yet (the 8 s Undo hold).
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      setViews((await api.views()).data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the saved views.');
    }
  }, [api]);

  useEffect(() => {
    if ((open || viewParam) && views === null && !error) void refresh();
  }, [open, viewParam, views, error, refresh]);

  const load = useCallback(
    (v: SavedView) => {
      const { query: q, dropped } = sanitizeViewQuery(v.query, admin);
      setNote(droppedNote(dropped));
      onLoad(q);
    },
    [admin, onLoad]
  );

  // A link with ?view=<id>: load it once, then drop the param so later filter changes do not leave a stale id.
  useEffect(() => {
    if (!paramReady || !viewParam || views === null) return;
    const v = views.find((x) => x.id === viewParam);
    if (v) {
      load(v);
      setMissing(null);
    } else setMissing(viewParam);
    setViewParam(null);
  }, [paramReady, viewParam, views, load, setViewParam]);

  async function run(job: () => Promise<unknown>, fail: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await job();
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : fail);
    } finally {
      setBusy(false);
    }
  }

  function hold(v: SavedView) {
    setHeld((h) => withHeld(h, v.id));
    holdDelete({
      text: `Saved view "${v.name}" deleted.`,
      name: v.name,
      commit: () => api.deleteView(v.id),
      onCommitted: () => {
        void refresh().finally(() => setHeld((h) => withoutId(h, v.id)));
      },
      onRestore: () => setHeld((h) => withoutId(h, v.id)),
    });
  }

  const visible = views ? withoutHeld(views, held) : null;

  return (
    <div className="mb-3">
      {missing && (
        <div className="mb-3">
          <NotFound what="view" id={missing} kind="not_found" backHref="/library/" backLabel="Back to Library" />
        </div>
      )}
      {note && (
        <p role="status" className="mb-3 rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">
          {note}
        </p>
      )}
      <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium">Saved views{visible && visible.length ? ` (${visible.length})` : ''}</summary>
        <div className="grid gap-3 pt-2">
          {error && <Wait active={false} message="" error={error} onRetry={() => void refresh()} scroll={false} />}
          <form
            className="grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-center"
            onSubmit={(e) => {
              e.preventDefault();
              const n = name.trim();
              if (!n || !canSaveView(query)) return;
              void run(async () => {
                await api.createView(n, query, shared);
                setName('');
                setShared(false);
              }, 'Could not save the view.');
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value.slice(0, MAX_VIEW_NAME))} aria-label="Name for this view" placeholder="Name this view" className="min-h-11 min-w-0 rounded-md border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900" />
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} className="size-5" />
              Share with the team
            </label>
            <button type="submit" disabled={busy || !name.trim() || !canSaveView(query)} className={`${btn} bg-brand font-semibold text-white`}>
              Save view
            </button>
          </form>
          {!canSaveView(query) && <p className="text-sm text-neutral-600 dark:text-neutral-400">Set a filter, search or sort first. Then you can save it.</p>}
          {visible && visible.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No saved views yet.</p>}
          {visible && visible.length > 0 && (
            <ul className="grid gap-2">
              {visible.map((v) => (
                <li key={v.id} className="grid gap-2 rounded-lg border border-neutral-200 p-2 dark:border-neutral-800">
                  <button type="button" onClick={() => load(v)} className="min-h-11 text-left font-medium [overflow-wrap:anywhere]">
                    {viewLabel(v)}
                  </button>
                  <div className="flex flex-wrap items-center gap-2">
                    <IdChip id={v.id} label="View ID" />
                    <CopyLink params={{ view: v.id }} />
                    {(v.mine || admin) && (
                      <>
                        <button type="button" disabled={busy} onClick={() => void run(() => api.patchView(v.id, { shared: !v.shared }), 'Could not change sharing.')} className={btn}>
                          {v.shared ? 'Stop sharing' : 'Share'}
                        </button>
                        <button
                          type="button"
                          onClick={() => hold(v)}
                          className={`${btn} border-red-700 text-red-700 dark:border-red-300 dark:text-red-300`}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </div>
  );
}
