'use client';

import { useCallback, useEffect, useState } from 'react';
import IdChip from '../IdChip';
import VariantThumb from '../VariantThumb';
import Wait from '../Wait';
import { useApi } from '../Shell';
import { Alert, primary, secondary } from '../ui';
import { approveRow, isMine, loadQueue, openLink, undoApprove, visibleRows, waitingSince, type ApprovalRow } from '../../lib/approvals';
import { CHANNEL_LABEL, KIND_LABEL, objErrorText } from '../../lib/objectives';
import { holdDecision, restoreItems } from '../../lib/review';
import { pushToast } from '../../lib/toast';
import { useRoles } from './useObjApi';

/** Posts waiting for approval, across objectives. Admins approve (with Undo). Everyone else sees their own, read only. */
export default function ApprovalQueue() {
  const api = useApi();
  const { isAdmin, me } = useRoles();
  const [rows, setRows] = useState<ApprovalRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await loadQueue(api);
      setRows(r.data);
      setTotal(r.total);
    } catch (e) {
      setError(objErrorText(e, 'Could not load the approvals.'));
    } finally {
      setLoading(false);
    }
  }, [api]);
  useEffect(() => void load(), [load]);

  async function approve(row: ApprovalRow) {
    setBusy(row.item_id);
    setProblem(null);
    try {
      await approveRow(api, row);
    } catch (e) {
      setProblem(objErrorText(e, 'Could not approve.'));
      setBusy(null);
      void load();
      return;
    }
    setBusy(null);
    const { remaining, restore } = holdDecision(rows, [row.item_id]);
    setRows(remaining);
    setTotal((t) => Math.max(0, t - 1));
    pushToast({
      text: 'Approved.',
      undo: {
        onUndo: () => {
          setRows((r) => restoreItems(r, restore));
          setTotal((t) => t + 1);
          undoApprove(api, row).catch((e) => {
            // Could not go back to draft (for example a time is already set): the post stays approved.
            setRows((r) => r.filter((x) => x.item_id !== row.item_id));
            setTotal((t) => Math.max(0, t - 1));
            pushToast({ text: `Still approved. ${objErrorText(e, 'Could not undo.')}`, ms: 8000 });
          });
        },
      },
    });
  }

  const shown = visibleRows(rows, isAdmin, me);
  const more = isAdmin && total > rows.length;

  return (
    <main className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 p-4 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Approvals</h1>
        {!loading && !error && <span className="text-sm text-neutral-600 dark:text-neutral-400">{isAdmin ? `${total} waiting` : `${shown.length} of yours waiting`}</span>}
        <button type="button" onClick={() => { setLoading(true); void load(); }} className={`${secondary} ml-auto`}>Refresh</button>
      </header>
      {!isAdmin && !loading && !error && <p className="text-sm">You can see your own posts here. An admin approves them.</p>}
      {isAdmin && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reject is not on this page yet. Tap Open on a post to reject it.</p>}
      {problem && <Alert>{problem}</Alert>}
      {loading && <Wait active message="Loading the approvals" scroll={false} />}
      {error && <Wait active={false} message="" error={error} onRetry={() => { setLoading(true); void load(); }} scroll={false} />}
      {!loading && !error && shown.length === 0 && <p role="status" className="text-sm">Nothing is waiting for approval.</p>}
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2" aria-label="Posts waiting for approval">
        {shown.map((r) => (
          <li key={r.item_id} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
            {r.photo_variant_id ? <VariantThumb variantId={r.photo_variant_id} className="h-24 w-24 rounded-md" /> : <div className="flex h-24 w-24 items-center justify-center rounded-md bg-neutral-100 text-xs dark:bg-neutral-900">{r.kind === 'reel' ? 'Reel' : 'No photo'}</div>}
            <div className="grid min-w-0 content-start gap-1">
              <p className="text-sm font-semibold">{r.objective_name}</p>
              <p className="line-clamp-3 text-sm">{r.caption_start || 'No caption'}</p>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                {KIND_LABEL[r.kind]} · {r.channels.map((c) => CHANNEL_LABEL[c]).join(', ') || 'No channel'} · {waitingSince(r.waiting_since)}
                {r.planned_at ? ` · Planned ${new Date(r.planned_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
              </p>
              {isMine(r, me) && <p className="text-xs font-medium">You submitted this</p>}
            </div>
            <div className="col-span-2 flex flex-wrap items-center gap-2">
              {isAdmin && <button type="button" disabled={busy === r.item_id} onClick={() => void approve(r)} className={primary}>Approve</button>}
              <a href={openLink(r)} className={`${secondary} inline-flex items-center`}>Open</a>
              <IdChip id={r.item_id} label="Post ID" />
            </div>
          </li>
        ))}
      </ul>
      {more && <p className="text-sm">Showing the newest {rows.length}. Approve some, then Refresh to see more.</p>}
    </main>
  );
}
