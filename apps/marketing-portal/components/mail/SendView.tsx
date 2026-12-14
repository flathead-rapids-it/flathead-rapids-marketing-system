'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { ApiError } from '../../lib/api';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, when } from '../people/parts';
import { useLoad } from '../people/parts';
import { Confirm, PreviewFrame, SizeToggle } from './parts';
import { SendStatusBadge } from './SendsPage';
import {
  CANCEL_TEXT, KIND_LABEL, RECIPIENT_STATUS_LABEL, blockerText, canCancel, canPause, canScheduleNow, canStartNow, isLive, looksLikeClubTime, mailApi, parseSize, reportHref, sendButtonText,
  skipReasonText, startConfirmText, type Blocker, type MailApi, type Review, type Send,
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

function Actions({ send, review, api, onChanged }: { send: Send; review: Review | null; api: MailApi; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [when_, setWhen] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, note ?? err);
  const n = review?.counts.addresses_to_mail ?? 0;
  const bl = review?.blockers ?? [];
  async function run(key: string, fn: () => Promise<string | void>) {
    setBusy(key); setErr(null); setNote(null);
    try { const t = await fn(); if (t) { setNote(t); pushToast({ text: t }); } onChanged(); } catch (e) { setErr(msg(e, 'That did not work.')); } finally { setBusy(null); }
  }
  const test = () => run('test', async () => {
    const r = await api.testSend(send.id);
    const sent = r.data.results.filter((x) => x.outcome === 'sent').length;
    if (!r.data.test_recorded) throw new Error(r.data.results.map((x) => x.reason ?? x.error ?? x.outcome).join(', ') || 'The test was not sent.');
    return sent ? 'Test sent to you. Check your inbox.' : 'Test checked. Sending is in practice mode, so nothing was mailed.';
  });
  const status = send.status;
  return (
    <section className={card} aria-label="Actions">
      <h2 className="text-lg font-semibold">What to do</h2>
      {status === 'draft' && (
        <>
          <div className="grid gap-1">
            <p>1. Send a test to yourself. {send.test_sent_at ? <Badge tone="ok">Test sent {when(send.test_sent_at)}</Badge> : <Badge tone="warn">Not tested yet</Badge>}</p>
            <BusyButton variant="secondary" busy={busy === 'test'} busyLabel="Sending the test…" onClick={test} className="justify-self-start">Send a test to me</BusyButton>
          </div>
          <div className="grid gap-2">
            <p>2. Send now, or pick a time.</p>
            <Confirm text={startConfirmText(n, send.type, send.name)} yes={sendButtonText(n, send.type)} busy={busy === 'start'} onYes={() => run('start', async () => { await api.startSend(send.id, n); return 'Started. The page updates while it goes out.'; })}>
              {(open) => <BusyButton disabled={!canStartNow(bl) || !review} onClick={open} className="justify-self-start">{sendButtonText(n, send.type)}</BusyButton>}
            </Confirm>
            <form className="grid gap-2 sm:w-96" onSubmit={(e) => { e.preventDefault(); }}>
              <Labeled label="Or schedule it (club time)"><input type="datetime-local" className={field} value={when_} onChange={(e) => setWhen(e.target.value)} /></Labeled>
              <p className={`text-sm ${muted}`}>The list is read again when it starts. It starts within 5 minutes of the time you pick.</p>
              <BusyButton variant="secondary" busy={busy === 'schedule'} busyLabel="Scheduling…" disabled={!canScheduleNow(bl) || !looksLikeClubTime(when_) || !review}
                onClick={() => run('schedule', async () => { const r = await api.scheduleSend(send.id, { scheduled_at: when_, expected_count: n }); return `Scheduled for ${r.data.club_time} (${r.data.zone}).${r.warnings.length ? ` ${r.warnings.map((w) => w.message).join(' ')}` : ''}`; })} className="justify-self-start">Schedule it</BusyButton>
            </form>
          </div>
        </>
      )}
      {status === 'scheduled' && (
        <div className="grid gap-2">
          <p className="font-medium">Starts {send.scheduled_at ? when(send.scheduled_at) : 'soon'}, within 5 minutes of that time.</p>
          <div className="flex flex-wrap gap-2">
            <BusyButton variant="secondary" busy={busy === 'unschedule'} busyLabel="Working…" onClick={() => run('unschedule', async () => { await api.unscheduleSend(send.id); return 'Taken off the calendar. It is a draft again.'; })}>Take it off the calendar</BusyButton>
            <Confirm text={startConfirmText(n, send.type, send.name)} yes={sendButtonText(n, send.type)} busy={busy === 'start'} onYes={() => run('start', async () => { await api.startSend(send.id, n); return 'Started.'; })}>
              {(open) => <BusyButton variant="secondary" disabled={!canStartNow(bl) || !review} onClick={open}>Send it now instead</BusyButton>}
            </Confirm>
          </div>
        </div>
      )}
      {canPause(status) && <BusyButton variant="secondary" busy={busy === 'pause'} busyLabel="Pausing…" onClick={() => run('pause', async () => { await api.pauseSend(send.id); return 'Paused. No more mail goes out until you resume.'; })} className="justify-self-start">Pause</BusyButton>}
      {status === 'paused' && <BusyButton busy={busy === 'resume'} busyLabel="Resuming…" onClick={() => run('resume', async () => { await api.resumeSend(send.id); return 'Resumed.'; })} className="justify-self-start">Resume</BusyButton>}
      {canCancel(status) && (
        <Confirm text={CANCEL_TEXT} yes="Yes, cancel it" busy={busy === 'cancel'} onYes={() => run('cancel', async () => { await api.cancelSend(send.id); return 'Canceled.'; })}>
          {(open) => <button type="button" className={`${secondary} justify-self-start`} onClick={open}>Cancel this send</button>}
        </Confirm>
      )}
      {(status === 'sent' || status === 'canceled' || status === 'failed' || isLive(status) || status === 'paused') && (
        <a href={reportHref(send.id)} className="inline-flex min-h-11 items-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">See the report</a>
      )}
      <div ref={ref} role="status" aria-live="polite">{note && <p className="font-medium">{note}</p>}{err && <Alert>{err}</Alert>}</div>
    </section>
  );
}

/** One send: status, the review of who gets it, a test, schedule or start, pause, cancel. Loads again while it is going out. */
export default function SendView() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [id, , ready] = useQueryParam('id');
  const load = useLoad(() => (id ? api.send(id) : Promise.resolve(null)), [api, id]);
  const review = useLoad(() => (id ? api.review(id) : Promise.resolve(null)), [api, id]);
  const s = load.data?.data ?? null;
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
    if (missing) return <NotFoundPanel what="send" id="(none in the address)" backHref="/mail/sends/" backLabel="Back to sends" />;
    if (notFound && id) return <NotFoundPanel what="send" id={id} backHref="/mail/sends/" backLabel="Back to sends" />;
    if (!s) return <LoadState busy={load.busy || !ready} error={load.error} onRetry={load.reload} message="Loading this send" />;
    const open = s.status === 'draft' || s.status === 'scheduled';
    return (
      <>
        <div className="flex flex-wrap items-center gap-2"><SendStatusBadge s={s.status} /><Badge tone="plain">{KIND_LABEL[s.type]}</Badge></div>
        {s.error && <p role="alert" className="rounded-md bg-red-100 p-3 text-sm font-medium text-red-900 dark:bg-red-900 dark:text-red-100">It went back to draft: {s.error}</p>}
        {s.status === 'paused' && <p role="alert" className="rounded-md bg-amber-100 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">Paused{s.pause_reason ? `: ${s.pause_reason.replace(/_/g, ' ')}` : ''}. Look at the report, then resume or cancel.</p>}
        <dl className={card}>
          <div><dt className={`text-sm ${muted}`}>Subject</dt><dd className="font-medium">{s.subject}</dd></div>
          <div><dt className={`text-sm ${muted}`}>Preview line</dt><dd>{s.preheader}</dd></div>
          {s.purpose && <div><dt className={`text-sm ${muted}`}>Why everyone gets it</dt><dd>{s.purpose}</dd></div>}
          {r?.sender && <div><dt className={`text-sm ${muted}`}>From</dt><dd className="break-words">{r.sender.display_name} &lt;{r.sender.from_address}&gt;{r.sender.reply_to ? `, replies to ${r.sender.reply_to}` : ''}</dd></div>}
          <div><dt className={`text-sm ${muted}`}>Audience</dt><dd className="flex flex-wrap items-center gap-2">{s.audience.source?.group_id ? 'A group' : s.audience.source?.segment_id ? 'A segment' : 'A rule'}<IdChip id={s.audience.source?.group_id ?? s.audience.source?.segment_id ?? s.id} label="Audience ID" /></dd></div>
        </dl>
        <LoadState busy={review.busy && !r} error={review.error} onRetry={review.reload} message="Counting who gets it" />
        {r && open && <Blockers list={r.blockers} waits={s.status === 'scheduled'} />}
        {r && <CountsCard r={r} />}
        <Actions send={s} review={r} api={api} onChanged={changed} />
        {r && open && <Samples r={r} />}
      </>
    );
  };
  return (
    <PeoplePage title={s ? s.name : 'Send'} id={id ?? undefined} idLabel="Send ID" linkParams={{ id }} actions={<a href="/mail/sends/" className={`${secondary} inline-flex items-center`}>All sends</a>}>
      {body()}
    </PeoplePage>
  );
}
