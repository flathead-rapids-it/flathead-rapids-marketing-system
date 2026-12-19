'use client';

import { useMemo, useRef, useState } from 'react';
import { BusyButton, input, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { hideAllowed } from '../../lib/selection';
import { isStale } from '../../lib/autosave';
import { STALE_REASON, addToCaption, bulkEditPatch, parseShift, planShift, resultText, runEach, splitDrafts, submitAll, submitText, MAX_BULK, MAX_SHIFT_DAYS } from '../../lib/bulkItems';
import { CHANNEL_LABEL, toggleChannel, KIND_LABEL, objErrorText, type Channel, type Item, type Objective } from '../../lib/objectives';
import { useObjApi } from './useObjApi';
import { useKeyboardInset } from '../useKeyboardInset';
import { useReveal } from '../useReveal';

type Panel = null | 'edit' | 'shift' | 'submit' | 'delete';
const btn = `${secondary} shrink-0`;
const fail = (e: unknown, fallback: string): never => {
  throw new Error(objErrorText(e, fallback));
};

/**
 * The bar at the bottom while posts are selected (W-8). It never approves, never schedules a new time and never
 * turns practice into live. Edit and Delete touch drafts only. Shift moves times that already exist, practice posts only.
 * Submit all stops at the first problem. Delete asks for the typed count, then waits 8 s with an Undo button.
 */
export default function BulkBar({ objective, items, selected, onSelectPage, onClear, onExit, onChanged }: { objective: Objective; items: Item[]; selected: Set<string>; onSelectPage: () => void; onClear: () => void; onExit: () => void; onChanged: () => void }) {
  useKeyboardInset();
  const api = useObjApi();
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [text, setText] = useState('');
  const [days, setDays] = useState('1');
  const [typed, setTyped] = useState('');

  const chosen = useMemo(() => items.filter((i) => selected.has(i.id)), [items, selected]);
  const { drafts } = splitDrafts(chosen);
  const approved = chosen.filter((i) => i.state === 'approved');
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const name = (id: string) => {
    const i = byId.get(id);
    return i ? `${KIND_LABEL[i.kind]} “${(i.caption || 'no caption').slice(0, 24)}”` : id;
  };
  const panelRef = useRef<HTMLDivElement>(null);
  useReveal(panelRef, panel);
  const tooMany = chosen.length > MAX_BULK;

  const done = (msg: string) => {
    setMessage(msg);
    setPanel(null);
    setTyped('');
    onChanged();
  };
  const wrap = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const applyEdit = () => wrap(async () => {
    const add = text.trim();
    if (!channels.length && !add) return setMessage('Choose a channel or type text to add.');
    const targets = drafts.filter((i) => !add || addToCaption(i.caption, add) !== null);
    const tooLong = drafts.length - targets.length;
    const r = await runEach(targets.map((i) => i.id), async (id) => {
      const it = byId.get(id)!;
      const patch = bulkEditPatch(it, channels, add);
      if (!patch) throw new Error('caption would be too long');
      try { await api.updateItem(objective.id, id, patch); } catch (e) { if (isStale(e)) throw new Error(STALE_REASON); fail(e, 'could not save'); }
    });
    done(`${resultText('Edited', r, name, chosen.length - drafts.length)}${tooLong ? ` ${tooLong} left out: caption would be too long.` : ''}`);
  });

  const applyShift = () => wrap(async () => {
    const n = parseShift(days);
    if (n === null) return setMessage(`Type a whole number of days, 1 to ${MAX_SHIFT_DAYS}, with a minus sign to go back.`);
    const r = await runEach(approved.map((i) => i.id), async (id) => {
      let rows;
      try { rows = (await api.schedule(objective.id, id)).data; } catch (e) { return fail(e, 'could not read the schedule'); }
      const plan = planShift(rows, n, Date.now());
      if (!plan.ok) throw new Error(plan.reason);
      // A live post is moved one by one, where the real-post step asks first.
      if (!plan.dryRun) throw new Error('live post: change it on its own page');
      try { await api.setSchedule(objective.id, id, plan.times, true); } catch (e) { fail(e, 'could not move it'); }
    });
    done(resultText(`Moved ${n} day${Math.abs(n) === 1 ? '' : 's'}`, r, name, chosen.length - approved.length, 'not scheduled'));
  });

  const runSubmit = () => wrap(async () => {
    const r = await submitAll(drafts.map((i) => i.id), async (id) => {
      try { await api.step(objective.id, id, 'submit'); } catch (e) { fail(e, 'could not submit'); }
    });
    done(submitText(r, name));
  });

  const startDelete = () => {
    const ids = drafts.map((i) => i.id);
    setPanel(null);
    setTyped('');
    onClear();
    pushToast({
      text: `Deleting ${ids.length} draft${ids.length === 1 ? '' : 's'}…`,
      undo: { label: 'Undo', onUndo: () => setMessage('Delete cancelled. Nothing was removed.') },
      onExpire: async () => {
        const r = await runEach(ids, async (id) => {
          try { await api.deleteItem(objective.id, id); } catch (e) { fail(e, 'could not delete'); }
        });
        setMessage(resultText('Deleted', r, name));
        onChanged();
      },
    });
  };

  const why = busy ? 'Working… the buttons come back when this is done.' : tooMany ? `Select ${MAX_BULK} posts or fewer.` : null;
  const off = busy || tooMany || !chosen.length;
  const s = (n: number) => (n === 1 ? '' : 's');
  const cancel = <button type="button" onClick={() => setPanel(null)} className="min-h-11 px-3 font-medium underline">Cancel</button>;
  const actionBtn = `${btn} w-full justify-center px-2 text-sm md:w-auto md:px-4`;

  // Phone: the count and Done sit on the first row, so the way out never scrolls off. Four actions sit in a 2-column grid.
  // The bar rests on the tab bar (--bar-bottom) and, on a desktop, on the screen edge with the safe-area inset.
  return (
    <div role="region" aria-label="Selected posts" className="fixed inset-x-0 bottom-[var(--bar-bottom,var(--tabbar-h))] z-30 grid max-h-[50dvh] gap-2 overflow-y-auto border-t border-neutral-300 bg-white p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] md:bottom-0 md:left-56 md:pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-neutral-700 dark:bg-neutral-950">
      <div className="flex items-center justify-between gap-2">
        <p role="status" aria-live="polite" className="min-w-0 text-sm">
          <strong>{chosen.length}</strong> selected ({drafts.length} draft{s(drafts.length)}, {approved.length} approved)
        </p>
        <button type="button" onClick={onExit} className="min-h-11 shrink-0 px-3 font-semibold underline">Done selecting</button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4">
        <button type="button" disabled={busy} onClick={onSelectPage} className="min-h-11 text-sm font-medium underline disabled:opacity-40">Select all on this page</button>
        {chosen.length > 0 && <button type="button" disabled={busy} onClick={onClear} className="min-h-11 text-sm font-medium underline disabled:opacity-40">Clear selection</button>}
      </div>
      {why && <p className="text-sm text-neutral-600 dark:text-neutral-400">{why}</p>}
      {message && <p role="status" className="break-words rounded-md bg-neutral-100 p-2 text-sm dark:bg-neutral-900">{message}</p>}

      <div ref={panelRef} tabIndex={-1} className="grid gap-2 outline-none scroll-mt-4 empty:hidden">
        {panel === 'edit' && (
          <div className="grid gap-2">
            <fieldset className="grid gap-1 text-sm">
              <legend className="mb-1">Set channels on {drafts.length} draft{s(drafts.length)} (leave empty to keep)</legend>
              <div className="flex flex-wrap gap-3">
                {(['facebook', 'instagram'] as Channel[]).map((c) => (
                  <label key={c} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={channels.includes(c)} onChange={() => setChannels((l) => toggleChannel(l, c))} className="size-5" />{CHANNEL_LABEL[c]}</label>
                ))}
              </div>
            </fieldset>
            <label className="grid gap-1 text-sm">Add text to the end of each caption (optional)
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} className={`${input} w-full py-2`} />
            </label>
            <div className="flex gap-2">
              <BusyButton variant="secondary" busy={busy} busyLabel="Saving…" disabled={!drafts.length} onClick={() => void applyEdit()}>Apply to {drafts.length}</BusyButton>
              {cancel}
            </div>
          </div>
        )}
        {panel === 'shift' && (
          <div className="grid gap-2">
            <label className="grid gap-1 text-sm">Move practice times by this many days (Denver time; a minus sign goes back)
              <input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" autoComplete="off" className={`${input} w-28`} />
            </label>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">Only approved posts with a practice run move. A new time must be at least 5 minutes from now. Posts that cannot move are listed after.</p>
            <div className="flex gap-2">
              <BusyButton variant="secondary" busy={busy} busyLabel="Moving…" disabled={!approved.length} onClick={() => void applyShift()}>Move {approved.length}</BusyButton>
              {cancel}
            </div>
          </div>
        )}
        {panel === 'submit' && (
          <div className="grid gap-2 text-sm">
            <p>Send {drafts.length} draft{s(drafts.length)} for approval, in this order. It stops at the first one that cannot go. Nothing goes live.</p>
            <ol className="list-decimal pl-5">{drafts.slice(0, 8).map((i) => <li key={i.id} className="break-words">{name(i.id)}</li>)}</ol>
            {drafts.length > 8 && <p>and {drafts.length - 8} more</p>}
            <div className="flex gap-2">
              <BusyButton variant="secondary" busy={busy} busyLabel="Sending…" disabled={!drafts.length} onClick={() => void runSubmit()}>Send {drafts.length} for approval</BusyButton>
              {cancel}
            </div>
          </div>
        )}
        {panel === 'delete' && (
          <div className="grid gap-2 text-sm">
            <p>Delete {drafts.length} draft{s(drafts.length)}? Posts that are not drafts are skipped. You get 8 seconds to tap Undo.</p>
            <label className="grid gap-1">Type {drafts.length} to turn the button on.
              <input value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="numeric" autoComplete="off" className={`${input} w-28`} />
            </label>
            <div className="flex gap-2">
              <button type="button" disabled={busy || !drafts.length || !hideAllowed(typed, drafts.length)} onClick={startDelete} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-40">Delete {drafts.length}</button>
              {cancel}
            </div>
          </div>
        )}
      </div>

      {!panel && (
        <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap">
          <button type="button" disabled={off || !drafts.length} onClick={() => setPanel('submit')} className={actionBtn}>Send for approval</button>
          <button type="button" disabled={off || !drafts.length} onClick={() => setPanel('edit')} className={actionBtn}>Edit drafts</button>
          <button type="button" disabled={off || !approved.length} onClick={() => setPanel('shift')} className={actionBtn}>Move times</button>
          <button type="button" disabled={off || !drafts.length} onClick={() => setPanel('delete')} className={`${actionBtn} text-red-700 dark:text-red-400`}>Delete drafts</button>
        </div>
      )}
    </div>
  );
}
