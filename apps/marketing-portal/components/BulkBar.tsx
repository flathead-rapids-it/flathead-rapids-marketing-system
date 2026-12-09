'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AddToCollection from './AddToCollection';
import BulkConfirm from './BulkConfirm';
import { useLibraryContext, useShortcuts } from './LibraryContext';
import type { Asset, BulkRequest, createApi } from '../lib/api';
import type { ShortcutHandlers } from '../lib/shortcuts';
import { UNDO_MS, addable, bulkTags, outcomeText, runChunks, whyDisabled } from '../lib/selection';

type Api = ReturnType<typeof createApi>;
type Panel = null | 'add_tags' | 'remove_tags' | 'rating' | 'flag';

const btn = 'min-h-11 shrink-0 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';

/**
 * The bar at the bottom while photos are selected. Tag, rating and flag changes apply at once and show an
 * Undo button for 10 s. Delete asks first (BulkConfirm). More than 100 photos go in chunks of 100 with a
 * progress line and a Stop button. The server answers per photo, so a failure never hides which ones.
 */
export default function BulkBar({ assets, api, canHide, hiddenView, collection = '', onChanged }: { assets: Asset[]; api: Api; canHide: boolean; hiddenView: boolean; collection?: string; onChanged: () => void }) {
  const { selecting, selected, setSelecting, toggle, clear } = useLibraryContext();
  const [panel, setPanel] = useState<Panel>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [undo, setUndo] = useState<BulkRequest[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const stop = useRef(false);

  // The Undo button goes away after 10 s.
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo]);

  // Leaving the mode (or the hidden list) closes everything.
  useEffect(() => {
    if (!selecting) {
      setPanel(null);
      setConfirm(false);
    }
  }, [selecting]);

  const ids = useMemo(() => [...selected], [selected]);
  const chosen = useMemo(() => assets.filter((a) => selected.has(a.id)), [assets, selected]);

  const go = useCallback(
    async (verb: string, make: (part: string[]) => BulkRequest, after?: () => void) => {
      if (busy || !ids.length) return;
      setBusy(true);
      setMessage(null);
      setUndo(null);
      stop.current = false;
      try {
        const o = await runChunks(ids, (part) => api.bulk(make(part)), { shouldStop: () => stop.current, onProgress: (done, total) => setProgress({ done, total }) });
        setMessage(outcomeText(verb, o));
        if (o.undo.length) setUndo(o.undo);
        after?.();
      } finally {
        setBusy(false);
        setProgress(null);
        onChanged();
      }
    },
    [api, busy, ids, onChanged]
  );

  const applyRating = useCallback((rating: number) => go('Rating set', (part) => ({ action: 'set_rating', ids: part, rating })), [go]);
  const applyFlag = useCallback((flag: 'pick' | 'reject' | null) => go('Flag set', (part) => ({ action: 'set_flag', ids: part, flag })), [go]);

  async function runUndo() {
    const bodies = undo;
    if (!bodies || busy) return;
    setUndo(null);
    setBusy(true);
    try {
      for (const b of bodies) await api.bulk(b);
      setMessage('Undone.');
    } catch {
      setMessage('Could not undo everything. Check the photos.');
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  // Keys 1 to 5, 0, P, X, U change the whole selection. A photo that is open (U2) answers first.
  const handlers = useMemo<ShortcutHandlers>(
    () =>
      selecting && ids.length
        ? { rate: (a) => void applyRating(a.value), flag: (a) => void applyFlag(a.value) }
        : {},
    [selecting, ids.length, applyRating, applyFlag]
  );
  useShortcuts(handlers);

  if (hiddenView || (!selecting && !message)) return null;

  const count = ids.length;
  const off = busy || !count;
  const why = whyDisabled({ busy, count, canHide });
  const toast = message && (
    <div role="status" className={`flex items-center justify-between gap-3 rounded-lg bg-neutral-900 p-3 text-sm text-white ${selecting ? '' : 'fixed inset-x-2 bottom-[calc(var(--tabbar-h)+0.5rem)] z-30 mx-auto max-w-xl md:bottom-4'}`}>
      <span className="min-w-0 [overflow-wrap:anywhere]">{message}</span>
          <span className="flex shrink-0 items-center gap-1">
            {undo && (
              <button type="button" onClick={() => void runUndo()} className="min-h-11 rounded-md bg-white px-3 font-semibold text-neutral-900">
                Undo
              </button>
            )}
        <button type="button" onClick={() => (setMessage(null), setUndo(null))} aria-label="Dismiss" className="min-h-11 min-w-11">
          <span aria-hidden="true">×</span>
        </button>
      </span>
    </div>
  );
  return (
    <>
      {!selecting && toast}
      {selecting && (
        // Phone: sits on top of the tab bar (MobileNav, z-50), which already pads the home bar. Desktop: right of the side menu.
        <div role="region" aria-label="Selected photos" className="fixed inset-x-0 bottom-[var(--tabbar-h)] z-30 grid max-h-[60dvh] gap-2 overflow-y-auto border-t border-neutral-300 bg-white p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] md:bottom-0 md:left-56 md:pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-neutral-700 dark:bg-neutral-950">
          {toast}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p aria-live="polite" className="text-sm font-medium">
              {count} selected
              {progress ? ` · sending ${progress.done} of ${progress.total}` : ''}
              {note ? ` · ${note}` : ''}
            </p>
            <div className="flex gap-2">
              {busy && progress && (
                <button type="button" onClick={() => (stop.current = true)} className={btn}>
                  Stop
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const { add, cut } = addable(selected, assets.map((a) => a.id));
                  add.forEach(toggle);
                  setNote(cut ? 'limit is 500' : null);
                }}
                className={btn}
              >
                Select all loaded
              </button>
              <button type="button" disabled={busy || !count} onClick={() => (clear(), setNote(null))} className={btn}>
                Clear
              </button>
              <button type="button" disabled={busy} onClick={() => (setSelecting(false), setNote(null))} className={`${btn} font-semibold`}>
                Done
              </button>
            </div>
          </div>
          {/* Wraps instead of scrolling sideways, so every action is in view. Disabled ones say why below. */}
          <div role="group" aria-label="Actions for the selected photos" aria-describedby={why ? 'bulk-why' : undefined} className="flex flex-wrap gap-2">
            <button type="button" disabled={off} aria-expanded={panel === 'add_tags'} onClick={() => (setTyped(''), setPanel(panel === 'add_tags' ? null : 'add_tags'))} className={btn}>
              Add tags
            </button>
            <button type="button" disabled={off} aria-expanded={panel === 'remove_tags'} onClick={() => (setTyped(''), setPanel(panel === 'remove_tags' ? null : 'remove_tags'))} className={btn}>
              Remove tags
            </button>
            <button type="button" disabled={off} aria-expanded={panel === 'rating'} onClick={() => setPanel(panel === 'rating' ? null : 'rating')} className={btn}>
              Rating
            </button>
            <button type="button" disabled={off} aria-expanded={panel === 'flag'} onClick={() => setPanel(panel === 'flag' ? null : 'flag')} className={btn}>
              Flag
            </button>
            <AddToCollection ids={ids} collection={collection} api={api} disabled={off} onMessage={(t) => (setMessage(t), setUndo(null))} onChanged={onChanged} />
            <button type="button" disabled={off || !canHide} onClick={() => setConfirm(true)} className={`${btn} border-red-700 text-red-700 dark:border-red-300 dark:text-red-300`}>
              Delete
            </button>
          </div>
          {why && (
            <p id="bulk-why" className="text-sm text-neutral-600 dark:text-neutral-400">
              {why}
            </p>
          )}
          {(panel === 'add_tags' || panel === 'remove_tags') && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const tags = bulkTags(typed);
                if (!tags.length) return;
                const action = panel;
                void go(action === 'add_tags' ? 'Tags added' : 'Tags removed', (part) => ({ action, ids: part, tags }), () => setTyped(''));
              }}
            >
              <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={panel === 'add_tags' ? 'Tags to add' : 'Tags to remove'} placeholder="goal, spring 2026" autoCapitalize="none" className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-300 px-3 dark:border-neutral-700 dark:bg-neutral-900" />
              <button type="submit" disabled={busy || !bulkTags(typed).length} className={`${btn} bg-brand font-semibold text-white`}>
                Apply
              </button>
            </form>
          )}
          {panel === 'rating' && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Set rating">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" disabled={busy} onClick={() => void applyRating(n)} className={btn}>
                  {n} ★
                </button>
              ))}
              <button type="button" disabled={busy} onClick={() => void applyRating(0)} className={btn}>
                No rating
              </button>
            </div>
          )}
          {panel === 'flag' && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Set flag">
              <button type="button" disabled={busy} onClick={() => void applyFlag('pick')} className={btn}>
                Pick
              </button>
              <button type="button" disabled={busy} onClick={() => void applyFlag('reject')} className={btn}>
                Reject
              </button>
              <button type="button" disabled={busy} onClick={() => void applyFlag(null)} className={btn}>
                Clear flag
              </button>
            </div>
          )}
        </div>
      )}
      {confirm && (
        <BulkConfirm
          count={count}
          preview={chosen}
          busy={busy}
          onCancel={() => setConfirm(false)}
          onConfirm={() =>
            void go('Deleted', (part) => ({ action: 'hide', ids: part }), () => {
              setConfirm(false);
              clear();
              setSelecting(false);
            })
          }
        />
      )}
    </>
  );
}
