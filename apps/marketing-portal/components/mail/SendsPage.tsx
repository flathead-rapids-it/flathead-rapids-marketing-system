'use client';

// Shared pieces of the old Sends page. The page itself is now EmailsList (PR 4). These three stay only because
// SendView (PR 5), ReportView (PR 8b) and MailHub (PR 3) still import them. Each of those PRs moves its import and the last one deletes this file.
import IdChip from '../IdChip';
import { Badge, card, muted, when } from '../people/parts';
import { KIND_LABEL, SEND_STATUS_LABEL, SEND_STATUS_TONE, sendHref, type Send } from '../../lib/mail-api';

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
