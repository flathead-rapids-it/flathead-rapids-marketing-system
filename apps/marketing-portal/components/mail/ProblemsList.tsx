'use client';

// Reports > Problems (design 8, option B): blocked addresses added in the range, and emails the sweeper returned to draft.
// Read only. It is the suppression list (state), so a soft bounce or a delivery delay is not in it.
import { useMemo } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { Badge, LoadState, card, muted, useLoad } from '../people/parts';
import { SCOPE_LABEL, SOURCE_LABEL, sendHref, type Send, type Suppression } from '../../lib/mail-api';
import { dayLabel, whenIn } from '../../lib/mail-calendar';
import { reportsApi } from '../../lib/mail-api-reports';
import { PERSON_VIEW, reportHref, suppressionHref } from '../../lib/mail-routes';

export function ReturnedRows({ rows, zone }: { rows: Send[]; zone: string }) {
  if (!rows.length) return <p className={muted}>No email was returned to draft.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((s) => (
        <li key={s.id} className="grid gap-1 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a href={sendHref(s.id)} className="inline-flex min-h-11 min-w-0 items-center break-words text-lg font-medium underline underline-offset-2">{s.name}</a>
            <IdChip id={s.id} label="Email ID" />
          </div>
          <p className="text-sm"><Badge tone="bad">Returned to draft</Badge> {s.error}</p>
          <p className={`text-sm ${muted}`}>Last changed {whenIn(s.updated_at, zone)}</p>
        </li>
      ))}
    </ul>
  );
}

export function BlockedRows({ rows, zone }: { rows: Suppression[]; zone: string }) {
  if (!rows.length) return <p className={muted}>No address was blocked in this period.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((s) => (
        <li key={s.id} className="grid gap-1 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a href={suppressionHref(s.id)} className="inline-flex min-h-11 min-w-0 items-center break-all text-lg font-medium underline underline-offset-2">{s.address ?? s.address_norm}</a>
            <IdChip id={s.id} label="Opted-out ID" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={s.source === 'bounce' || s.source === 'complaint' ? 'bad' : 'plain'}>{SOURCE_LABEL[s.source] ?? s.source}</Badge>
            <span className="text-sm">{SCOPE_LABEL[s.scope] ?? s.scope}</span>
            <span className={`text-sm ${muted}`}>{whenIn(s.created_at, zone)}</span>
          </div>
          <p className="flex flex-wrap items-center gap-x-3 text-sm">
            {s.people.map((p) => <a key={p.id} href={`${PERSON_VIEW}?id=${encodeURIComponent(p.id)}`} className="inline-flex min-h-11 items-center underline underline-offset-2">{p.first_name} {p.last_name}</a>)}
            {s.people.length === 0 && <span className={muted}>Not linked to a person</span>}
            {s.send_id && <a href={reportHref(s.send_id)} className="inline-flex min-h-11 items-center underline underline-offset-2">From this email's report</a>}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function ProblemsPanel({ fromDay, zone }: { fromDay: string; zone: string }) {
  const shared = useApi();
  const api = useMemo(() => reportsApi(shared), [shared]);
  const blocked = useLoad(() => api.problems(fromDay), [api, fromDay]);
  const returned = useLoad(() => api.returned(), [api]);
  return (
    <>
      <section className={card} aria-label="Returned to draft">
        <h2 className="text-lg font-semibold">Returned to draft</h2>
        <p className={`text-sm ${muted}`}>Scheduled emails the system sent back to draft instead of mailing. Nothing was sent.</p>
        <LoadState busy={returned.busy} error={returned.error} onRetry={returned.reload} message="Loading returned emails" />
        {!returned.busy && !returned.error && <ReturnedRows rows={returned.data ?? []} zone={zone} />}
      </section>
      <section className={card} aria-label="Blocked addresses">
        <h2 className="text-lg font-semibold">Blocked addresses added since {dayLabel(fromDay)}</h2>
        <p className={`text-sm ${muted}`}>Bounces, spam reports and opt-outs. A soft bounce or a delivery delay does not block an address, so it is not here.</p>
        <LoadState busy={blocked.busy} error={blocked.error} onRetry={blocked.reload} message="Loading blocked addresses" />
        {!blocked.busy && !blocked.error && <BlockedRows rows={blocked.data?.rows ?? []} zone={zone} />}
        {blocked.data?.capped && <p className={`text-sm ${muted}`}>Showing the newest {blocked.data.rows.length}. Older ones are on the Opted out page.</p>}
      </section>
    </>
  );
}
