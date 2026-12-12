'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from './Shell';
import Wait from './Wait';
import IdChip from './IdChip';
import LoadingImage from './LoadingImage';
import { BottomSheet } from './BottomSheet';
import { useReveal } from './useReveal';
import { BusyButton, danger, msg, primary, secondary } from './ui';
import { ApiError, type ReelDraftSummary, type ReelRenderSummary } from '../lib/api';
import { dropDraft, listDrafts, savedAgo } from '../lib/reel-draft';
import { canDelete, deletePlan, deleteProgress, deleteText, draftRows, isAlreadyGone, renderRows, rowKey, sortRows, type DraftRow } from '../lib/reel-drafts-list';

const TONE: Record<DraftRow['tone'], string> = {
  wait: 'bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
  bad: 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100',
  grey: 'bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
  good: 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100',
};
/** Pages of 20 unfinished-Reel candidates read from the Reel list. shortcut: a failed Reel older than 100 Reels is not shown; add a server filter then. */
const RENDER_PAGES = 5;

const localDrafts = () => {
  try {
    return listDrafts(window.localStorage);
  } catch {
    return [];
  }
};

/** /reels/?view=drafts: every unfinished Reel in one list, with Open and Delete, one at a time or many. */
export default function ReelDrafts() {
  const api = useApi();
  const [rows, setRows] = useState<DraftRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<DraftRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  const [progress, setProgress] = useState(0);
  const [noteAt, setNoteAt] = useState(0);
  const noteRef = useRef<HTMLDivElement>(null);
  // The result of a delete can be far above the list the person is looking at: bring it into view and focus it.
  useReveal(noteRef, noteAt, { focus: true });

  useEffect(() => {
    let live = true;
    setError(null);
    (async () => {
      let drafts: ReelDraftSummary[] = [];
      let draftsErr: unknown = null;
      try {
        drafts = (await api.reelDrafts()).data;
      } catch (e) {
        draftsErr = e; // an older Studio has no drafts route: show the ones on this device
      }
      const renders: ReelRenderSummary[] = [];
      let cursor: string | null | undefined;
      for (let i = 0; i < RENDER_PAGES; i++) {
        const r = await api.reelRenders(20, cursor);
        renders.push(...r.data);
        cursor = r.next_cursor;
        if (!cursor) break;
      }
      if (!live) return;
      setRows(sortRows([...draftRows(drafts, localDrafts()), ...renderRows(renders)]));
      setNote(draftsErr ? 'Drafts on other devices could not be loaded. Showing this device only.' : null);
    })().catch((e) => live && setError(msg(e, 'Could not load the drafts.')));
    return () => {
      live = false;
    };
  }, [api, tries]);

  const toggle = (k: string) => setPicked((cur) => {
    const n = new Set(cur);
    if (!n.delete(k)) n.add(k);
    return n;
  });
  const chosen = useMemo(() => (rows ?? []).filter((r) => picked.has(rowKey(r))), [rows, picked]);
  const allKeys = useMemo(() => (rows ?? []).filter(canDelete).map(rowKey), [rows]);

  const remove = useCallback(async (list: DraftRow[]) => {
    setBusy(true);
    setProgress(0);
    const failed: DraftRow[] = [];
    const reasons: string[] = [];
    let n = 0;
    for (const r of list) {
      const plan = deletePlan(r);
      try {
        // The server first: if it fails the row stays, so the copy on this device must stay too.
        if (plan.remote) {
          if (r.type === 'draft') await api.deleteReelDraft(r.id);
          else await api.deleteReel(r.id);
        }
        if (plan.local) {
          try { dropDraft(window.localStorage, r.id); } catch { /* storage blocked: nothing to drop */ }
        }
      } catch (e) {
        if (e instanceof ApiError && isAlreadyGone(e.status, r.type)) {
          if (plan.local) {
            try { dropDraft(window.localStorage, r.id); } catch { /* storage blocked */ }
          }
        } else {
          failed.push(r);
          reasons.push(`${r.title}: ${msg(e, 'could not delete')}`);
        }
      }
      setProgress(++n);
    }
    // Take the deleted rows out at once. No reload: it would show old rows again and hide the result.
    const gone = new Set(list.filter((r) => !failed.includes(r)).map(rowKey));
    setRows((cur) => (cur ? cur.filter((r) => !gone.has(rowKey(r))) : cur));
    setBusy(false);
    setConfirm(null);
    setPicked(new Set(failed.map(rowKey))); // failed rows stay selected: Retry is one tap
    setNote(failed.length ? `${list.length - failed.length} deleted. Not deleted: ${reasons.join(' ')}` : `${list.length} deleted.`);
    setNoteAt((x) => x + 1);
  }, [api]);

  if (error && !rows) return <Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} />;
  if (!rows) return <Wait active message="Loading your drafts" usually="This takes a few seconds." scroll={false} />;

  return (
    <section aria-label="Drafts" className="grid gap-3">
      <p className="text-sm text-neutral-600 dark:text-neutral-400">Reels you started but did not finish, Reels still making, and Reels that failed.</p>
      {error && <Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} />}
      {note && <div ref={noteRef} role="status" className="scroll-mt-16 rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">{note}</div>}
      {rows.length === 0 && <p className="text-neutral-600 dark:text-neutral-400">No drafts. Start a Reel and it is saved here as you go.</p>}
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={secondary} onClick={() => setPicked(new Set(picked.size === allKeys.length ? [] : allKeys))} disabled={!allKeys.length}>
            {picked.size === allKeys.length && allKeys.length ? 'Clear selection' : 'Select all'}
          </button>
        </div>
      )}
      <ul className="grid gap-3 pb-2 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => {
          const k = rowKey(r);
          const can = canDelete(r);
          return (
            <li key={k} className="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
              <div className="flex gap-3">
                <label className="grid min-h-11 min-w-11 place-items-center">
                  <input type="checkbox" className="size-5" checked={picked.has(k)} disabled={!can} onChange={() => toggle(k)} aria-label={`Select ${r.title}`} />
                </label>
                <span className="relative block aspect-[9/16] w-16 shrink-0 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
                  {r.cover ? <LoadingImage src={r.cover} alt="" className="size-full" compact /> : <span aria-hidden className="grid size-full place-items-center text-xl">{r.type === 'draft' ? '✎' : '▶'}</span>}
                </span>
                <div className="grid min-w-0 flex-1 content-start gap-1">
                  <span className="font-medium [overflow-wrap:anywhere]">{r.title}</span>
                  <span className={`w-fit rounded px-2 py-0.5 text-xs font-medium ${TONE[r.tone]}`}>{r.status}</span>
                  {r.note && <span className="text-xs text-neutral-600 [overflow-wrap:anywhere] dark:text-neutral-400">{r.note}</span>}
                  <span className="text-xs text-neutral-600 dark:text-neutral-400">{r.type === 'draft' ? 'Last edited' : 'Started'} {savedAgo(r.at)}</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <IdChip id={r.id} label={r.type === 'draft' ? 'Draft ID' : 'Reel ID'} />
                <Link href={r.href} className={`${primary} grid flex-1 place-items-center sm:flex-none`}>Open</Link>
                <button type="button" className={`${secondary} flex-1 sm:flex-none`} disabled={!can || busy} aria-describedby={can ? undefined : `why-${k}`} onClick={() => setConfirm([r])}>Delete</button>
              </div>
              {!can && <p id={`why-${k}`} className="text-xs text-neutral-600 dark:text-neutral-400">Still being made. It can be deleted when it finishes or after 20 minutes.</p>}
            </li>
          );
        })}
      </ul>
      {chosen.length > 0 && (
        <div className="sticky bottom-[var(--tabbar-h)] z-10 -mx-4 flex items-center gap-2 border-t border-neutral-200 bg-white/95 px-4 py-2 md:bottom-0 md:pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950/95" data-bulk-bar>
          <span className="min-w-0 flex-1 text-sm font-medium">{chosen.length} selected</span>
          <button type="button" className={secondary} onClick={() => setPicked(new Set())} disabled={busy}>Clear</button>
          <button type="button" className={danger} disabled={busy} onClick={() => setConfirm(chosen)}>Delete ({chosen.length})</button>
        </div>
      )}
      {confirm && (
        <BottomSheet label="Delete" initialFocus="last" onClose={() => !busy && setConfirm(null)}>
          <h2 className="text-lg font-semibold">Delete {confirm.length === 1 ? 'this item' : `${confirm.length} items`}?</h2>
          <p>{deleteText(confirm)}</p>
          {busy && <p role="status" className="text-sm font-medium">{deleteProgress(progress, confirm.length)}</p>}
          <div className="flex gap-2">
            <BusyButton variant="danger" className="flex-1" busy={busy} busyLabel="Deleting…" onClick={() => void remove(confirm)}>Delete for good</BusyButton>
            <button type="button" className={secondary} disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
          </div>
        </BottomSheet>
      )}
    </section>
  );
}
