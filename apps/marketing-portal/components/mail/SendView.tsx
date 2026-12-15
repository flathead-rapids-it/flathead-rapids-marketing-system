'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { ApiError } from '../../lib/api';
import { secondary } from '../ui';
import { Badge, LoadState, NotFoundPanel, PeoplePage, card, muted, useLoad } from '../people/parts';
import { PreviewFrame, SizeToggle, useIsAdmin } from './parts';
import SendActions from './SendActions';
import { EMAILS_LIST, EMAIL_EDIT, GROUPS } from '../../lib/mail-routes';
import {
  KIND_LABEL, RECIPIENT_STATUS_LABEL, SEND_STATUS_LABEL, SEND_STATUS_TONE, isLive, mailApi, parseSize, skipReasonText, blockerText,
  type Blocker, type Review, type Send, type SendCounts,
} from '../../lib/mail-api';

const POLL_MS = 10000;

export function Blockers({ list, waits }: { list: Blocker[]; waits: boolean }) {
  if (!list.length) return <p role="status" className="rounded-md bg-green-100 p-3 font-medium text-green-900 dark:bg-green-900 dark:text-green-100">Nothing stops this send.</p>;
  return (
    <div role="alert" className="grid gap-2 rounded-md bg-amber-100 p-3 text-amber-900 dark:bg-amber-900 dark:text-amber-100">
      <p className="font-semibold">{waits ? 'Before this can start:' : 'This cannot start yet:'}</p>
      <ul className="grid gap-1 text-sm">{list.map((b) => <li key={b.code}>{blockerText(b)}</li>)}</ul>
    </div>
  );
}

export function CountsCard({ r }: { r: Review }) {
  const c = r.counts;
  const rows: [string, number | undefined][] = r.frozen
    ? [['Addresses mailed', c.addresses_to_mail]]
    : [['Addresses to mail', c.addresses_to_mail], ['Addresses skipped', c.addresses_skipped], ['People in the audience', c.subjects], ['Players reached', c.players_reached], ['People with no address', c.no_reachable_address], ['People with only blocked addresses', c.only_suppressed]];
  const skipped = Object.entries(c.skipped_by_reason ?? {});
  return (
    <section className={card} aria-label="Counts">
      <h2 className="text-lg font-semibold">{r.frozen ? 'Who was mailed' : `Who would get it (read now${r.as_of ? `, ${r.as_of}` : ''})`}</h2>
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {rows.filter(([, v]) => typeof v === 'number').map(([k, v]) => <div key={k} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700"><dt className={`text-sm ${muted}`}>{k}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}
      </dl>
      {skipped.length > 0 && (<div><h3 className="font-medium">Skipped, and why</h3><ul className="text-sm">{skipped.map(([k, n]) => <li key={k}>{n} × {skipReasonText(k)}</li>)}</ul></div>)}
      {r.frozen && c.by_status && <ul className="text-sm">{Object.entries(c.by_status).map(([k, n]) => <li key={k}>{n} × {RECIPIENT_STATUS_LABEL[k] ?? k}</li>)}</ul>}
      <p className={`text-sm ${muted}`}>Each email address gets one mail, even when people share it. Anyone who unsubscribes before the send starts is skipped.</p>
      {r.daily_cap && <p className={`text-sm ${muted}`}>Daily limit: {r.daily_cap.used} of {r.daily_cap.cap} used today.</p>}
      {r.allowlist?.enabled && <p className="text-sm font-medium">Test mode: only {r.allowlist.would_send} of {r.allowlist.of} addresses are test addresses and would get mail.</p>}
      {r.warnings?.map((w) => <p key={w.code} className="text-sm">{w.message}</p>)}
    </section>
  );
}

function Samples({ r }: { r: Review }) {
  const [size, setSize] = useQueryParam('size');
  const [n, setN] = useState(0);
  const s = r.samples?.[n];
  if (!s) return null;
  return (
    <section className={card} aria-label="Sample mails">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Sample mail</h2><SizeToggle size={parseSize(size)} onSize={(v) => setSize(v === 'phone' ? null : v)} /></div>
      {r.samples!.length > 1 && (
        <div role="group" aria-label="Which sample" className="flex flex-wrap gap-2">{r.samples!.map((x, i) => <button key={x.to} type="button" aria-pressed={i === n} onClick={() => setN(i)} className={`min-h-11 rounded-lg border px-3 text-sm ${i === n ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>Sample {i + 1}</button>)}</div>
      )}
      <p className="break-words text-sm"><span className="font-medium">From:</span> {s.from}{s.reply_to ? `, replies to ${s.reply_to}` : ''}<br /><span className="font-medium">To:</span> {s.to}<br /><span className="font-medium">Subject:</span> {s.subject}</p>
      <PreviewFrame html={s.html} size={parseSize(size)} title="Sample mail" />
    </section>
  );
}

export function SendStatusBadge({ s }: { s: Send['status'] }) {
  return <Badge tone={SEND_STATUS_TONE[s]}>{SEND_STATUS_LABEL[s]}</Badge>;
}

/** "Sending: 120 of 412". Skipped addresses are not part of the total; waiting and sending ones are not done yet. */
export function progressLine(by: SendCounts['by_status'] | undefined): string | null {
  if (!by) return null;
  const total = Object.entries(by).filter(([k]) => k !== 'skipped').reduce((a, [, n]) => a + n, 0);
  if (!total) return null;
  const done = total - (by.pending ?? 0) - (by.sending ?? 0);
  return `${done} of ${total}`;
}

/** A time in the club zone, with the zone named. Falls back to the browser clock when the zone is unknown. */
export function clubTime(iso: string | null | undefined, zone: string): string {
  if (!iso) return '';
  try { return `${new Date(iso).toLocaleString(undefined, { timeZone: zone })} (${zone})`; } catch { return new Date(iso).toLocaleString(); }
}

/** One email: status and progress, summary, who gets it, the sample, and the one send gate (SendActions). Loads again while it goes out. */
export default function SendView() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const [id, , ready] = useQueryParam('id');
  const [reviewParam] = useQueryParam('review');
  const [sizeParam] = useQueryParam('size');
  const load = useLoad(() => (id ? api.send(id) : Promise.resolve(null)), [api, id]);
  const review = useLoad(() => (id ? api.review(id) : Promise.resolve(null)), [api, id]);
  const [zone, setZone] = useState('America/Denver');
  const [audName, setAudName] = useState<string | null>(null);
  const s = load.data?.data ?? null;
  const gid = s?.audience.source?.group_id ?? null;
  const sid = s?.audience.source?.segment_id ?? null;
  useEffect(() => { api.settings().then((x) => { const z = x.data.find((r) => r.key === 'timezone')?.value; if (z) setZone(z); }).catch(() => undefined); }, [api]);
  useEffect(() => {
    if (!gid && !sid) { setAudName(null); return; }
    (gid ? api.groups() : api.segments()).then((x) => setAudName(x.data.find((g) => g.id === (gid ?? sid))?.name ?? null)).catch(() => setAudName(null));
  }, [api, gid, sid]);
  useEffect(() => {
    if (!s || !isLive(s.status)) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') { load.reload(); review.reload(); } }, POLL_MS);
    return () => clearInterval(t);
  }, [s?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const missing = ready && !id;
  const notFound = load.error instanceof ApiError && (load.error.status === 404 || load.error.status === 400) && !!load.error.code;
  const changed = () => { load.reload(); review.reload(); };
  const r = review.data?.data ?? null;
  const body = () => {
    if (missing) return <NotFoundPanel what="email" id="(none in the address)" backHref={EMAILS_LIST} backLabel="Back to emails" />;
    if (notFound && id) return <NotFoundPanel what="email" id={id} backHref={EMAILS_LIST} backLabel="Back to emails" />;
    if (!s) return <LoadState busy={load.busy || !ready} error={load.error} onRetry={load.reload} message="Loading this email" />;
    const open = s.status === 'draft' || s.status === 'scheduled';
    const progress = isLive(s.status) || s.status === 'paused' ? progressLine((load.data?.data as SendCounts | undefined)?.by_status) : null;
    const time = s.status === 'scheduled' ? `Starts ${clubTime(s.scheduled_at, zone)}, within 5 minutes of that time` : s.finished_at ? `Finished ${clubTime(s.finished_at, zone)}` : s.started_at ? `Started ${clubTime(s.started_at, zone)}` : `Made ${clubTime(s.created_at, zone)}`;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2"><SendStatusBadge s={s.status} /><Badge tone="plain">{KIND_LABEL[s.type]}</Badge>{progress && <span className="font-medium">Sending: {progress}</span>}</div>
        {s.error && <p role="alert" className="rounded-md bg-red-100 p-3 text-sm font-medium text-red-900 dark:bg-red-900 dark:text-red-100">It went back to draft: {s.error}</p>}
        {s.status === 'paused' && <p role="alert" className="rounded-md bg-amber-100 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">Paused{s.pause_reason ? `: ${s.pause_reason.replace(/_/g, ' ')}` : ''}. Look at the report, then resume or cancel.</p>}
        <SendActions send={s} api={api} admin={admin} review={reviewParam === '1'} onChanged={changed} layout="detail" />
        <dl className={card}>
          <div><dt className={`text-sm ${muted}`}>Subject</dt><dd className="font-medium">{s.subject}</dd></div>
          <div><dt className={`text-sm ${muted}`}>Preview line</dt><dd>{s.preheader}</dd></div>
          {s.purpose && <div><dt className={`text-sm ${muted}`}>Why everyone gets it</dt><dd>{s.purpose}</dd></div>}
          {r?.sender && <div><dt className={`text-sm ${muted}`}>From</dt><dd className="break-words">{r.sender.display_name} &lt;{r.sender.from_address}&gt;{r.sender.reply_to ? `, replies to ${r.sender.reply_to}` : ''}</dd></div>}
          <div><dt className={`text-sm ${muted}`}>Audience</dt><dd className="flex flex-wrap items-center gap-2">
            {gid ? <a href={`${GROUPS}?open=${encodeURIComponent(gid)}`} className="inline-flex min-h-11 items-center underline underline-offset-2">{audName ?? 'A group'}</a> : sid ? <span>{audName ?? 'A segment'}</span> : 'A rule'}
            {(gid ?? sid) && <IdChip id={(gid ?? sid)!} label="Audience ID" />}</dd></div>
          <div><dt className={`text-sm ${muted}`}>When</dt><dd>{time}</dd></div>
          {s.status === 'scheduled' && <div><dt className={`text-sm ${muted}`}>If the audience grows</dt><dd className="text-sm">The audience is read again when sending starts. If it has grown by more than 10% (and at least 5 addresses) since you confirmed, the email goes back to draft.</dd></div>}
        </dl>
        <LoadState busy={review.busy && !r} error={review.error} onRetry={review.reload} message="Counting who gets it" />
        {r && open && <Blockers list={r.blockers} waits={s.status === 'scheduled'} />}
        {r && <CountsCard r={r} />}
        {r && open && <Samples r={r} />}
      </>
    );
  };
  return (
    <PeoplePage title={s ? s.name : 'Email'} id={id ?? undefined} idLabel="Email ID" linkParams={{ id, size: sizeParam, review: reviewParam }}
      actions={<>{s?.status === 'draft' && EMAIL_EDIT && <a href={`${EMAIL_EDIT}?id=${encodeURIComponent(s.id)}`} className={`${secondary} inline-flex items-center`}>Edit</a>}<a href={EMAILS_LIST} className={`${secondary} inline-flex items-center`}>All emails</a></>}>
      {body()}
    </PeoplePage>
  );
}
