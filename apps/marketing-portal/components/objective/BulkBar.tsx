'use client';

import { useMemo, useRef, useState } from 'react';
import { BusyButton, danger, input, link, secondary } from '../ui';
import ConfirmPost from './ConfirmPost';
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
 * schedules a new time. Edit and Delete touch drafts only. Shift moves times that already exist, after one confirm.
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
  const [more, setMore] = useState(false);
  const [confirmShift, setConfirmShift] = useState(false);
  const moveBtn = useRef<HTMLButtonElement>(null);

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
      setConfirmShift(false);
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
      // A test-run row would turn into a real post here. It is moved one by one, where the confirm asks first.
      if (plan.dryRun) throw new Error('test run: open the post to schedule it');
      try { await api.setSchedule(objective.id, id, plan.times, false); } catch (e) { fail(e, 'could not move it'); }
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
  const open = (p: Panel) => {
    setMore(false);
    setPanel(p);
  };
  const cancel = <button type="button" onClick={() => setPanel(null)} className={link}>Cancel</button>;
  const actionBtn = `${btn} justify-center px-2 text-sm md:px-3`;

  // One compact row on every width. Phone: count, Send, More, Done; the rarely used actions open under More.
  // Desktop: the same row holds every action. The bar rests on the tab bar (--bar-bottom), 1 px clear of its border,
  // and on a desktop, on the screen edge with the safe-area inset.
  const row = 'order-6 basis-full';
  return (
    <div role="region" aria-label="Selected posts" className="fixed inset-x-0 bottom-[var(--bar-bottom,var(--tabbar-h))] z-30 flex max-h-[50dvh] flex-wrap items-center gap-x-2 gap-y-1 overflow-y-auto border-t border-neutral-300 bg-white p-2 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] max-md:mb-px md:bottom-0 md:left-56 md:p-3 md:pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-neutral-700 dark:bg-neutral-950">
      <p role="status" aria-live="polite" className="order-1 min-w-0 flex-1 text-sm md:flex-none">
        <strong>{chosen.length}</strong> selected<span className="max-md:hidden"> ({drafts.length} draft{s(drafts.length)}, {approved.length} approved)</span>
      </p>
      {!panel && (
        <>
          <button type="button" aria-label="Send for approval" disabled={off || !drafts.length} onClick={() => setPanel('submit')} className={`${actionBtn} order-2`}>
            <span className="md:hidden">Send</span><span className="max-md:hidden">Send for approval</span>
          </button>
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className={`${actionBtn} order-3 md:hidden`}>More</button>
          <div className={`${more ? 'flex' : 'hidden'} ${row} flex-wrap items-center gap-x-2 gap-y-1 md:contents`}>
            <p className="basis-full text-sm md:hidden">{drafts.length} draft{s(drafts.length)}, {approved.length} approved</p>
            <button type="button" disabled={off || !drafts.length} onClick={() => open('edit')} className={`${actionBtn} md:order-3`}>Edit drafts</button>
            <button type="button" disabled={off || !approved.length} onClick={() => open('shift')} className={`${actionBtn} md:order-3`}>Move times</button>
            <button type="button" disabled={off || !drafts.length} onClick={() => open('delete')} className={`${actionBtn} text-red-700 md:order-3 dark:text-red-400`}>Delete drafts</button>
            <button type="button" disabled={busy} onClick={onSelectPage} className="min-h-11 text-sm font-medium underline disabled:opacity-40 md:order-3">Select all on this page</button>
            {chosen.length > 0 && <button type="button" disabled={busy} onClick={onClear} className="min-h-11 text-sm font-medium underline disabled:opacity-40 md:order-3">Clear selection</button>}
          </div>
        </>
      )}
      <button type="button" onClick={onExit} className="order-4 min-h-11 shrink-0 px-2 text-sm font-semibold underline md:order-last md:px-2">Done<span className="max-md:sr-only"> selecting</span></button>
      {why && <p className={`${row} text-sm text-neutral-600 dark:text-neutral-400`}>{why}</p>}
      {message && <p role="status" className={`${row} break-words rounded-md bg-neutral-100 p-2 text-sm dark:bg-neutral-900`}>{message}</p>}

      <div ref={panelRef} tabIndex={-1} className="order-6 grid basis-full gap-2 outline-none scroll-mt-4 empty:hidden">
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
            <label className="grid gap-1 text-sm">Move times by this many days (Denver time; a minus sign goes back)
              <input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" autoComplete="off" className={`${input} w-28`} />
            </label>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">Only approved posts that are scheduled move. You are asked once before they move. A new time must be at least 5 minutes from now. Posts that cannot move are listed after.</p>
            <div className="flex gap-2">
              <BusyButton ref={moveBtn} variant="secondary" busy={busy} busyLabel="Moving…" disabled={!approved.length} onClick={() => (parseShift(days) === null ? setMessage(`Type a whole number of days, 1 to ${MAX_SHIFT_DAYS}, with a minus sign to go back.`) : setConfirmShift(true))}>Move {approved.length}</BusyButton>
              {cancel}
            </div>
          </div>
        )}
        {confirmShift && (
          <ConfirmPost
            title="Move these posts?" what={`${approved.length} post${s(approved.length)}`} when={`Each keeps its time of day and moves ${parseShift(days)} day${Math.abs(parseShift(days) ?? 0) === 1 ? '' : 's'}`}
            postLabel="Move" busyLabel="Moving…" busy={busy} onCancel={() => { setConfirmShift(false); moveBtn.current?.focus(); }} onPost={() => void applyShift()}
          />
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
              <button type="button" disabled={busy || !drafts.length || !hideAllowed(typed, drafts.length)} onClick={startDelete} className={danger}>Delete {drafts.length}</button>
              {cancel}
            </div>
          </div>
        )}
      </div>

    </div>
  );
}
