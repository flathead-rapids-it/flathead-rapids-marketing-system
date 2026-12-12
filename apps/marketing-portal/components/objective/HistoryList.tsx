'use client';

import { useEffect, useState } from 'react';
import Wait from '../Wait';
import { formatWhen } from '../../lib/library';
import { HANDOFF_PREFIX, actorName, groupHistory, isComment, isHandoff } from '../../lib/thread';
import { objErrorText, type HistoryRow } from '../../lib/objectives';
import { useObjApi, useRoles } from './useObjApi';

/** Words for the history actions the Planner records. */
export function actionLabel(a: string): string {
  if (a.startsWith('status:')) return `Objective ${a.slice(7)}`;
  const map: Record<string, string> = {
    created: 'Created', submitted: 'Sent for approval', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn', revised: 'Back to draft', deleted: 'Deleted',
    scheduled: 'Scheduled', post_deleted: 'Deleted from Facebook or Instagram', removed: 'Removed from the objective', scheduled_dry_run: 'Scheduled (practice run)', schedule_cancelled: 'Schedule cancelled', schedule_dismissed: 'Cleared from Today (not posted)', post_now: 'Posted now', post_now_dry_run: 'Practice post now', comment: 'Note', edited: 'Caption changed',
  };
  return map[a] ?? a.replace(/_/g, ' ');
}

/** The server stores a caption change as {caption:{from,to}}. A group shows the first "from" and the last "to". */
function editText(firstReason: string | null, lastReason: string): string {
  try {
    const a = JSON.parse(firstReason ?? '') as { caption?: { from?: string } };
    const b = JSON.parse(lastReason) as { caption?: { to?: string } };
    if (a.caption && b.caption) return `Was: ${a.caption.from ?? ''}\nNow: ${b.caption.to ?? ''}`;
  } catch { /* not JSON: show it as it is */ }
  return lastReason;
}

/** What happened, oldest first. `itemId` limits it to one Post. `refresh` reloads it when something changed. */
export default function HistoryList({ id, itemId, refresh }: { id: string; itemId?: string; refresh?: string }) {
  const api = useObjApi();
  const { me } = useRoles();
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setTry] = useState(0);

  useEffect(() => {
    let live = true;
    (itemId ? api.itemHistory(id, itemId) : api.history(id))
      .then((r) => live && (setRows(r.data), setError(null)))
      .catch((e) => live && setError(objErrorText(e, 'Could not load the history.')));
    return () => { live = false; };
  }, [api, id, itemId, refresh, attempt]);

  return (
    <section aria-label="History" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h3 className="font-semibold">History</h3>
      {error && <Wait active={false} message="" error={error} onRetry={() => { setError(null); setTry((n) => n + 1); }} scroll={false} />}
      {!rows && !error && <Wait active message="Loading the history" scroll={false} />}
      {rows?.length === 0 && <p className="text-sm text-neutral-500">Nothing has happened yet.</p>}
      <ol className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {rows && groupHistory(rows).map(({ rows: g, first }, i) => {
          const last = g[g.length - 1];
          const note = isComment(first);
          return (
            <li key={`${first.created_at}-${i}`} className={`rounded-md border p-3 text-sm ${note ? (isHandoff(first) ? 'border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950' : 'border-sky-200 bg-sky-50 dark:border-sky-800 dark:bg-sky-950') : 'border-neutral-200 dark:border-neutral-800'}`}>
              <p><strong>{note ? (isHandoff(first) ? 'Note for the next person' : 'Note') : actionLabel(first.action)}</strong> by {actorName(first.actor, me)}{g.length > 1 && ` (${g.length} times)`}</p>
              <p className="text-xs text-neutral-500">{formatWhen(last.created_at)}</p>
              {note
                ? <p className="mt-1 whitespace-pre-wrap break-words">{(first.reason ?? '').replace(HANDOFF_PREFIX, '')}</p>
                : last.reason && <p className="mt-1 whitespace-pre-wrap break-words">{last.action === 'edited' ? editText(first.reason, last.reason) : last.reason}</p>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
