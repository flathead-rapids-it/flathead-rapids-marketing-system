'use client';

// One email's report (design 7.4): ?id=&tab=summary|people|links&status=
// Numbers first, then the tab. Words follow the wave 1 review: results of mail "accepted for delivery", opens are an estimate,
// nothing red while a send is under an hour old.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { ApiError } from '../../lib/api';
import { secondary } from '../ui';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad } from '../people/parts';
import { BusyButton } from './parts';
import { copyHref } from './EmailsList';
import {
  KIND_LABEL, RECIPIENT_STATUS_LABEL, SEND_STATUS_LABEL, SEND_STATUS_TONE, isLive, mailApi, pct, sendHref, skipReasonText,
  type Report, type RecipientRow, type Send, type SendStatus,
} from '../../lib/mail-api';
import { DEFAULT_ZONE, duplicateBody, validZone, whenIn } from '../../lib/mail-calendar';
import { PEOPLE_STATUSES, bounceSplit, isYoung, parsePeopleStatus, parseViewTab, reportsApi, RECIPIENTS_MAX } from '../../lib/mail-api-reports';
import { REPORTS, REPORT_VIEW_TABS, type ReportViewTab } from '../../lib/mail-routes';
import { errorText } from '../../lib/pageError';

export const VIEW_TAB_LABEL: Record<ReportViewTab, string> = { summary: 'Summary', people: 'People', links: 'Links' };

export function StatusChip({ s }: { s: SendStatus }) {
  return <Badge tone={SEND_STATUS_TONE[s]}>{SEND_STATUS_LABEL[s]}</Badge>;
}

/** The club time zone from the Email settings (one call), else the default. Times on these pages are shown in it. */
export function useZone(): string {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const load = useLoad(() => api.settings(), [api]);
  return validZone(load.data?.data.find((r) => r.key === 'timezone')?.value ?? DEFAULT_ZONE);
}

function Tile({ label, n, note, bad }: { label: string; n: number; note?: string; bad?: boolean }) {
  return (
    <div className={`rounded-lg border p-3 ${bad ? 'border-2 border-red-700' : 'border-neutral-300 dark:border-neutral-700'}`}>
      <dt className="text-sm font-medium">{label}</dt>
      <dd className="text-3xl font-semibold">{n}</dd>
      {note && <dd className={`text-sm ${muted}`}>{note}</dd>}
    </div>
  );
}

const trackingSeen = (r: Report) => r.engagement.tracking_on || r.engagement.opens_estimated.events + r.engagement.clicks_estimated.events > 0;

/** Delivered, bounced and complaints first, then clicks and opens when tracked. Two columns on a phone. `young`: no red yet. */
export function Numbers({ r, young }: { r: Report; young: boolean }) {
  const h = r.headline;
  const e = r.engagement;
  return (
    <section className="grid gap-2" aria-label="Numbers">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Tile label="Delivered" n={h.delivered} note={`${pct(h.delivered_rate)} of ${h.mailed} addresses mailed`} />
        <Tile label="Bounced" n={h.bounced} note={`${pct(h.bounce_rate)} (${bounceSplit(r.bounces)})`} bad={!young && h.bounced > 0} />
        <Tile label="Complaints" n={h.complained} note={`${pct(h.complaint_rate)}. A complaint blocks the address.`} bad={!young && h.complained > 0} />
        {trackingSeen(r) && <Tile label="Clicked" n={e.clicks_estimated.recipients} note={`${pct(e.clicked_rate)} of delivered. Counts addresses.`} />}
        {trackingSeen(r) && <Tile label="Opened (estimate)" n={e.opens_estimated.recipients} note={`${pct(e.opened_rate)} of delivered. Not reliable.`} />}
      </dl>
      {young && <p className={`text-sm ${muted}`}>Started less than an hour ago. Results are still arriving, so these numbers will change.</p>}
    </section>
  );
}

/** Skipped addresses, then everything else that did not end as delivered, bounced or spam. */
export function SummaryTab({ r }: { r: Report }) {
  const o = r.other;
  const rest: [string, number][] = [
    ['Waiting for a result', o.accepted_no_result_yet], ['Not sent yet', o.pending + o.sending], ['Failed', o.failed], ['Unknown (never sent again by itself)', o.unknown], ['Practice only', o.dry],
  ];
  const reasons = Object.entries(o.skipped_by_reason);
  return (
    <>
      <section className={card} aria-label="Skipped">
        <h2 className="text-lg font-semibold">Skipped {o.skipped}</h2>
        {o.skipped === 0 ? <p className={muted}>Nobody was skipped.</p> : <p>{reasons.map(([k, n]) => `${n} ${skipReasonText(k).toLowerCase()}`).join(', ')}</p>}
      </section>
      <section className={card} aria-label="Everything else">
        <h2 className="text-lg font-semibold">Everything else</h2>
        <ul className="grid gap-1">
          {rest.filter(([, n]) => n > 0).map(([k, n]) => <li key={k}>{n} × {k}</li>)}
          {r.delays > 0 && <li>{r.delays} delayed at first</li>}
          {rest.every(([, n]) => n === 0) && r.delays === 0 && <li className={muted}>Nothing else to report.</li>}
        </ul>
        {r.bounces.kinds.length > 0 && <p className="text-sm">Bounce kinds: {r.bounces.kinds.map((k) => `${k.n} × ${k.bounce_type ?? 'unknown'}${k.sub_type ? ` (${k.sub_type})` : ''}`).join(', ')}</p>}
        {r.complaints.kinds.length > 0 && <p className="text-sm">Spam report kinds: {r.complaints.kinds.map((k) => `${k.n} × ${k.feedback_type ?? 'unknown'}`).join(', ')}</p>}
        <p className={`text-sm ${muted}`}>{r.headline.mailed} mails were accepted for delivery out of {r.headline.to_mail} addresses. A bounced or spam-reported address is blocked from now on.</p>
      </section>
    </>
  );
}

/** Top links. The service gives the top links only: no click map and no list of who clicked. */
export function LinksTab({ r }: { r: Report }) {
  const e = r.engagement;
  const links = e.clicks_estimated.top_links;
  return (
    <section className={card} aria-label="Links">
      <h2 className="text-lg font-semibold">Top links <Badge tone="plain">{trackingSeen(r) ? 'Tracked' : 'Not tracked'}</Badge></h2>
      {!trackingSeen(r) && <p className="text-sm">Opens and clicks are not tracked for this email. Nothing is counted, so a zero here means nothing.</p>}
      {trackingSeen(r) && (
        <>
          <p className="text-sm">{e.clicks_estimated.events} clicks in all, from {e.clicks_estimated.recipients} {e.clicks_estimated.recipients === 1 ? 'address' : 'addresses'}. {e.opens_estimated.events} opens in all.</p>
          {links.length === 0 && <p className={muted}>No link was clicked yet.</p>}
          {links.length > 0 && (
            <ol className="grid gap-1 text-sm">
              {links.map((l) => (
                <li key={l.link} className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="min-w-0 break-all">{l.link}</span>
                  <span className="font-medium">{l.clicks} {l.clicks === 1 ? 'click' : 'clicks'}{l.recipients !== undefined ? `, ${l.recipients} ${l.recipients === 1 ? 'address' : 'addresses'}` : ''}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="text-sm">Opens are not reliable: some mail apps load the pictures on their own, so they count as opens, and others block pictures. Clicks are more reliable than opens, but a mail security scanner can click a link before the person does.</p>
        </>
      )}
    </section>
  );
}

export function RecipientCards({ rows, zone }: { rows: RecipientRow[]; zone: string }) {
  if (!rows.length) return <p className={`${card} ${muted}`}>Nobody matches this filter.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((p) => (
        <li key={p.id} className="grid gap-1 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-all font-medium">{p.address}</span>
            <IdChip id={p.id} label="Recipient ID" />
          </div>
          <p className="text-sm">{RECIPIENT_STATUS_LABEL[p.status] ?? p.status}{p.skip_reason ? `: ${skipReasonText(p.skip_reason)}` : ''}{p.sent_at ? `. ${whenIn(p.sent_at, zone)}` : ''}</p>
          {p.error && <p className="text-sm text-red-800 dark:text-red-200">{p.error}</p>}
        </li>
      ))}
    </ul>
  );
}

export default function ReportView() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const more = useMemo(() => reportsApi(shared), [shared]);
  const zone = useZone();
  const [id, , ready] = useQueryParam('id');
  const [tabParam, setTab] = useQueryParam('tab');
  const [statusParam, setStatus] = useQueryParam('status');
  const [bump, setBump] = useState(0);
  const [busyDup, setBusyDup] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useReveal(panel, bump);
  const tab = parseViewTab(tabParam);
  const status = parsePeopleStatus(statusParam);

  const load = useLoad(async () => {
    if (!id) return null;
    const [report, send] = await Promise.all([api.report(id), api.send(id).then((x) => x.data as Send, () => null)]);
    return { r: report.data, send };
  }, [api, id]);
  const people = useLoad(async () => (id && tab === 'people' ? (await more.recipients(id, status)).data : null), [more, id, tab, status]);
  const r = load.data?.r ?? null;
  const send = load.data?.send ?? null;

  useEffect(() => {
    if (!r || !isLive(r.send.status)) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') load.reload(); }, 15000);
    return () => clearInterval(t);
  }, [r?.send.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function duplicate() {
    if (!send) return;
    setBusyDup(true); setProblem(null);
    try {
      const made = await api.createSend(duplicateBody(send));
      window.location.assign(copyHref(made.data.id)); // stays busy until the page changes, so a second tap cannot make a second copy
    } catch (e) {
      setProblem(`The copy was not made. ${errorText(e)}`); setBusyDup(false);
    }
  }

  const missing = ready && !id;
  const notFound = load.error instanceof ApiError && (load.error.status === 404 || load.error.status === 400) && !!load.error.code;
  const young = !!r && !!send && isYoung(send.started_at);
  const body = () => {
    if (missing) return <NotFoundPanel what="report" id="(none in the address)" backHref={REPORTS} backLabel="Back to reports" />;
    if (notFound && id) return <NotFoundPanel what="report" id={id} backHref={REPORTS} backLabel="Back to reports" />;
    if (!r) return <LoadState busy={load.busy || !ready} error={load.error} onRetry={load.reload} message="Loading this report" />;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip s={r.send.status} /><Badge tone="plain">{KIND_LABEL[r.send.type]}</Badge>
          {send?.started_at && <span className="text-sm">Started {whenIn(send.started_at, zone)}</span>}
          <span className={`text-sm ${muted}`}>{r.send.subject}</span>
        </div>
        {r.send.pause_reason && <p role="alert" className="rounded-md bg-amber-100 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">Paused: {r.send.pause_reason.replace(/_/g, ' ')}. A person decides: resume or cancel.</p>}
        {problem && <p role="alert" className="rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">{problem}</p>}
        <Numbers r={r} young={young} />
        <div role="tablist" aria-label="Report" className="flex gap-1 overflow-x-auto border-b border-neutral-300 dark:border-neutral-700">
          {REPORT_VIEW_TABS.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => { setTab(t === 'summary' ? null : t); setBump((n) => n + 1); }}
              className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand ${tab === t ? 'border-b-2 border-brand text-brand dark:text-sky-400' : muted}`}>{VIEW_TAB_LABEL[t]}</button>
          ))}
        </div>
        <div ref={panel} className={`grid gap-3 ${REVEAL_MARGIN}`}>
          {tab === 'summary' && <SummaryTab r={r} />}
          {tab === 'links' && <LinksTab r={r} />}
          {tab === 'people' && (
            <>
              <Labeled label="Show" className="sm:w-64">
                <select className={field} value={status ?? ''} onChange={(e) => { setStatus(e.target.value || null); setBump((n) => n + 1); }}>
                  <option value="">Everyone</option>
                  {PEOPLE_STATUSES.map((s) => <option key={s} value={s}>{RECIPIENT_STATUS_LABEL[s] ?? s}</option>)}
                </select>
              </Labeled>
              <LoadState busy={people.busy} error={people.error} onRetry={people.reload} message="Loading the people" />
              {!people.busy && !people.error && <RecipientCards rows={people.data ?? []} zone={zone} />}
              {(people.data?.length ?? 0) >= RECIPIENTS_MAX && <p className={`text-sm ${muted}`}>Showing the first {RECIPIENTS_MAX}. Pick a status to narrow the list. There is no search or export yet.</p>}
            </>
          )}
        </div>
        <a href={REPORTS} className={`${secondary} inline-flex items-center justify-self-start`}>All reports</a>
      </>
    );
  };
  return (
    <PeoplePage title={r ? r.send.name : 'Report'} id={id ?? undefined} idLabel="Email ID" linkParams={{ id, tab: tab === 'summary' ? null : tab, status }}
      actions={r ? (
        <>
          {send && <BusyButton variant="secondary" busy={busyDup} busyLabel="Copying…" onClick={duplicate}>Duplicate</BusyButton>}
          <a href={sendHref(r.send.id)} className={`${secondary} inline-flex items-center`}>Open the email</a>
        </>
      ) : undefined}>
      {body()}
    </PeoplePage>
  );
}
