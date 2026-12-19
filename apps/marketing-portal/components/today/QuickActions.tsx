'use client';

import { useRef, useState } from 'react';
import { BusyButton } from '../ui';
import { useObjApi, useRoles } from '../objective/useObjApi';
import ConfirmPost from '../objective/ConfirmPost';
import { formatDenver } from '../../lib/schedule';
import { pushToast } from '../../lib/toast';
import { objErrorText, type ObjectiveStatus, type TodayView } from '../../lib/objectives';
import { controlsFor, heldCheck, pauseToastText, rescheduleTimes, type TodayPost } from '../../lib/today';



/**
 * Pause and Resume for each live objective. The action happens at once; the toast stays until closed and has a
 * button that reverses it. Posts that come due while paused are held by the server, never posted.
 */
export function ObjectiveControls({ objectives, view, objectiveId, onChanged }: {
  objectives: { id: string; name: string; status: string }[]; view: TodayView | null; objectiveId: string | null; onChanged: () => void;
}) {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = controlsFor(objectives, view, objectiveId);
  if (list.length === 0) return null;

  async function move(id: string, name: string, to: 'paused' | 'active', live: number, silent = false) {
    setBusy(id);
    setError(null);
    try {
      await api.update(id, { status: to satisfies ObjectiveStatus });
      onChanged();
      const back = to === 'paused' ? 'active' : 'paused';
      pushToast({
        text: silent ? `${to === 'paused' ? 'Paused' : 'Resumed'} "${name}" again.` : pauseToastText(name, to, live),
        persist: true,
        reverse: silent ? undefined : { label: to === 'paused' ? 'Resume' : 'Pause again', onReverse: () => void move(id, name, back, live, true) },
      });
    } catch (e) {
      setError(objErrorText(e, `Could not ${to === 'paused' ? 'pause' : 'resume'} "${name}".`));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="obj-controls" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h2 id="obj-controls" className="text-lg font-semibold">Pause and resume</h2>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {list.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
            <div className="grid min-w-0 flex-1 gap-1">
              <p className="break-words font-semibold">{o.name}</p>
              <p className="text-sm">{o.status === 'paused' ? 'Paused. Nothing will post.' : `Active. ${o.waiting} ${o.waiting === 1 ? 'post' : 'posts'} waiting.`}</p>
            </div>
            {canWrite && (
              <BusyButton variant="secondary" busy={busy === o.id} busyLabel={o.status === 'paused' ? 'Resuming…' : 'Pausing…'} onClick={() => void move(o.id, o.name, o.status === 'paused' ? 'active' : 'paused', o.live)}>
                {o.status === 'paused' ? 'Resume' : 'Pause'}
              </BusyButton>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-sm font-medium text-red-800 dark:text-red-300">{error}</p>}
      {!canWrite && <p className="text-sm text-neutral-600 dark:text-neutral-400">Only managers can pause or resume.</p>}
    </section>
  );
}

/**
 * Clears a failed or unknown post off Today. It only marks the schedule as not posted: nothing is sent to
 * Facebook or Instagram. The server runs after the 8 s Undo hold, and refuses if a live post exists.
 */
export function ClearAction({ post, kind, onChanged }: { post: TodayPost; kind: 'failed' | 'unknown'; onChanged: () => void }) {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canWrite) return null;
  const clear = () => {
    setBusy(true);
    setError(null);
    pushToast({
      text: 'Clearing this post from Today…',
      undo: { label: 'Undo', onUndo: () => { setBusy(false); pushToast({ text: 'Cancelled. Nothing changed.' }); } },
      onExpire: async () => {
        try {
          await api.dismissSchedule(post.objective_id, post.item_id);
          pushToast({ text: 'Cleared. Nothing was posted.' });
          onChanged();
        } catch (e) {
          setError(objErrorText(e, 'Could not clear it. Nothing was posted.'));
          pushToast({ text: 'Could not clear it. Nothing was posted.' });
        } finally {
          setBusy(false);
        }
      },
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <BusyButton variant="secondary" busy={busy} busyLabel="Clearing…" onClick={clear}>{kind === 'unknown' ? 'It did not post. Clear it' : 'Clear it'}</BusyButton>
      {error && <p role="alert" className="text-sm font-medium text-red-800 dark:text-red-300">{error}</p>}
    </div>
  );
}

/**
 * Buttons for a post that was held while its objective was paused (owner rule Q5): nothing posts by itself.
 * Reschedule +1 day and Post now are real posts, so each asks once in the confirm dialog. Drop never posts.
 */
export function HeldActions({ post, view, onChanged }: { post: TodayPost; view: TodayView; onChanged: () => void }) {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [busy, setBusy] = useState(false);
  const [what, setWhat] = useState('');
  const [asking, setAsking] = useState<'Reschedule' | 'Post now' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [times, setTimes] = useState<Record<string, string>>({});
  const opener = useRef<HTMLElement | null>(null);
  if (!canWrite) return null;
  const check = heldCheck(post, view);
  if (!check.ok) return <p className="text-sm">{check.reason}</p>;

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(true);
    setWhat(label);
    setError(null);
    try {
      pushToast({ text: await fn() });
      onChanged();
    } catch (e) {
      setError(objErrorText(e, `${label} did not work. Nothing was posted.`));
    } finally {
      setBusy(false);
      setAsking(null);
      opener.current?.focus();
    }
  }

  const ask = (which: 'Reschedule' | 'Post now') => { opener.current = document.activeElement as HTMLElement | null; setTimes(rescheduleTimes(post, Date.now())); setAsking(which); };
  const cancelAsk = () => { setAsking(null); opener.current?.focus(); };

  const reschedule = () => run('Reschedule', async () => {
    await api.setSchedule(post.objective_id, post.item_id, times, false);
    return 'Rescheduled one day later. It will post by itself then.';
  });

  // shortcut: no route clears a held row, so Drop schedules a test row 10 min ahead (dry_run true, never posts) and cancels it at once. Replace with a real "drop" route when the planner gets one.
  // The two server calls run only after the 8 s Undo hold ends, so nothing changes if the person taps Undo.
  const drop = () => {
    setBusy(true);
    setWhat('Drop');
    setError(null);
    pushToast({
      text: 'Dropping this post…',
      undo: { label: 'Undo', onUndo: () => { setBusy(false); pushToast({ text: 'Drop cancelled. Nothing changed.' }); } },
      onExpire: async () => {
        try {
          const at = new Date(Date.now() + 10 * 60_000).toISOString();
          const times = Object.fromEntries(post.channels.map((c) => [c, at]));
          await api.setSchedule(post.objective_id, post.item_id, times, true);
          await api.cancelSchedule(post.objective_id, post.item_id);
          pushToast({ text: 'Dropped. It will not be posted.' });
          onChanged();
        } catch (e) {
          setError(objErrorText(e, 'Drop did not work. Nothing was posted.'));
          pushToast({ text: 'Drop did not work. Nothing was posted.' });
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const postNow = () => run('Post now', async () => {
    await api.postNow(post.objective_id, post.item_id, false);
    return 'Sent. The result is on the post page.';
  });

  const what1 = post.caption_start || 'This post';
  const when1 = asking === 'Reschedule' ? formatDenver(Object.values(times)[0]) : 'Right now';

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <BusyButton variant="secondary" busy={busy && what === 'Reschedule'} busyLabel="Rescheduling…" disabled={busy} onClick={() => ask('Reschedule')}>Reschedule +1 day</BusyButton>
        <BusyButton variant="secondary" busy={busy && what === 'Post now'} busyLabel="Posting…" disabled={busy} onClick={() => ask('Post now')}>Post now</BusyButton>
        <BusyButton variant="secondary" busy={busy && what === 'Drop'} busyLabel="Dropping…" disabled={busy} onClick={() => void drop()}>Drop</BusyButton>
      </div>
      {error && <p role="alert" className="text-sm font-medium text-red-800 dark:text-red-300">{error}</p>}
      {asking && (
        <ConfirmPost
          title={asking === 'Reschedule' ? 'Schedule this post?' : 'Post now?'}
          what={what1} channels={post.channels} when={when1}
          postLabel={asking === 'Reschedule' ? 'Schedule' : 'Post'} busyLabel={asking === 'Reschedule' ? 'Scheduling…' : 'Posting…'}
          busy={busy} onCancel={cancelAsk} onPost={() => void (asking === 'Reschedule' ? reschedule() : postNow())}
        />
      )}
    </div>
  );
}
