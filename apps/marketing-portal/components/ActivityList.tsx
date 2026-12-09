'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Wait from './Wait';
import { ApiError, type ActivityRow, type createApi } from '../lib/api';
import { formatWhen } from '../lib/library';
import { activityText } from '../lib/tags';

type Api = ReturnType<typeof createApi>;

/** The last changes on a photo, 20 at a time. `refreshKey` changes after an edit, so the new row shows up. */
export default function ActivityList({ assetId, api, refreshKey }: { assetId: string; api: Api; refreshKey: number }) {
  const [rows, setRows] = useState<ActivityRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);

  const load = useCallback(
    async (cursor?: string | null) => {
      const mine = ++run.current;
      setLoading(true);
      setError(null);
      try {
        const res = await api.assetActivity(assetId, cursor);
        if (mine !== run.current) return;
        setRows((have) => (cursor ? [...have, ...res.data.filter((r) => !have.some((h) => h.id === r.id))] : res.data));
        setNext(res.next_cursor ?? null);
      } catch (e) {
        if (mine !== run.current) return;
        setError(e instanceof ApiError ? e.message : 'Could not load the history.');
      } finally {
        if (mine === run.current) setLoading(false);
      }
    },
    [api, assetId]
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <section aria-label="History" className="grid gap-2">
      <h3 className="text-sm font-medium">History</h3>
      {error && <Wait active={false} message="" error={error} onRetry={() => void load(rows.length && next ? next : null)} scroll={false} />}
      {!error && !loading && rows.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No changes yet.</p>}
      {rows.length > 0 && (
        <ul className="grid gap-2 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="[overflow-wrap:anywhere]">
              <span className="font-medium">{r.actor_name || 'Someone'}</span> {activityText(r)}
              <span className="block text-xs text-neutral-500">{formatWhen(r.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
      {loading && <p className="text-sm text-neutral-600 dark:text-neutral-400">Loading…</p>}
      {next && !loading && (
        <button type="button" onClick={() => void load(next)} className="min-h-11 self-start rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
          Show more
        </button>
      )}
    </section>
  );
}
