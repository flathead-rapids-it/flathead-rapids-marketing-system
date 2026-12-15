'use client';

// The Emails page (design 3.2 and 3.3): a list with tabs, or a month calendar. Everything the person chose lives in the address:
// ?tab=all|drafts|scheduled|sent &view=list|calendar &month=2026-12 &day= &q= &page= &canceled=1
import { useMemo, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { secondary } from '../ui';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad } from '../people/parts';
import { BusyButton, Confirm } from './parts';
import { EmailsCalendar } from './EmailsCalendar';
import { SendStatusBadge } from './SendsPage';
import { KIND_LABEL, cancelText, SEND_PAGE, canCancel, mailApi, pct, sendHref, type ReportRow, type Send } from '../../lib/mail-api';
import { totalsApi } from '../../lib/mail-api-totals';
import { EMAIL_EDIT, EMAIL_NEW, EMAIL_TABS, type EmailTab } from '../../lib/mail-routes';
import { DEFAULT_ZONE, duplicateBody, parseDay, parseMonth, thisMonth, validZone, whenIn } from '../../lib/mail-calendar';
import { errorText } from '../../lib/pageError';

export const TAB_LABEL: Record<EmailTab, string> = { all: 'All', drafts: 'Drafts', scheduled: 'Scheduled', sent: 'Sent' };
const TAB_STATUS: Record<EmailTab, string | null> = { all: null, drafts: 'draft', scheduled: 'scheduled', sent: 'sent' };
export const parseTab = (v: string | null): EmailTab => ((EMAIL_TABS as readonly string[]).includes(v ?? '') ? (v as EmailTab) : 'all');

const EMPTY: Record<EmailTab, string> = {
  all: 'No emails yet.', drafts: 'No drafts. Start one when you are ready.', scheduled: 'Nothing is scheduled.', sent: 'Nothing has been sent yet.',
};

/** The chip text for a draft the sweeper returned to draft (design 6.2), else null. */
export const returnedText = (s: Pick<Send, 'status' | 'error'>): string | null => (s.status === 'draft' && s.error ? `Returned to draft: ${s.error}` : null);

/** The time a row shows: when it starts, when it ended, when it started or when it was made, in the club zone. */
export function rowTime(s: Pick<Send, 'status' | 'scheduled_at' | 'finished_at' | 'started_at' | 'created_at'>, zone: string): string {
  if (s.status === 'scheduled' && s.scheduled_at) return `Starts ${whenIn(s.scheduled_at, zone)}`;
  if (s.finished_at) return `Finished ${whenIn(s.finished_at, zone)}`;
  if (s.started_at) return `Started ${whenIn(s.started_at, zone)}`;
  return `Made ${whenIn(s.created_at, zone)}`;
}

/** The address a copy opens at: the checklist once it exists (PR 6), else the detail page. */
export const copyHref = (id: string): string => (EMAIL_EDIT ? `${EMAIL_EDIT}?id=${encodeURIComponent(id)}` : sendHref(id));

export function EmailRow({ send: s, stat, audience, zone, onCancel, onDuplicate, dupBusy, cancelBusy }: {
  send: Send; stat?: ReportRow; audience: string; zone: string;
  onCancel?: () => void | Promise<void>; onDuplicate?: () => void; dupBusy?: boolean; cancelBusy?: boolean;
}) {
  const returned = returnedText(s);
  return (
    <li className={`grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700 ${s.status === 'canceled' ? 'opacity-70' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <a href={sendHref(s.id)} className="inline-flex min-h-11 min-w-0 items-center break-words text-lg font-medium underline underline-offset-2">{s.name}</a>
        <IdChip id={s.id} label="Email ID" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {returned ? <Badge tone="bad">{returned}</Badge> : <SendStatusBadge s={s.status} />}
        <Badge tone="plain">{KIND_LABEL[s.type]}</Badge>
        <span className="text-sm">To: {audience}{s.recipient_count !== null ? ` (${s.recipient_count})` : ''}</span>
      </div>
      <p className={`text-sm ${muted}`}>{rowTime(s, zone)}</p>
      {stat && stat.mailed > 0 && <p className="text-sm">Delivered {stat.delivered} ({pct(stat.delivered_rate)}). Bounced {stat.bounced} ({pct(stat.bounce_rate)}).</p>}
      <div className="flex flex-wrap items-start gap-2">
        <a href={sendHref(s.id)} className={`${secondary} inline-flex items-center`}>{s.status === 'draft' ? 'Resume' : 'View'}</a>
        <BusyButton variant="secondary" busy={dupBusy} busyLabel="Copying…" onClick={onDuplicate}>Duplicate</BusyButton>
        {canCancel(s.status) && onCancel && (
          <details className="group">
            <summary className={`${secondary} inline-flex cursor-pointer list-none items-center`}>More</summary>
            <div className="mt-2">
              <Confirm text={cancelText(s.status)} yes="Cancel this email" busy={cancelBusy} onYes={onCancel}>
                {(open) => <button type="button" className={secondary} onClick={open}>Cancel email</button>}
              </Confirm>
            </div>
          </details>
        )}
      </div>
    </li>
  );
}

export default function EmailsList() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [tabParam, setTab] = useQueryParam('tab');
  const [viewParam, setView] = useQueryParam('view');
  const [monthParam, setMonth] = useQueryParam('month');
  const [dayParam, setDay] = useQueryParam('day');
  const [q, setQ] = useQueryParam('q');
  const [pageParam, setPage] = useQueryParam('page');
  const [canceledParam, setCanceled] = useQueryParam('canceled');
  const [busyId, setBusyId] = useState<{ id: string; what: 'dup' | 'cancel' } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const tab = parseTab(tabParam);
  const calendar = viewParam === 'calendar';
  const page = Math.max(0, Number(pageParam) || 0);
  const showCanceled = canceledParam === '1';
  const zoneLoad = useLoad(() => api.settings(), [api]);
  const zone = validZone(zoneLoad.data?.data.find((r) => r.key === 'timezone')?.value ?? DEFAULT_ZONE);
  const month = parseMonth(monthParam) ?? thisMonth(new Date(), zone);
  const day = parseDay(dayParam);

  const load = useLoad(async () => {
    if (calendar) return null;
    const [sends, stats, groups, segments] = await Promise.all([
      api.sends({ status: TAB_STATUS[tab], page }),
      totalsApi(shared).reportSendsInRange({ limit: 100 }).then((r) => r.data, () => [] as ReportRow[]),
      api.groups().then((r) => r.data, () => []),
      api.segments().then((r) => r.data, () => []),
    ]);
    const names = new Map<string, string>([...groups, ...segments].map((x) => [x.id, x.name]));
    return { sends: sends.data, stats: new Map(stats.map((x) => [x.id, x])), names };
  }, [api, shared, calendar, tab, page]);

  const rawRows = load.data?.sends ?? [];
  const needle = (q ?? '').trim().toLowerCase();
  const rows = rawRows
    .filter((s) => tab !== 'all' || showCanceled || s.status !== 'canceled')
    .filter((s) => !needle || s.name.toLowerCase().includes(needle) || s.subject.toLowerCase().includes(needle));
  const audienceName = (s: Send) => load.data?.names.get(s.audience.source?.group_id ?? s.audience.source?.segment_id ?? '') ?? 'Custom audience';

  async function duplicate(s: Send) {
    setBusyId({ id: s.id, what: 'dup' }); setProblem(null);
    try {
      const made = await api.createSend(duplicateBody(s));
      window.location.assign(copyHref(made.data.id)); // stays busy until the page changes, so a second tap cannot make a second copy
    } catch (e) {
      setProblem(`The copy was not made. ${errorText(e)}`); setBusyId(null);
    }
  }
  async function cancel(s: Send) {
    setBusyId({ id: s.id, what: 'cancel' }); setProblem(null);
    try { await api.cancelSend(s.id); load.reload(); } catch (e) { setProblem(`Cancel did not work. ${errorText(e)}`); }
    setBusyId(null);
  }

  return (
    <PeoplePage title="Emails" linkParams={{ tab: tab === 'all' ? null : tab, view: calendar ? 'calendar' : null, month: calendar ? monthParam : null, day: calendar ? day : null, q, page: page ? String(page) : null, canceled: showCanceled ? '1' : null }}
      actions={<a href={EMAIL_NEW} className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-brand px-4 font-semibold text-white sm:w-auto">New email</a>}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Emails" className="flex gap-1 overflow-x-auto border-b border-neutral-300 dark:border-neutral-700">
          {EMAIL_TABS.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={!calendar && tab === t} onClick={() => { setView(null); setTab(t === 'all' ? null : t); setPage(null); }}
              className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${!calendar && tab === t ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}>{TAB_LABEL[t]}</button>
          ))}
        </div>
        <div role="group" aria-label="View" className="flex gap-2">
          {(['list', 'calendar'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={(v === 'calendar') === calendar} onClick={() => { setView(v === 'calendar' ? 'calendar' : null); setDay(null); }}
              className={`min-h-11 rounded-lg border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${(v === 'calendar') === calendar ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>{v === 'list' ? 'List' : 'Calendar'}</button>
          ))}
        </div>
      </div>
      {problem && <p role="alert" className="rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">{problem}</p>}
      {calendar ? (
        <EmailsCalendar api={api} shared={shared} zone={zone} month={month} day={day} onMonth={(m) => setMonth(m)} onDay={(d) => setDay(d)} />
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <Labeled label="Search this page" className="sm:w-64"><input className={field} type="search" value={q ?? ''} onChange={(e) => setQ(e.target.value || null)} /></Labeled>
            {tab === 'all' && <label className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={showCanceled} onChange={(e) => setCanceled(e.target.checked ? '1' : null)} />Show canceled</label>}
            <span className={`pb-3 text-sm ${muted}`}>Times are in {zone}.</span>
          </div>
          <LoadState busy={load.busy} error={load.error} onRetry={load.reload} message="Loading emails" />
          {!load.busy && !load.error && rows.length === 0 && (
            <div className={card}><p>{needle ? 'No email on this page matches your search.' : EMPTY[tab]}</p><a href={EMAIL_NEW} className="inline-flex min-h-11 items-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">New email</a></div>
          )}
          {!load.busy && !load.error && rows.length > 0 && (
            <ul className="grid gap-2">
              {rows.map((s) => <EmailRow key={s.id} send={s} stat={load.data?.stats.get(s.id)} audience={audienceName(s)} zone={zone}
                dupBusy={busyId?.id === s.id && busyId.what === 'dup'} cancelBusy={busyId?.id === s.id && busyId.what === 'cancel'} onDuplicate={() => duplicate(s)} onCancel={() => cancel(s)} />)}
            </ul>
          )}
          {!load.error && (page > 0 || rawRows.length === SEND_PAGE) && (
            <div className="flex items-center gap-2">
              <button type="button" className={secondary} disabled={page === 0} onClick={() => setPage(page > 1 ? String(page - 1) : null)}>Previous</button>
              <span className="text-sm">Page {page + 1}</span>
              <button type="button" className={secondary} disabled={rawRows.length < SEND_PAGE} onClick={() => setPage(String(page + 1))}>Next</button>
            </div>
          )}
        </>
      )}
    </PeoplePage>
  );
}
