'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import IdChip from '../IdChip';
import LoadingImage from '../LoadingImage';
import { useApi } from '../Shell';
import { useRender } from '../CampaignReel';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, secondary } from '../ui';
import { ReelPickerDialog, useReelPickOpen } from '../reel/ReelPicker';
import ReelSection from './ReelSection';
import { useObjApi } from './useObjApi';
import type { ReelRenderSummary } from '../../lib/api';
import { reelCardState } from '../../lib/campaigns';
import { reelTitle } from '../../lib/reel-library';
import { usedInLabel } from '../../lib/reel-picker';
import { ATTACHED_LABEL, UNDO_MS, attachProblem, attachedState, chooseBody, pickWarning, reelLockedReason, restoreBody, type AttachedState } from '../../lib/reel-attach';
import type { Item, ItemReel } from '../../lib/objectives';

const TONE: Record<AttachedState, string> = {
  ready: 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100',
  making: 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100',
  failed: 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100',
  missing: 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100',
  unknown: '',
};

type Undo = { row: ItemReel; text: string };
type Confirm = { renderId: string; text: string };

/**
 * The Reel of a post: a card (poster, title, state, ID, how many posts hold it), the buttons to choose, change or remove it,
 * and under them the player and the music. Choosing opens the Reel picker (?pick=reel). Change and Remove give an 8 second Undo.
 * The Reel only changes while the post is a draft; otherwise the card says why.
 */
export default function ReelAttach({ objectiveId, item, canWrite, isAdmin, editable, prepare, version, onChanged, onReload }: {
  objectiveId: string;
  item: Item;
  canWrite: boolean;
  isAdmin: boolean;
  /** Draft of an open objective, and the person may write. */
  editable: boolean;
  /** Saves unsaved text first. Throws when it cannot, so a Reel change never races a caption save. */
  prepare: () => Promise<void>;
  /** The post's latest version (updated_at), read when a call is made. */
  version: () => string | undefined;
  /** The post changed on the server: load it again. */
  onChanged: () => void;
  /** Load the post again and drop the "someone else changed it" panel. */
  onReload: () => Promise<void>;
}) {
  const api = useApi();
  const obj = useObjApi();
  const reel = item.reel;
  const renderId = reel?.render_id ?? '';
  const state0 = attachedState(reel);
  const gone = state0 === 'missing';
  const { render, error: renderError } = useRender(gone ? '' : renderId);
  const live: AttachedState = render ? (({ ready: 'ready', processing: 'making', failed: 'failed' } as const)[reelCardState(render.status)]) : state0;

  const [open, setOpen] = useReelPickOpen();
  const [poster, setPoster] = useState<ReelRenderSummary | null>(null);
  const [removing, setRemoving] = useState(false);
  const [working, setWorking] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [at, setAt] = useState(0);
  const slot = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Whatever a click leaves under the buttons (a note, Undo, a question, an error) is brought into view.
  useReveal(slot, at);
  const said = (s: { note?: string | null; problem?: string | null; undo?: Undo | null; stale?: boolean; confirm?: Confirm | null }) => {
    setNote(s.note ?? null);
    setProblem(s.problem ?? null);
    setStale(!!s.stale);
    setConfirm(s.confirm ?? null);
    clearTimeout(timer.current);
    setUndo(s.undo ?? null);
    if (s.undo) timer.current = setTimeout(() => setUndo(null), UNDO_MS);
    setAt((n) => n + 1);
  };

  // The poster comes from Studio, which only managers may read. Anyone else just gets no poster, and no error.
  useEffect(() => {
    setPoster(null);
    if (!canWrite || !renderId || gone) return;
    let on = true;
    api.reelRenders(50, null, { ids: [renderId] }).then((r) => on && setPoster(r.data.find((x) => x.id === renderId) ?? null)).catch(() => undefined);
    return () => { on = false; };
  }, [api, canWrite, renderId, gone]);

  const guarded = useCallback(async (fn: () => Promise<void>) => {
    setWorking(true);
    try { await fn(); } finally { setWorking(false); }
  }, []);

  /** Choose this Reel. Returns normally when the screen has dealt with the answer; throws a short text for the picker to show. */
  async function attach(rid: string, confirmed = false) {
    const prev = reel;
    try {
      await prepare();
    } catch (e) {
      throw new Error((e as Error).message || 'Your changes are not saved yet. Save them first.');
    }
    try {
      await obj.putReel(objectiveId, item.id, chooseBody(rid, version()), { confirm: confirmed });
    } catch (e) {
      const p = attachProblem(e);
      if (p.kind === 'stale') { setOpen(false); return said({ stale: true }); }
      if (p.kind === 'confirm') { setOpen(false); return said({ confirm: { renderId: rid, text: p.text } }); }
      throw new Error(p.text);
    }
    setOpen(false);
    said({ note: prev ? 'Reel changed.' : 'Reel attached.', undo: prev ? { row: prev, text: 'Undo' } : null });
    onChanged();
  }

  async function remove() {
    if (!reel) return;
    const prev = reel;
    setRemoving(true);
    try {
      await prepare();
      const row = await obj.removeReel(objectiveId, item.id, version());
      said({ note: 'Reel removed.', undo: { row: row?.render_id ? row : prev, text: 'Undo' } });
      onChanged();
    } catch (e) {
      const p = attachProblem(e);
      said(p.kind === 'stale' ? { stale: true } : { problem: p.text });
    } finally {
      setRemoving(false);
    }
  }

  async function undoNow() {
    if (!undo) return;
    const row = undo.row;
    await guarded(async () => {
      try {
        await prepare();
        // The whole row goes back, with its music and cover. confirm: the person already accepted this Reel once.
        await obj.putReel(objectiveId, item.id, restoreBody(row, version()), { confirm: true });
        said({ note: 'Back to how it was.' });
        onChanged();
      } catch (e) {
        const p = attachProblem(e);
        said(p.kind === 'stale' ? { stale: true } : { problem: p.text });
      }
    });
  }

  async function reload() {
    setReloading(true);
    try { await onReload(); said({}); } finally { setReloading(false); }
  }

  const locked = canWrite && !editable ? reelLockedReason(item.state, item.objective_status) : null;
  const title = reel?.title?.trim() || (poster ? reelTitle(poster) : 'Reel');
  const used = (reel?.used_in ?? 0) > 1 ? usedInLabel(reel?.used_in) : null;
  const needsNew = gone || live === 'failed';
  const busyAny = removing || working;
  const makeHref = `/reels/new/?objective=${encodeURIComponent(objectiveId)}&item=${encodeURIComponent(item.id)}`;

  return (
    <section aria-label="Reel" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h4 className="font-semibold">Reel</h4>

      {reel ? (
        <div className="flex max-w-sm items-start gap-3 rounded-lg border border-neutral-200 p-2 dark:border-neutral-800" data-reel-card>
          <span className="block aspect-[9/16] w-16 shrink-0 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
            {poster?.poster_url ? <LoadingImage src={poster.poster_url} alt="" className="size-full" compact /> : <span aria-hidden className="grid size-full place-items-center text-xl">▶</span>}
          </span>
          <div className="grid min-w-0 gap-1 text-sm">
            <p className="break-words font-medium">{gone ? 'This Reel is gone' : title}</p>
            <p className="flex flex-wrap items-center gap-1">
              {ATTACHED_LABEL[live] && <span role="status" className={`rounded px-2 py-0.5 text-xs font-medium ${TONE[live]}`}>{ATTACHED_LABEL[live]}</span>}
              {reel.hidden && !gone && <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium dark:bg-neutral-900">Hidden from the library</span>}
              {used && <span className="text-xs text-neutral-600 dark:text-neutral-400">{used}</span>}
            </p>
            <p className="flex flex-wrap items-center gap-x-3">
              <IdChip id={reel.render_id} label="Reel ID" />
              {!gone && <Link href={`/reels/view/?id=${encodeURIComponent(reel.render_id)}`} className="min-h-11 content-center underline">Open Reel</Link>}
            </p>
          </div>
        </div>
      ) : (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">{canWrite ? 'No Reel attached yet.' : 'No Reel attached.'}</p>
      )}
      {gone && <Alert>This Reel is gone. Choose another.</Alert>}
      {live === 'failed' && !gone && <Alert>{render?.error || reel?.error || 'The Reel could not be made.'}</Alert>}
      {locked && <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{locked}</p>}

      {editable && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-reel-buttons>
          <BusyButton variant={reel && !needsNew ? 'secondary' : 'primary'} disabled={busyAny} onClick={() => setOpen(true)}>{needsNew ? 'Choose another Reel' : reel ? 'Change Reel' : 'Choose a Reel'}</BusyButton>
          {reel && <BusyButton variant="secondary" busy={removing} busyLabel="Removing…" disabled={working} onClick={() => void remove()}>Remove Reel</BusyButton>}
          <Link href={makeHref} className="inline-flex min-h-11 items-center font-medium text-brand underline dark:text-sky-400">Make a new Reel</Link>
        </div>
      )}

      <div ref={slot} aria-live="polite" className="grid gap-2 text-sm empty:hidden">
        {note && <p role="status" className="flex flex-wrap items-center gap-2">{note}{undo && <BusyButton variant="secondary" busy={working} busyLabel="Undoing…" onClick={() => void undoNow()}>{undo.text}</BusyButton>}</p>}
        {problem && <Alert>{problem}</Alert>}
        {confirm && (
          <div role="alertdialog" aria-label="Use this Reel?" className="grid gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
            <p>{confirm.text}</p>
            <div className="flex flex-wrap gap-2">
              <BusyButton busy={working} busyLabel="Using…" onClick={() => void guarded(async () => { try { await attach(confirm.renderId, true); } catch (e) { said({ problem: (e as Error).message }); } })}>Use it anyway</BusyButton>
              <button type="button" disabled={working} onClick={() => said({})} className={secondary}>Cancel</button>
            </div>
          </div>
        )}
        {stale && (
          <div role="alert" className="grid gap-2 rounded-md border border-red-300 p-3 dark:border-red-800">
            <p><strong>Someone else changed this post.</strong> Your Reel change was not saved. Nothing was overwritten.</p>
            <BusyButton variant="secondary" className="justify-self-start" busy={reloading} busyLabel="Reloading…" onClick={() => void reload()}>Reload the post</BusyButton>
          </div>
        )}
      </div>

      {reel && !gone && <ReelSection objectiveId={objectiveId} item={item} editable={editable} isAdmin={isAdmin} onSaved={onChanged} render={render} renderError={renderError} />}

      {open && editable && (
        <ReelPickerDialog
          onClose={() => setOpen(false)}
          value={renderId || null}
          makeHref={makeHref}
          warn={(r) => pickWarning(r.used_in, !!reel)}
          useLabel={reel ? 'Use this Reel instead' : 'Use this Reel'}
          busyLabel="Saving…"
          onUse={(r) => (r.id === renderId ? setOpen(false) : attach(r.id))}
        />
      )}
    </section>
  );
}
