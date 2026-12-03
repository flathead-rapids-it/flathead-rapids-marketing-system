'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import { ApiError, type ReelRenderSummary } from '../lib/api';
import { shortId } from '../lib/reels';

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-3 text-sm font-medium dark:border-neutral-700';

/** Copies `text` and says so for two seconds. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className={`${btn} justify-self-start`}
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => setDone('ok'), () => setDone('fail')).finally(() => setTimeout(() => setDone('idle'), 2000));
      }}
    >
      {done === 'ok' ? 'Copied' : done === 'fail' ? 'Could not copy' : label}
    </button>
  );
}

/** The last 20 renders, newest first: time, status, a one-line error and an Open button. */
export default function ReelRecent({ onOpen }: { onOpen: (id: string) => void }) {
  const api = useApi();
  const [rows, setRows] = useState<ReelRenderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.reelRenders(20).then((r) => live && setRows(r.data)).catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load recent Reels.'));
    return () => {
      live = false;
    };
  }, [api]);

  return (
    <section aria-label="Recent Reels" className="grid gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
      <h2 className="text-sm font-semibold">Recent Reels</h2>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {rows && rows.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No Reels yet.</p>}
      <ul className="grid gap-1">
        {(rows ?? []).map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 p-2 text-sm dark:border-neutral-800">
            <time dateTime={r.created_at} className="text-xs text-neutral-600 dark:text-neutral-400">{new Date(r.created_at).toLocaleString()}</time>
            <code title={r.id}>{shortId(r.id)}</code>
            <span className="rounded-full border border-neutral-400 px-2 text-xs">{r.status}</span>
            {r.error && <span className="min-w-0 flex-1 truncate text-xs text-red-700 dark:text-red-300" title={r.error}>{r.error}</span>}
            <button type="button" className={`${btn} ml-auto`} onClick={() => onOpen(r.id)}>Open</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
