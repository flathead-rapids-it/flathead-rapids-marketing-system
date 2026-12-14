'use client';

import { useEffect, useMemo } from 'react';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { ApiError } from '../../lib/api';
import { secondary } from '../ui';
import { Badge, LoadState, NotFoundPanel, PeoplePage, card, muted, useLoad } from '../people/parts';
import { SendStatusBadge } from './SendsPage';
import { KIND_LABEL, isLive, mailApi, pct, sendHref, skipReasonText, type Report, type ReportRow } from '../../lib/mail-api';

export const reportPath = (id: string) => `/mail/reports/view/?id=${encodeURIComponent(id)}`;

function Big({ label, n, rate, tone }: { label: string; n: number; rate: number | null; tone: 'ok' | 'bad' }) {
  return (
    <div className={`rounded-lg border-2 p-3 ${tone === 'ok' ? 'border-green-700' : 'border-red-700'}`}>
      <dt className="text-sm font-medium">{label}</dt>
      <dd className="text-3xl font-semibold">{n}</dd>
      <dd className={`text-sm ${muted}`}>{pct(rate)} of mails accepted</dd>
    </div>
  );
}

/** Delivered, bounced and complained first. Everything else after. Opens and clicks last: clicks are reliable, opens are not. */
export function ReportBody({ r }: { r: Report }) {
  const h = r.headline;
  const o = r.other;
  const rest: [string, number][] = [
    ['Waiting for a result', o.accepted_no_result_yet], ['Not sent yet', o.pending + o.sending], ['Failed', o.failed], ['Unknown (never sent again by itself)', o.unknown], ['Practice only', o.dry],
  ];
  const e = r.engagement;
  const tracked = e.opens_estimated.events + e.clicks_estimated.events > 0;
  return (
    <>
      <section className={card} aria-label="Results">
        <h2 className="text-lg font-semibold">What happened to {h.to_mail} addresses</h2>
        <dl className="grid gap-3 sm:grid-cols-3">
          <Big label="Delivered" n={h.delivered} rate={h.delivered_rate} tone="ok" />
          <Big label="Bounced" n={h.bounced} rate={h.bounce_rate} tone="bad" />
          <Big label="Marked as spam" n={h.complained} rate={h.complaint_rate} tone="bad" />
        </dl>
        <p className={`text-sm ${muted}`}>{h.mailed} mails were accepted for delivery. A bounced or spam-reported address is blocked from now on.</p>
      </section>
      <section className={card} aria-label="Everything else">
        <h2 className="text-lg font-semibold">Everything else</h2>
        <ul className="grid gap-1">
          {rest.filter(([, n]) => n > 0).map(([k, n]) => <li key={k}>{n} × {k}</li>)}
          {o.skipped > 0 && <li>{o.skipped} skipped:<ul className="ml-4 text-sm">{Object.entries(o.skipped_by_reason).map(([k, n]) => <li key={k}>{n} × {skipReasonText(k)}</li>)}</ul></li>}
          {r.delays > 0 && <li>{r.delays} delayed at first</li>}
          {rest.every(([, n]) => n === 0) && o.skipped === 0 && r.delays === 0 && <li className={muted}>Nothing else to report.</li>}
        </ul>
        {r.bounces.kinds.length > 0 && <p className="text-sm">Bounce kinds: {r.bounces.kinds.map((k) => `${k.n} × ${k.bounce_type ?? 'unknown'}${k.sub_type ? ` (${k.sub_type})` : ''}`).join(', ')}</p>}
        {r.complaints.kinds.length > 0 && <p className="text-sm">Spam report kinds: {r.complaints.kinds.map((k) => `${k.n} × ${k.feedback_type ?? 'unknown'}`).join(', ')}</p>}
      </section>
      <section className={card} aria-label="Opens and clicks">
        <h2 className="text-lg font-semibold">Opens and clicks <Badge tone="plain">{tracked || e.tracking_on ? 'Tracked' : 'Not tracked'}</Badge></h2>
        {!tracked && !e.tracking_on && <p className="text-sm">Opens and clicks are not tracked yet. Nothing is counted, so a zero here means nothing.</p>}
        {(tracked || e.tracking_on) && (
          <>
            <dl className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <dt className="text-sm font-medium">Clicked a link</dt>
                <dd className="text-3xl font-semibold">{e.clicks_estimated.recipients}</dd>
                <dd className={`text-sm ${muted}`}>people ({pct(e.clicked_rate)} of delivered). {e.clicks_estimated.events} clicks in all.</dd>
              </div>
              <div className="rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <dt className="text-sm font-medium">Opened (not reliable)</dt>
                <dd className="text-3xl font-semibold">{e.opens_estimated.recipients}</dd>
                <dd className={`text-sm ${muted}`}>people ({pct(e.opened_rate)} of delivered). {e.opens_estimated.events} opens in all.</dd>
              </div>
            </dl>
            <p className="text-sm">Opens are not reliable: some mail apps load the pictures on their own, so they count as opens, and others block pictures. Clicks are reliable. A mail scanner can click a link too, but that is rare.</p>
            {e.clicks_estimated.top_links.length > 0 && (
              <div>
                <h3 className="font-medium">Top links</h3>
                <ol className="grid gap-1 text-sm">
                  {e.clicks_estimated.top_links.map((l) => (
                    <li key={l.link} className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="min-w-0 break-all">{l.link}</span>
                      <span className="font-medium">{l.clicks} {l.clicks === 1 ? 'click' : 'clicks'}{l.recipients !== undefined ? `, ${l.recipients} ${l.recipients === 1 ? 'person' : 'people'}` : ''}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

export function ReportRows({ rows }: { rows: ReportRow[] }) {
  if (!rows.length) return <p className={`${card} ${muted}`}>No send has started yet, so there is nothing to report.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((s) => (
        <li key={s.id} className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <a href={reportPath(s.id)} className="inline-flex min-h-11 items-center break-words text-lg font-medium underline underline-offset-2">{s.name}</a>
            <div className="flex flex-wrap items-center gap-2"><SendStatusBadge s={s.status} /><Badge tone="plain">{KIND_LABEL[s.type]}</Badge></div>
          </div>
          <p className="text-sm"><span className="font-medium">{s.delivered} delivered</span> ({pct(s.delivered_rate)}), <span className="font-medium">{s.bounced} bounced</span> ({pct(s.bounce_rate)}), <span className="font-medium">{s.complained} spam</span> ({pct(s.complaint_rate)}), of {s.mailed} accepted</p>
        </li>
      ))}
    </ul>
  );
}

export function ReportsPage() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const load = useLoad(() => api.reportSends(), [api]);
  return (
    <PeoplePage title="Reports" linkParams={{}} actions={<a href="/mail/sends/" className={`${secondary} inline-flex items-center`}>All sends</a>}>
      <p className={muted}>Newest first. Delivered, bounced and spam reports come first. Open a report to see clicks and opens.</p>
      <LoadState busy={load.busy} error={load.error} onRetry={load.reload} message="Loading reports" />
      {!load.busy && !load.error && <ReportRows rows={load.data?.data ?? []} />}
    </PeoplePage>
  );
}

export default function ReportView() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [id, , ready] = useQueryParam('id');
  const load = useLoad(() => (id ? api.report(id) : Promise.resolve(null)), [api, id]);
  const r = load.data?.data ?? null;
  useEffect(() => {
    if (!r || !isLive(r.send.status)) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') load.reload(); }, 15000);
    return () => clearInterval(t);
  }, [r?.send.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const missing = ready && !id;
  const notFound = load.error instanceof ApiError && (load.error.status === 404 || load.error.status === 400) && !!load.error.code;
  const body = () => {
    if (missing) return <NotFoundPanel what="report" id="(none in the address)" backHref="/mail/reports/" backLabel="Back to reports" />;
    if (notFound && id) return <NotFoundPanel what="report" id={id} backHref="/mail/reports/" backLabel="Back to reports" />;
    if (!r) return <LoadState busy={load.busy || !ready} error={load.error} onRetry={load.reload} message="Loading this report" />;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2"><SendStatusBadge s={r.send.status} /><Badge tone="plain">{KIND_LABEL[r.send.type]}</Badge><span className={`text-sm ${muted}`}>{r.send.subject}</span></div>
        {r.send.pause_reason && <p role="alert" className="rounded-md bg-amber-100 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">Paused: {r.send.pause_reason.replace(/_/g, ' ')}. A person decides: resume or cancel.</p>}
        <ReportBody r={r} />
        <a href={sendHref(r.send.id)} className={`${secondary} inline-flex items-center justify-self-start`}>Open the send</a>
      </>
    );
  };
  return (
    <PeoplePage title={r ? r.send.name : 'Report'} id={id ?? undefined} idLabel="Send ID" linkParams={{ id }} actions={<a href="/mail/reports/" className={`${secondary} inline-flex items-center`}>All reports</a>}>
      {body()}
    </PeoplePage>
  );
}
