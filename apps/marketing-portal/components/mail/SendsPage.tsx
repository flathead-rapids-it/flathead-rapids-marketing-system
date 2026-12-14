'use client';

import { useMemo } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { secondary } from '../ui';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad, when } from '../people/parts';
import { KIND_LABEL, SEND_PAGE, SEND_STATUSES, SEND_STATUS_LABEL, SEND_STATUS_TONE, mailApi, parseSendStatus, sendHref, type Send } from '../../lib/mail-api';

export function SendStatusBadge({ s }: { s: Send['status'] }) {
  return <Badge tone={SEND_STATUS_TONE[s]}>{SEND_STATUS_LABEL[s]}</Badge>;
}

/** What a send row says about timing: when it is set to start, when it ended, or when it was made. */
export const sendWhen = (s: Pick<Send, 'status' | 'scheduled_at' | 'finished_at' | 'started_at' | 'created_at'>): string =>
  s.status === 'scheduled' && s.scheduled_at ? `Starts ${when(s.scheduled_at)}` : s.finished_at ? `Finished ${when(s.finished_at)}` : s.started_at ? `Started ${when(s.started_at)}` : `Made ${when(s.created_at)}`;

export function SendRows({ rows }: { rows: Send[] }) {
  if (!rows.length) return <p className={`${card} ${muted}`}>No sends here yet.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((s) => (
        <li key={s.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a href={sendHref(s.id)} className="inline-flex min-h-11 min-w-0 items-center break-words text-lg font-medium underline underline-offset-2">{s.name}</a>
            <IdChip id={s.id} label="Send ID" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SendStatusBadge s={s.status} /><Badge tone="plain">{KIND_LABEL[s.type]}</Badge>
            {s.recipient_count !== null && <span className="text-sm">{s.recipient_count} addresses</span>}
            <span className={`text-sm ${muted}`}>{sendWhen(s)}</span>
          </div>
          <p className={`text-sm ${muted}`}>Subject: {s.subject}</p>
        </li>
      ))}
    </ul>
  );
}

/** All sends, newest first. The status filter and the page live in the address. */
export default function SendsPage() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [statusParam, setStatus] = useQueryParam('status');
  const [pageParam, setPage] = useQueryParam('page');
  const status = parseSendStatus(statusParam);
  const page = Math.max(0, Number(pageParam) || 0);
  const load = useLoad(() => api.sends({ status, page }), [api, status, page]);
  const rows = load.data?.data ?? [];
  return (
    <PeoplePage title="Sends" linkParams={{ status, page: page ? String(page) : null }}
      actions={<><a href="/mail/sends/new/" className="inline-flex min-h-11 items-center rounded-lg bg-brand px-4 font-semibold text-white">New send</a><a href="/mail/" className={`${secondary} inline-flex items-center`}>Mail home</a></>}>
      <Labeled label="Show" className="sm:w-64">
        <select className={field} value={status ?? ''} onChange={(e) => { setStatus(e.target.value || null); setPage(null); }}>
          <option value="">All sends</option>
          {SEND_STATUSES.map((s) => <option key={s} value={s}>{SEND_STATUS_LABEL[s]}</option>)}
        </select>
      </Labeled>
      <LoadState busy={load.busy} error={load.error} onRetry={load.reload} message="Loading sends" />
      {!load.busy && !load.error && <SendRows rows={rows} />}
      {!load.error && (page > 0 || rows.length === SEND_PAGE) && (
        <div className="flex items-center gap-2">
          <button type="button" className={secondary} disabled={page === 0} onClick={() => setPage(page > 1 ? String(page - 1) : null)}>Previous</button>
          <span className="text-sm">Page {page + 1}</span>
          <button type="button" className={secondary} disabled={rows.length < SEND_PAGE} onClick={() => setPage(String(page + 1))}>Next</button>
        </div>
      )}
    </PeoplePage>
  );
}
