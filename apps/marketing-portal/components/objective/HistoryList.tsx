'use client';

import { useEffect, useState } from 'react';
import Wait from '../Wait';
import { formatWhen } from '../../lib/library';
import { whoText } from '../../lib/campaigns';
import { objErrorText, type HistoryRow } from '../../lib/objectives';
import { useObjApi, useRoles } from './useObjApi';

/** Words for the history actions the Planner records. */
export function actionLabel(a: string): string {
  if (a.startsWith('status:')) return `Objective ${a.slice(7)}`;
  const map: Record<string, string> = {
    created: 'Created', submitted: 'Sent for approval', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Withdrawn', revised: 'Back to draft', deleted: 'Deleted',
    scheduled: 'Scheduled', scheduled_dry_run: 'Scheduled (practice run)', schedule_cancelled: 'Schedule cancelled', post_now: 'Posted now', post_now_dry_run: 'Practice post now',
  };
  return map[a] ?? a.replace(/_/g, ' ');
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
      {!rows && !error && <p className="text-sm text-neutral-500">Loading…</p>}
      {rows?.length === 0 && <p className="text-sm text-neutral-500">Nothing has happened yet.</p>}
      <ol className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {rows?.map((r, i) => (
          <li key={`${r.created_at}-${i}`} className="rounded-md border border-neutral-200 p-3 text-sm dark:border-neutral-800">
            <p><strong>{actionLabel(r.action)}</strong> by {whoText(r.actor, me)}</p>
            <p className="text-xs text-neutral-500">{formatWhen(r.created_at)}</p>
            {r.reason && <p className="mt-1 whitespace-pre-wrap break-words">{r.reason}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
