'use client';

// Reports (design 7.3): ?tab=sent|problems &range=30d &kind= &q= &page=
// Sent: one row per email that started, with the period's numbers on top. Problems: see ProblemsList.
import { useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { secondary } from '../ui';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad } from '../people/parts';
import { ProblemsPanel } from './ProblemsList';
import { StatusChip, useZone } from './ReportView';
import { KIND_LABEL, pct, type ReportRow } from '../../lib/mail-api';
import { rangeDates, totalsApi, type Totals } from '../../lib/mail-api-totals';
import { whenIn } from '../../lib/mail-calendar';
import { RANGE_KEYS, RANGE_LABEL, SENT_PAGE, filterSent, hasMore, isYoung, parseKindParam, parseRange, parseReportTab } from '../../lib/mail-api-reports';
import { REPORT_TABS, reportHref, type ReportTab } from '../../lib/mail-routes';

export const TAB_LABEL: Record<ReportTab, string> = { sent: 'Sent', problems: 'Problems' };

/** The period's numbers. Days come from the answer (UTC days). Words: "addresses mailed", "Opted out in this period". */
export function TotalsStrip({ t }: { t: Totals }) {
  const tile = (label: string, n: number, note?: string) => (
    <div key={label} className="rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <dt className="text-sm font-medium">{label}</dt>
      <dd className="text-3xl font-semibold">{n}</dd>
      {note && <dd className={`text-sm ${muted}`}>{note}</dd>}
    </div>
  );
  return (
    <section className="grid gap-2" aria-label="Totals">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tile('Delivered', t.delivered, `${pct(t.rates.delivered)} of ${t.mailed} addresses mailed`)}
        {tile('Bounced', t.bounced, pct(t.rates.bounced))}
        {tile('Complaints', t.complained, pct(t.rates.complained))}
        {t.tracking_on && tile('Clicked', t.clicked, `of ${t.mailed} addresses mailed`)}
        {t.tracking_on && tile('Opened (estimate)', t.opened, `of ${t.mailed} addresses mailed. Not reliable.`)}
        {tile('Opted out in this period', t.opted_out, 'Used the unsubscribe link')}
      </dl>
      <p className={`text-sm ${muted}`}>
        {t.sends} {t.sends === 1 ? 'send' : 'sends'} started from {t.from} to {t.to} (days are UTC). That includes failed and canceled sends. Rates are of the mails accepted for delivery.
        {!t.tracking_on && ' Opens and clicks are not tracked right now.'}
      </p>
    </section>
  );
}

export function SentRows({ rows, zone, now }: { rows: ReportRow[]; zone: string; now?: number }) {
  return (
    <ul className="grid gap-2">
      {rows.map((s) => {
        const young = isYoung(s.started_at, now);
        return (
          <li key={s.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <a href={reportHref(s.id)} className="inline-flex min-h-11 min-w-0 items-center break-words text-lg font-medium underline underline-offset-2">{s.name}</a>
              <IdChip id={s.id} label="Email ID" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip s={s.status} /><Badge tone="plain">{KIND_LABEL[s.type]}</Badge>
              {s.started_at && <span className={`text-sm ${muted}`}>Started {whenIn(s.started_at, zone)}</span>}
            </div>
            <p className="text-sm">
              <span className="font-medium">{s.delivered} delivered</span> ({pct(s.delivered_rate)}), <span className="font-medium">{s.bounced} bounced</span> ({pct(s.bounce_rate)}), <span className="font-medium">{s.complained} {s.complained === 1 ? 'complaint' : 'complaints'}</span> ({pct(s.complaint_rate)}), of {s.mailed} accepted
            </p>
            {young && <p className={`text-sm ${muted}`}>Started less than an hour ago. Results are still arriving.</p>}
            {!young && s.complained > 0 && <p><Badge tone="bad">{s.complained} {s.complained === 1 ? 'complaint' : 'complaints'}</Badge></p>}
          </li>
        );
      })}
    </ul>
  );
}

export default function ReportsList() {
  const shared = useApi();
  const api = useMemo(() => totalsApi(shared), [shared]);
  const zone = useZone();
  const [tabParam, setTab] = useQueryParam('tab');
  const [rangeParam, setRange] = useQueryParam('range');
  const [kindParam, setKind] = useQueryParam('kind');
  const [q, setQ] = useQueryParam('q');
  const [pageParam, setPage] = useQueryParam('page');
  const [bump, setBump] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  useReveal(panel, bump);

  const tab = parseReportTab(tabParam);
  const range = parseRange(rangeParam);
  const kind = parseKindParam(kindParam);
  const page = Math.max(0, Number(pageParam) || 0);
  const dates = useMemo(() => rangeDates(range), [range]);

  const totals = useLoad(() => api.totals(dates).then((r) => r.data, () => null), [api, dates]);
  const sent = useLoad(async () => (tab === 'sent' ? (await api.reportSendsInRange({ ...dates, limit: SENT_PAGE, offset: page * SENT_PAGE })).data : null), [api, dates, tab, page]);

  const loaded = sent.data ?? [];
  const rows = filterSent(loaded, { kind, q });
  const go = (fn: () => void) => { fn(); setBump((n) => n + 1); };

  return (
    <PeoplePage title="Reports" linkParams={{ tab: tab === 'sent' ? null : tab, range: range === '30d' ? null : range, kind, q, page: page ? String(page) : null }}>
      <div role="tablist" aria-label="Reports" className="flex gap-1 overflow-x-auto border-b border-neutral-300 dark:border-neutral-700">
        {REPORT_TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => go(() => { setTab(t === 'sent' ? null : t); setPage(null); })}
            className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${tab === t ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}>{TAB_LABEL[t]}</button>
        ))}
      </div>
      <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
        {RANGE_KEYS.map((k) => (
          <button key={k} type="button" aria-pressed={range === k} onClick={() => go(() => { setRange(k === '30d' ? null : k); setPage(null); })}
            className={`min-h-11 rounded-lg border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${range === k ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>{RANGE_LABEL[k]}</button>
        ))}
      </div>
      {tab === 'sent' && (
        <>
          {totals.data && <TotalsStrip t={totals.data} />}
          {!totals.busy && !totals.data && <p className={`text-sm ${muted}`}>The period's numbers could not be loaded. The list below still works.</p>}
        </>
      )}
      <div ref={panel} className={`grid gap-3 ${REVEAL_MARGIN}`}>
        {tab === 'problems' && <ProblemsPanel fromDay={dates.from} zone={zone} />}
        {tab === 'sent' && (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Labeled label="Kind" className="sm:w-56">
                <select className={field} value={kind ?? ''} onChange={(e) => setKind(e.target.value || null)}>
                  <option value="">All kinds</option>
                  <option value="marketing">{KIND_LABEL.marketing}</option>
                  <option value="guaranteed">{KIND_LABEL.guaranteed}</option>
                </select>
              </Labeled>
              <Labeled label="Search this page" className="sm:w-64"><input className={field} type="search" value={q ?? ''} onChange={(e) => setQ(e.target.value || null)} /></Labeled>
              <span className={`pb-3 text-sm ${muted}`}>Times are in {zone}.</span>
            </div>
            <LoadState busy={sent.busy} error={sent.error} onRetry={sent.reload} message="Loading reports" />
            {!sent.busy && !sent.error && rows.length === 0 && (
              <p className={`${card} ${muted}`}>{loaded.length ? 'No email on this page matches.' : 'No email started in this period, so there is nothing to report.'}</p>
            )}
            {!sent.busy && !sent.error && rows.length > 0 && <SentRows rows={rows} zone={zone} />}
            {!sent.error && (page > 0 || hasMore(loaded.length)) && (
              <div className="flex items-center gap-2">
                <button type="button" className={secondary} disabled={page === 0} onClick={() => go(() => setPage(page > 1 ? String(page - 1) : null))}>Previous</button>
                <span className="text-sm">Page {page + 1}</span>
                <button type="button" className={secondary} disabled={!hasMore(loaded.length)} onClick={() => go(() => setPage(String(page + 1)))}>Next</button>
              </div>
            )}
          </>
        )}
      </div>
    </PeoplePage>
  );
}
