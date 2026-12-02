'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import { useAuth } from './AuthProvider';
import { msg } from './ui';
import type { HistoryEntry } from '../lib/api';
import { historyLabel, whoText } from '../lib/campaigns';
import { formatWhen } from '../lib/library';

/** What happened to a campaign, oldest first. `refresh` changes whenever the campaign does, so the list reloads. */
export default function History({ id, refresh }: { id: string; refresh: string }) {
  const api = useApi();
  const { account } = useAuth();
  const me = account?.idTokenClaims?.oid ?? account?.localAccountId;
  const [rows, setRows] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .campaignHistory(id)
      .then((r) => live && (setRows(r.data), setError(null)))
      .catch((e) => live && setError(msg(e, 'Could not load the history.')));
    return () => {
      live = false;
    };
  }, [api, id, refresh]);

  return (
    <section aria-label="History" className="grid gap-2">
      <h3 className="font-semibold">History</h3>
      {error && <p className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {!rows && !error && <p className="text-sm text-neutral-500">Loading…</p>}
      {rows && rows.length === 0 && <p className="text-sm text-neutral-500">Nothing has happened yet.</p>}
      <ol className="grid gap-2">
        {rows?.map((r, i) => (
          <li key={`${r.created_at}-${i}`} className="rounded-md border border-neutral-200 p-3 text-sm dark:border-neutral-800">
            <p><strong>{historyLabel(r.action)}</strong> by {whoText(r.actor, me)}</p>
            <p className="text-xs text-neutral-500">{formatWhen(r.created_at)}</p>
            {r.reason && <p className="mt-1 whitespace-pre-wrap break-words">{r.reason}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
