'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import { Alert, input, msg, primary, secondary } from './ui';
import type { Campaign, Channel } from '../lib/api';
import { DEFAULT_DRY_RUN, POST_POLL_MS, REAL_POST_WARNING, isReelCampaign, reelRowsBusy, scheduleRowState } from '../lib/campaigns';
import {
  STATE_LABEL, TIME_ZONE, activeRows, canCancel, canChange, channelLabel, checkSchedule, defaultInput, formatDenver, sameTimes, toDenverInput,
  type ScheduleRow,
} from '../lib/schedule';

/** Schedule an approved campaign: one time for both channels, or one time each. Times are Denver time. */
export default function Schedule({ campaign, onChanged, postId }: { campaign: Campaign; onChanged: () => void; /** An extra post of the campaign. Absent: the campaign's own post. */ postId?: string }) {
  const api = useApi();
  const channels: Channel[] = campaign.targets ?? [];
  const [rows, setRows] = useState<ScheduleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [same, setSame] = useState(true);
  const [shared, setShared] = useState('');
  const [per, setPer] = useState<Partial<Record<Channel, string>>>({});
  const [dryRun, setDryRun] = useState(DEFAULT_DRY_RUN);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await (postId ? api.postSchedule(campaign.id, postId) : api.schedule(campaign.id))).data);
    } catch (e) {
      setError(msg(e, 'Could not load the schedule.'));
    } finally {
      setLoading(false);
    }
  }, [api, campaign.id, postId]);
  useEffect(() => void load(), [load]);

  // A Reel row stays "firing" while Meta makes the video. Ask again until it settles.
  const reel = isReelCampaign(campaign);
  const busyRows = reelRowsBusy(rows, reel);
  useEffect(() => {
    if (!busyRows) return;
    const t = setInterval(() => void load(), POST_POLL_MS);
    return () => clearInterval(t);
  }, [busyRows, load]);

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

  function submit() {
    const check = checkSchedule({ channels, same, shared, perChannel: per }, Date.now());
    if (!check.ok) return setError(check.error);
    setError(null);
    if (!dryRun) return setConfirming(true);
    void save(check.times);
  }

  async function save(times?: Record<string, string>) {
    const t = times ?? (() => { const c = checkSchedule({ channels, same, shared, perChannel: per }, Date.now()); return c.ok ? c.times : null; })();
    setConfirming(false);
    if (!t) return setError('That time is no longer far enough ahead. Pick a later time.');
    setBusy(true);
    setError(null);
    try {
      setRows((await (postId ? api.setPostSchedule(campaign.id, postId, t, dryRun) : api.setSchedule(campaign.id, t, dryRun))).data);
      setEditing(false);
      onChanged();
    } catch (e) {
      setError(msg(e, 'Could not schedule.'));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(channel?: Channel) {
    setBusy(true);
    setError(null);
    try {
      setRows((await (postId ? api.cancelPostSchedule(campaign.id, postId, channel) : api.cancelSchedule(campaign.id, channel))).data);
      onChanged();
    } catch (e) {
      setError(msg(e, 'Could not cancel.'));
    } finally {
      setBusy(false);
    }
  }

  const pick = (label: string, value: string, set: (v: string) => void) => (
    <label className="grid gap-1 text-sm">
      {label}
      <input type="datetime-local" value={value} onChange={(e) => set(e.target.value)} className={input} required />
    </label>
  );

  return (
    <section aria-label="Schedule" className="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Schedule</h3>
      {loading && <p aria-live="polite" className="text-sm">Loading…</p>}

      {shown.length > 0 && (
        <ul className="grid gap-2" aria-label="Scheduled times">
          {shown.map((r) => (
            <li key={r.channel} className="rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
              <p>
                <strong>{channelLabel(r.channel)}</strong>: {formatDenver(r.scheduled_at)} · {scheduleRowState(r, reel, STATE_LABEL[r.state])}
                {r.dry_run ? ' · practice run' : ''}
              </p>
              {(r.state === 'failed' || r.state === 'unknown') && r.result?.message && <p className="mt-1">{r.result.message}</p>}
            </li>
          ))}
        </ul>
      )}

      {!editing && (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={openForm} className={shown.length ? secondary : primary}>
            {shown.length ? 'Change' : 'Schedule…'}
          </button>
          {canCancel(rows) && (
            <button type="button" disabled={busy} onClick={() => void cancel()} className={secondary}>Cancel schedule</button>
          )}
        </div>
      )}

      {editing && (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="grid gap-3">
          {channels.length > 1 && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={same} onChange={(e) => setSame(e.target.checked)} className="size-5" />
              Same time for Facebook and Instagram
            </label>
          )}
          {same || channels.length < 2
            ? pick(`Post at (${TIME_ZONE.replace('_', ' ')} time)`, shared, setShared)
            : channels.map((c) => pick(`${channelLabel(c)} at (Denver time)`, per[c] ?? '', (v) => setPer({ ...per, [c]: v })))}
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} className="size-5" />
            Dry run (practice only, nothing is posted)
          </label>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">At least 5 minutes from now. Times are Denver time.</p>
          {reel && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reel: music plays on Instagram only. Facebook posts the video with no music track. Meta needs a few minutes to make the Reel, so it goes live a little after this time.</p>}
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className={primary}>{busy ? 'Working…' : shown.length ? 'Save new time' : 'Schedule'}</button>
            <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(null); }} className="min-h-11 px-3 font-medium underline">Close</button>
          </div>
        </form>
      )}
      {shown.some((r) => r.state === 'unknown') && (
        <p className="text-sm">It is not known if a post went out. Check the Facebook and Instagram pages before you try again.</p>
      )}
      {!editing && error && <Alert>{error}</Alert>}

      {confirming && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="schedule-confirm-title"
          aria-describedby="schedule-confirm-body"
          className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4"
          onKeyDown={(e) => e.key === 'Escape' && setConfirming(false)}
        >
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="schedule-confirm-title" className="text-lg font-semibold">Schedule a real post?</h4>
            <p id="schedule-confirm-body"><strong>{REAL_POST_WARNING}</strong> It will post by itself at the time you chose.</p>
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
