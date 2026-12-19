'use client';

import { useCallback, useRef, useState } from 'react';
import { MODE_LABEL } from '../../lib/campaigns';
import { BusyButton, danger, input, link, secondary } from '../ui';
import RevealAlert from '../RevealAlert';
import { useApi } from '../Shell';
import { useReveal } from '../useReveal';
import { DEFAULT_DRY_RUN, modeOf, REAL_POST_WARNING } from '../../lib/campaigns';
import { REVEAL_MARGIN } from '../../lib/scroll';
import {
  STATE_LABEL, TIME_ZONE, activeRows, alsoThatDay, busyTimes, calendarWindow, canCancel, canRetry, channelLabel, checkSchedule, defaultInput,
  failureText, formatDenver, nextFreeSlot, partialLine, pickTime, rowLinks, sameReelRows, sameTimes, toDenverInput, tomorrowNine,
  type CalendarRow, type ScheduleRow,
} from '../../lib/schedule';
import { FACEBOOK_FIRST_NOTE, objErrorText, type Channel, type Item } from '../../lib/objectives';
import { useObjApi } from './useObjApi';
import ModeChip from './ModeChip';
import { PUBLISH_COPY as T } from '../../lib/glossary';

const OBJ = '/campaigns/v1/objectives';

/** The item rows carry objective_id; the lib/schedule helpers read campaign_id. */
export const toRows = (data: unknown[]): ScheduleRow[] => (data as { objective_id: string }[]).map((r) => ({ ...r, campaign_id: r.objective_id }) as unknown as ScheduleRow);

const Dots = () => <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent opacity-80 motion-safe:animate-spin" />;

/** Practice to real is its own named step and a typed word. Real back to practice needs no confirm. Both Schedule and Post now use it. */
export function RealPostSwitch({ dryRun, onChange }: { dryRun: boolean; onChange: (dry: boolean) => void }) {
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => { setAsking(false); setTyped(''); opener.current?.focus(); };
  return (
    <>
      <button ref={opener} type="button" onClick={() => (dryRun ? setAsking(true) : onChange(true))} className={`${secondary} w-fit`}>
        {dryRun ? T.switchToReal : T.backToPractice}
      </button>
      {asking && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="live-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && close()}>
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="live-title" className="text-lg font-semibold">{T.switchTitle}</h4>
            <p>{MODE_LABEL.live}. {T.switchBody}</p>
            <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type LIVE to confirm" className={`${input} w-full`} />
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={close} className={secondary}>Cancel</button>
              <button type="button" disabled={typed.trim() !== 'LIVE'} onClick={() => { onChange(false); close(); }} className={danger}>{T.switchConfirm}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * One line per channel: time, state, mode, the result, a link to the live post, and Retry for a definite failure.
 * Retry keeps the row's own mode. A real retry asks first, like any real post.
 */
export function ChannelRows({ item, rows, onRows, onChanged }: { item: Item; rows: ScheduleRow[]; onRows: (rows: ScheduleRow[]) => void; onChanged: () => void }) {
  const api = useApi();
  const [retrying, setRetrying] = useState<Channel | null>(null);
  const [asking, setAsking] = useState<ScheduleRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = activeRows(rows);
  const partial = partialLine(rows);

  async function retry(row: ScheduleRow) {
    setAsking(null);
    setRetrying(row.channel);
    setError(null);
    try {
      const r = await api.request<{ data: unknown[] }>('POST', `${OBJ}/${encodeURIComponent(item.objective_id)}/items/${encodeURIComponent(item.id)}/retry`, { channel: row.channel, dry_run: row.dry_run });
      onRows(toRows(r.data));
      onChanged();
    } catch (e) {
      setError(objErrorText(e, `Could not try ${channelLabel(row.channel)} again.`));
    } finally {
      setRetrying(null);
    }
  }

  if (!shown.length) return null;
  return (
    <>
      {partial && <p className="text-sm font-medium" role="status">{partial}</p>}
      <ul className="grid gap-2" aria-label="Scheduled times">
        {shown.map((r) => (
          <li key={r.channel} className="rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
            <p className="break-words"><strong>{channelLabel(r.channel)}</strong>: {formatDenver(r.scheduled_at)} · {STATE_LABEL[r.state]}</p>
            <div className="mt-1"><ModeChip mode={modeOf([r.dry_run])} /></div>
            {r.state === 'firing' && item.kind === 'reel' && <p className="mt-1 flex items-center gap-2"><Dots />Meta is making the Reel. This can take a few minutes.</p>}
            {r.state === 'failed' && <p className="mt-1 break-words">{failureText(r)}</p>}
            {r.state === 'unknown' && <p className="mt-1 break-words">It is not known if it went out. Check the {channelLabel(r.channel)} page before you try again.</p>}
            {rowLinks(r).map((href) => (
              <p key={href} className="mt-1"><a href={href} target="_blank" rel="noopener noreferrer" className="font-medium underline">View the post on {channelLabel(r.channel)}</a></p>
            ))}
            {canRetry(r) && (
              <div className="mt-2">
                <BusyButton variant="secondary" busy={retrying === r.channel} busyLabel="Trying again…" disabled={retrying !== null} onClick={() => (r.dry_run ? void retry(r) : setAsking(r))}>
                  Retry {channelLabel(r.channel)}
                </BusyButton>
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && <RevealAlert>{error}</RevealAlert>}
      {asking && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="retry-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && setAsking(null)}>
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="retry-title" className="text-lg font-semibold">Try {channelLabel(asking.channel)} again, for real?</h4>
            <p><strong>{REAL_POST_WARNING}</strong> It goes out now.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus onClick={() => setAsking(null)} className={secondary}>Cancel</button>
              <button type="button" onClick={() => void retry(asking)} className={danger}>Post publicly</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Schedule an approved Post (or Reel): one time for both channels, or one each. Times are Denver time. Practice run is the default. */
export default function ItemSchedule({ item, rows, onRows, reload, onChanged, disabledReason }: { item: Item; /** The post's schedule rows. ItemView owns, loads and polls them. */ rows: ScheduleRow[]; onRows: (rows: ScheduleRow[]) => void; reload: () => Promise<void>; onChanged: () => void; /** Set: nothing can be scheduled now, and this says why. The box stays in place. */ disabledReason?: string }) {
  const api = useObjApi();
  const raw = useApi();
  const channels: Channel[] = item.channels;
  const [editing, setEditing] = useState(false);
  const [sameChoice, setSame] = useState(true);
  // Instagram waits for Facebook, so a post with Instagram has one time for both. "One each" is only for Facebook-only posts, which have one channel anyway.
  const same = sameChoice || channels.includes('instagram');
  const [shared, setShared] = useState('');
  const [per, setPer] = useState<Partial<Record<Channel, string>>>({});
  const [dryRun, setDryRun] = useState(DEFAULT_DRY_RUN);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [slotBusy, setSlotBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cal, setCal] = useState<{ rows: CalendarRow[]; truncated: boolean; sameReelIds: string[] } | null>(null);
  const [calError, setCalError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState(0);
  const rowsRef = useRef<HTMLDivElement>(null);
  const confirmOpener = useRef<HTMLElement | null>(null);
  /** Cancel or Escape: focus goes back to the button that opened the dialog. */
  const cancelConfirm = () => { setConfirming(false); confirmOpener.current?.focus(); };
  useReveal(rowsRef, savedAt);

  const shown = activeRows(rows);

  /** One call for the next 60 days. It feeds the day list, "Next free slot" and the same-Reel warning. */
  const loadCalendar = useCallback(async (): Promise<CalendarRow[] | null> => {
    setCalError(null);
    try {
      const w = calendarWindow(Date.now());
      const [c, mine] = await Promise.all([
        raw.request<{ data: CalendarRow[]; truncated?: boolean }>('GET', `${OBJ}/calendar?from=${encodeURIComponent(w.from)}&to=${encodeURIComponent(w.to)}`),
        item.kind === 'reel' && item.reel ? api.items(item.objective_id).then((r) => r.data).catch(() => []) : Promise.resolve([]),
      ]);
      const sameReelIds = mine.filter((i) => i.id !== item.id && i.reel?.render_id === item.reel?.render_id).map((i) => i.id);
      setCal({ rows: c.data, truncated: !!c.truncated, sameReelIds });
      return c.data;
    } catch (e) {
      setCalError(objErrorText(e, T.calendarFail));
      return null;
    }
  }, [raw, api, item.kind, item.reel, item.objective_id, item.id]);

  function openForm() {
    const first = defaultInput(Date.now());
    setError(null);
    if (shown.length) {
      setSame(sameTimes(shown));
      setShared(toDenverInput(Date.parse(shown[0].scheduled_at)));
      setPer(Object.fromEntries(shown.map((r) => [r.channel, toDenverInput(Date.parse(r.scheduled_at))])));
      setDryRun(shown[0].dry_run);
    } else {
      setSame(true);
      setShared(first);
      setPer(Object.fromEntries(channels.map((c) => [c, first])));
      setDryRun(DEFAULT_DRY_RUN);
    }
    setEditing(true);
    void loadCalendar();
  }

  /** Quick picks change the time only. The mode (practice or live) is not touched. */
  function quick(text: string) {
    const next = pickTime({ dryRun, shared, per }, text, channels);
    setShared(next.shared);
    setPer(next.per);
    setError(null);
  }

  async function freeSlot() {
    setSlotBusy(true);
    const data = cal?.rows ?? (await loadCalendar());
    setSlotBusy(false);
    if (!data) return setError(T.noCalendar);
    const slot = nextFreeSlot(Date.now(), busyTimes(data, item.id));
    if (!slot) return setError(T.noFreeSlot);
    quick(slot);
  }

  const check = () => checkSchedule({ channels, same, shared, perChannel: per }, Date.now());

  function submit() {
    const c = check();
    if (!c.ok) return setError(c.error);
    setError(null);
    if (!dryRun) { confirmOpener.current = document.activeElement as HTMLElement | null; return setConfirming(true); }
    void save(c.times);
  }

  async function save(times?: Record<string, string>) {
    const c = check();
    const t = times ?? (c.ok ? c.times : null);
    setConfirming(false);
    if (!t) return setError(T.tooSoon);
    setBusy(true);
    setError(null);
    try {
      await api.setSchedule(item.objective_id, item.id, t, dryRun);
      await reload();
      setEditing(false);
      setSavedAt((n) => n + 1);
      onChanged();
    } catch (e) {
      setError(objErrorText(e, T.scheduleFail));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await api.cancelSchedule(item.objective_id, item.id);
      await reload();
      setSavedAt((n) => n + 1);
      onChanged();
    } catch (e) {
      setError(objErrorText(e, T.cancelFail));
    } finally {
      setBusy(false);
    }
  }

  const pick = (label: string, value: string, set: (v: string) => void) => (
    <label className="grid gap-1 text-sm">{label}<input type="datetime-local" value={value} onChange={(e) => set(e.target.value)} className={`${input} w-full`} required /></label>
  );

  const dayBox = same || channels.length < 2 ? shared : per[channels[0]] ?? '';
  const thatDay = cal ? alsoThatDay(cal.rows, item.id, dayBox) : [];
  const twin = cal ? sameReelRows(cal.rows, item.id, cal.sameReelIds) : [];
  const usedIn = item.reel?.used_in ?? 0;
  const reasonId = `sched-why-${item.id}`;
  const locked = !!disabledReason;

  return (
    <section aria-label="Schedule" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Schedule</h3>
      <div ref={rowsRef} className={`grid gap-3 ${REVEAL_MARGIN}`}>
        <ChannelRows item={item} rows={rows} onRows={onRows} onChanged={onChanged} />
      </div>
      {locked && <p id={reasonId} role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{disabledReason}</p>}
      {!locked && !editing && !shown.length && <p className="text-sm text-neutral-600 dark:text-neutral-400">{T.practiceDefault}</p>}
      {!editing && !locked && (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={openForm} className={secondary}>{shown.length ? T.changeBtn : T.scheduleBtn}</button>
          {canCancel(rows) && <BusyButton variant="secondary" busy={busy} busyLabel="Cancelling…" onClick={() => void cancel()}>{T.cancelBtn}</BusyButton>}
        </div>
      )}
      {!editing && locked && canCancel(rows) && (
        <div className="flex flex-wrap gap-2">
          <BusyButton variant="secondary" busy={busy} busyLabel="Cancelling…" disabled={locked} aria-describedby={reasonId} onClick={() => void cancel()}>{T.cancelBtn}</BusyButton>
        </div>
      )}
      {editing && (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {channels.includes('instagram') && <p className="text-sm text-neutral-600 dark:text-neutral-400">{FACEBOOK_FIRST_NOTE} One time for both.</p>}
          {same || channels.length < 2
            ? pick(`Post at (${TIME_ZONE.replace('_', ' ')} time)`, shared, setShared)
            : channels.map((c) => <div key={c}>{pick(`${channelLabel(c)} at (Denver time)`, per[c] ?? '', (v) => setPer({ ...per, [c]: v }))}</div>)}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => quick(tomorrowNine(Date.now()))} className={secondary}>Tomorrow 9:00</button>
            <BusyButton variant="secondary" busy={slotBusy} busyLabel="Looking…" onClick={() => void freeSlot()}>Next free slot</BusyButton>
          </div>
          <div aria-live="polite" className="grid gap-2 text-sm">
            {!cal && !calError && <p className="flex items-center gap-2"><Dots />Checking the calendar…</p>}
            {calError && <p className="break-words text-neutral-700 dark:text-neutral-300">{calError}</p>}
            {cal && (
              thatDay.length
                ? (
                  <div>
                    <p className="font-medium">Also that day:</p>
                    <ul className="list-disc pl-5">
                      {thatDay.map((r) => <li key={`${r.item_id}-${r.channel}`} className="break-words">{formatDenver(r.scheduled_at)}: {channelLabel(r.channel)}, {r.objective_name}{r.caption_start ? ` (${r.caption_start})` : ''}{r.dry_run ? ' (practice)' : ''}</li>)}
                    </ul>
                  </div>
                )
                : <p className="text-neutral-600 dark:text-neutral-400">Nothing else is scheduled that day.</p>
            )}
            {cal?.truncated && <p className="text-neutral-600 dark:text-neutral-400">The calendar list is long, so this may not show every post.</p>}
            {item.kind === 'reel' && twin.length > 0 && (
              <div role="alert" className="rounded-md bg-amber-100 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
                <p className="font-medium">This Reel is also scheduled in another post:</p>
                <ul className="list-disc pl-5">{twin.map((r) => <li key={`${r.item_id}-${r.channel}`}>{formatDenver(r.scheduled_at)}: {channelLabel(r.channel)}{r.dry_run ? ' (practice)' : ''}</li>)}</ul>
              </div>
            )}
            {item.kind === 'reel' && twin.length === 0 && usedIn > 1 && <p className="text-neutral-600 dark:text-neutral-400">This Reel is used in {usedIn} posts. Check that they do not go out together.</p>}
          </div>
          <ModeChip mode={dryRun ? 'practice' : 'live'} band />
          <RealPostSwitch dryRun={dryRun} onChange={setDryRun} />
          <p className="text-sm text-neutral-600 dark:text-neutral-400">At least 5 minutes from now. Times are Denver time.</p>
          {item.kind === 'reel' && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reel: music plays on Instagram only. Meta needs a few minutes to make the Reel, so it goes live a little after this time.</p>}
          {error && <RevealAlert>{error}</RevealAlert>}
          <div className="flex flex-wrap gap-2">
            <BusyButton type="submit" busy={busy} busyLabel="Saving…">{shown.length ? T.saveNewTime : dryRun ? T.schedulePractice : T.scheduleReal}</BusyButton>
            <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(null); }} className={link}>Close</button>
          </div>
        </form>
      )}
      {!editing && error && <RevealAlert>{error}</RevealAlert>}
      {confirming && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="sched-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && cancelConfirm()}>
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="sched-title" className="text-lg font-semibold">Schedule a real post?</h4>
            <p><strong>{REAL_POST_WARNING}</strong> It will post by itself at the time you chose.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus onClick={cancelConfirm} className={secondary}>Cancel</button>
              <button type="button" onClick={() => void save()} className={danger}>Schedule it</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
