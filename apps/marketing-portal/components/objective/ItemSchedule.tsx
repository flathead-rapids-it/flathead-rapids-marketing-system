'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, BusyButton, input, primary, secondary } from '../ui';
import RevealAlert from '../RevealAlert';
import { DEFAULT_DRY_RUN, POST_POLL_MS, modeOf, REAL_POST_WARNING } from '../../lib/campaigns';
import {
  STATE_LABEL, TIME_ZONE, activeRows, canCancel, channelLabel, checkSchedule, defaultInput, formatDenver, sameTimes, toDenverInput, type ScheduleRow,
} from '../../lib/schedule';
import { FACEBOOK_FIRST_NOTE, objErrorText, type Channel, type Item } from '../../lib/objectives';
import { useObjApi } from './useObjApi';
import ModeChip, { ModeSwitch } from './ModeChip';

/** Schedule an approved Post (or Reel): one time for both channels, or one each. Times are Denver time. Practice run is the default. */
export default function ItemSchedule({ item, onChanged, disabledReason }: { item: Item; onChanged: () => void; /** Set: nothing can be scheduled now, and this says why. The box stays in place. */ disabledReason?: string }) {
  const api = useObjApi();
  const channels: Channel[] = item.channels;
  const [rows, setRows] = useState<ScheduleRow[]>([]);
  const [editing, setEditing] = useState(false);
  const [sameChoice, setSame] = useState(true);
  // Instagram waits for Facebook, so a post with Instagram has one time for both. "One each" is only for Facebook-only posts, which have one channel anyway.
  const same = sameChoice || channels.includes('instagram');
  const [shared, setShared] = useState('');
  const [per, setPer] = useState<Partial<Record<Channel, string>>>({});
  const [dryRun, setDryRun] = useState(DEFAULT_DRY_RUN);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // The lib/schedule helpers read campaign_id; the item rows carry objective_id.
      setRows((await api.schedule(item.objective_id, item.id)).data.map((r) => ({ ...r, campaign_id: item.objective_id }) as unknown as ScheduleRow));
    } catch (e) {
      setError(objErrorText(e, 'Could not load the schedule.'));
    }
  }, [api, item.objective_id, item.id]);
  useEffect(() => void load(), [load]);

  // A Reel stays "firing" while Meta makes the video. Ask again until it settles.
  const firing = item.kind === 'reel' && rows.some((r) => r.state === 'firing');
  useEffect(() => {
    if (!firing) return;
    const t = setInterval(() => void load(), POST_POLL_MS);
    return () => clearInterval(t);
  }, [firing, load]);

  const shown = activeRows(rows);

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
  }

  const check = () => checkSchedule({ channels, same, shared, perChannel: per }, Date.now());

  function submit() {
    const c = check();
    if (!c.ok) return setError(c.error);
    setError(null);
    if (!dryRun) return setConfirming(true);
    void save(c.times);
  }

  async function save(times?: Record<string, string>) {
    const c = check();
    const t = times ?? (c.ok ? c.times : null);
    setConfirming(false);
    if (!t) return setError('That time is no longer far enough ahead. Pick a later time.');
    setBusy(true);
    setError(null);
    try {
      await api.setSchedule(item.objective_id, item.id, t, dryRun);
      await load();
      setEditing(false);
      onChanged();
    } catch (e) {
      setError(objErrorText(e, 'Could not schedule.'));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await api.cancelSchedule(item.objective_id, item.id);
      await load();
      onChanged();
    } catch (e) {
      setError(objErrorText(e, 'Could not cancel.'));
    } finally {
      setBusy(false);
    }
  }

  const pick = (label: string, value: string, set: (v: string) => void) => (
    <label className="grid gap-1 text-sm">{label}<input type="datetime-local" value={value} onChange={(e) => set(e.target.value)} className={`${input} w-full`} required /></label>
  );

  return (
    <section aria-label="Schedule" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Schedule</h3>
      {shown.length > 0 && (
        <ul className="grid gap-2" aria-label="Scheduled times">
          {shown.map((r) => (
            <li key={r.channel} className="rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
              <p className="break-words"><strong>{channelLabel(r.channel)}</strong>: {formatDenver(r.scheduled_at)} · {STATE_LABEL[r.state]}</p>
              <div className="mt-1"><ModeChip mode={modeOf([r.dry_run])} /></div>
              {(r.state === 'failed' || r.state === 'unknown') && r.result?.message && <p className="mt-1 break-words">{r.result.message}</p>}
            </li>
          ))}
        </ul>
      )}
      {disabledReason && <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{disabledReason}</p>}
      {!editing && !disabledReason && (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={openForm} className={shown.length ? secondary : primary}>{shown.length ? 'Change' : 'Schedule…'}</button>
          {canCancel(rows) && <button type="button" disabled={busy} onClick={() => void cancel()} className={secondary}>Cancel schedule</button>}
        </div>
      )}
      {editing && (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {channels.includes('instagram') && <p className="text-sm text-neutral-600 dark:text-neutral-400">{FACEBOOK_FIRST_NOTE} One time for both.</p>}
          {same || channels.length < 2
            ? pick(`Post at (${TIME_ZONE.replace('_', ' ')} time)`, shared, setShared)
            : channels.map((c) => <div key={c}>{pick(`${channelLabel(c)} at (Denver time)`, per[c] ?? '', (v) => setPer({ ...per, [c]: v }))}</div>)}
          <ModeChip mode={dryRun ? 'practice' : 'live'} band />
          <ModeSwitch dryRun={dryRun} onChange={setDryRun} />
          <p className="text-sm text-neutral-600 dark:text-neutral-400">At least 5 minutes from now. Times are Denver time.</p>
          {item.kind === 'reel' && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reel: music plays on Instagram only. Meta needs a few minutes to make the Reel, so it goes live a little after this time.</p>}
          {error && <RevealAlert>{error}</RevealAlert>}
          <div className="flex flex-wrap gap-2">
            <BusyButton type="submit" busy={busy} busyLabel="Saving…">{shown.length ? 'Save new time' : 'Schedule'}</BusyButton>
            <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(null); }} className="min-h-11 px-3 font-medium underline">Close</button>
          </div>
        </form>
      )}
      {shown.some((r) => r.state === 'unknown') && <p className="text-sm">It is not known if a post went out. Check the Facebook and Instagram pages before you try again.</p>}
      {!editing && error && <RevealAlert>{error}</RevealAlert>}
      {confirming && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="sched-title" className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4" onKeyDown={(e) => e.key === 'Escape' && setConfirming(false)}>
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="sched-title" className="text-lg font-semibold">Schedule a real post?</h4>
            <p><strong>{REAL_POST_WARNING}</strong> It will post by itself at the time you chose.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus onClick={() => setConfirming(false)} className={secondary}>Cancel</button>
              <button type="button" onClick={() => void save()} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white">Schedule it</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
