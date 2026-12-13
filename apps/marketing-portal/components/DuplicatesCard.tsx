'use client';

import { useCallback, useEffect, useState } from 'react';
import Media from './Media';
import Wait from './Wait';
import { BusyButton, msg } from './ui';
import IdChip from './IdChip';
import type { DuplicateCopy, DuplicatesInfo, createApi } from '../lib/api';
import { formatSize, formatWhen } from '../lib/library';

type Api = ReturnType<typeof createApi>;

const KIND: Record<DuplicateCopy['kind'], string> = { exact: 'Same file', near: 'Same picture, other size or quality' };

/**
 * Duplicates of one photo. Nothing here deletes anything: a hidden copy keeps its file, tags and place in old Reels.
 * - On the photo that stays visible: the copies hidden under it, each with why and an Undo button.
 * - On a hidden copy: which photo it is hidden under, why, and Undo.
 * `onChanged` runs after Undo or Hide again worked, so the page can reload the list.
 */
export default function DuplicatesCard({ assetId, api, onOpen, onChanged }: { assetId: string; api: Api; onOpen: (id: string) => void; onChanged: () => void | Promise<void> }) {
  const [info, setInfo] = useState<DuplicatesInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setInfo(await api.assetDuplicates(assetId));
    } catch (e) {
      setError(msg(e, 'Could not load the duplicates.'));
    } finally {
      setLoading(false);
    }
  }, [api, assetId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(copy: DuplicateCopy, run: () => Promise<unknown>, failText: string) {
    if (busyId) return;
    setBusyId(copy.id);
    setActionError(null);
    try {
      await run();
      await load();
      await onChanged();
    } catch (e) {
      setActionError(msg(e, failText));
    } finally {
      setBusyId(null);
    }
  }

  const row = (c: DuplicateCopy, canOpen: boolean) => (
    <li key={c.id} className="grid grid-cols-[4.5rem_1fr] gap-3 rounded-lg border border-neutral-200 p-2 dark:border-neutral-800">
      <Media url={c.thumb_url} mime="image/jpeg" alt="" thumb className="aspect-[4/3] w-full rounded" />
      <div className="grid min-w-0 gap-1 text-sm">
        <span className="truncate font-medium">{c.name}</span>
        <span className="text-xs text-neutral-600 dark:text-neutral-400">
          {KIND[c.kind]} · {formatSize(c.size_bytes)} · {c.captured_at ? `Taken ${formatWhen(c.captured_at)}` : `Uploaded ${formatWhen(c.created_at)}`}
        </span>
        <span className="text-xs text-neutral-600 dark:text-neutral-400">Why: {c.reason}</span>
        <div className="flex flex-wrap items-center gap-2">
          <IdChip id={c.id} label="Asset ID" />
          {canOpen && (
            <button type="button" onClick={() => onOpen(c.id)} className="min-h-11 px-2 text-sm font-medium underline">
              Open
            </button>
          )}
        </div>
      </div>
    </li>
  );

  if (loading && !info) return <Wait active message="Loading the duplicates" scroll={false} />;
  if (error) return <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} />;
  if (!info || (info.hidden_copies.length === 0 && !info.hidden_under)) return null;

  const under = info.hidden_under;
  return (
    <section aria-label="Duplicates" className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <h3 className="text-sm font-medium">Duplicates</h3>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">Nothing is deleted. A hidden copy keeps its file, tags and place in old Reels. Undo puts it back in the Library.</p>

      {under && (
        <div className="grid gap-2">
          <p className="text-sm">
            {under.state === 'hidden' ? 'This copy is hidden. The Library shows this one instead:' : 'This copy was brought back. The better copy is:'}
          </p>
          <ul className="grid gap-2">{row(under, true)}</ul>
          {under.state === 'hidden' ? (
            <BusyButton variant="secondary" busy={busyId === assetId} busyLabel="Bringing it back…" onClick={() => change(under, () => api.undoDuplicate(assetId), 'Could not bring it back.')} className="self-start">
              Undo: bring this copy back
            </BusyButton>
          ) : (
            <BusyButton variant="secondary" busy={busyId === assetId} busyLabel="Hiding…" onClick={() => change(under, () => api.hideDuplicateAgain(assetId), 'Could not hide it again.')} className="self-start">
              Hide this copy again
            </BusyButton>
          )}
        </div>
      )}

      {info.hidden_copies.length > 0 && (
        <div className="grid gap-2">
          <p className="text-sm">{info.hidden_copies.length === 1 ? 'A worse copy of this picture:' : `${info.hidden_copies.length} worse copies of this picture:`}</p>
          <ul className="grid gap-2">
            {info.hidden_copies.map((c) => (
              <li key={c.id} className="grid gap-2">
                <ul>{row(c, true)}</ul>
                <p className="text-xs font-medium">{c.state === 'hidden' ? 'Hidden from the Library' : 'Brought back: shown in the Library'}</p>
                {c.state === 'hidden' ? (
                  <BusyButton variant="secondary" busy={busyId === c.id} busyLabel="Bringing it back…" onClick={() => change(c, () => api.undoDuplicate(c.id), 'Could not bring it back.')} className="self-start">
                    Undo: bring this copy back
                  </BusyButton>
                ) : (
                  <BusyButton variant="secondary" busy={busyId === c.id} busyLabel="Hiding…" onClick={() => change(c, () => api.hideDuplicateAgain(c.id), 'Could not hide it again.')} className="self-start">
                    Hide this copy again
                  </BusyButton>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {actionError && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {actionError}
        </p>
      )}
    </section>
  );
}
