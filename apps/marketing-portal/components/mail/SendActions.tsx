'use client';

// The ONE send gate. This is the only module that calls startSend or scheduleSend (test/mail-send-gate.test.ts checks
// every file). One admin-only exception: the live check (lib/mail-live-check.ts) posts /start, /test and /cancel for
// SES simulator addresses only. The gate test allows that file and checks its recipients. It owns the Review modal, the test mail, schedule, reschedule, start, pause, resume (one email) and cancel.
// Callers: the detail page (PR 5) and the checklist (PR 6). The props below are the contract in design section 6.1.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError } from '../../lib/api';
import { setParams } from '../../lib/deeplink';
import { pushToast } from '../../lib/toast';
import { Alert, msg, secondary } from '../ui';
import { testFailureText } from '../../lib/mail-test-reason';
import { useReveal } from '../useReveal';
import { Badge, Labeled, card, field, muted, when } from '../people/parts';
import { BusyButton, ButtonRow, Confirm } from './parts';
import { duplicateBody } from '../../lib/mail-calendar';
import { EMAIL_EDIT, reportHref } from '../../lib/mail-routes';
import {
  blockerText, cancelText, canCancel, canPause, canScheduleNow, canStartNow, looksLikeClubTime, type Blocker, type MailApi, type Review, type Send,
} from '../../lib/mail-api';

export interface SendActionsProps {
  send: Send;
  api: MailApi;
  admin: boolean;
  /** ?review=1: open the modal on mount. */
  review?: boolean;
  /** Reload the send. */
  onChanged: () => void;
  /** Only changes where the buttons sit. */
  layout: 'detail' | 'checklist';
}

/** The button words repeat the count the person sees. An address can be shared, so it counts addresses. */
export const sendNowText = (n: number, guaranteed: boolean) => `Send to ${n} ${n === 1 ? 'address' : 'addresses'}${guaranteed ? ', ignoring opt-outs' : ''}`;
export const scheduleText = (at: string) => `Schedule for ${at}`;
/** The service says "The audience now has 412 addresses, not 400." */
export const countFrom = (e: unknown): number | null => (e instanceof ApiError && e.code === 'COUNT_CHANGED' ? numOrNull(/now has (\d+)/.exec(e.message)?.[1]) : null);
const numOrNull = (s: string | undefined): number | null => (s !== undefined && Number.isFinite(Number(s)) ? Number(s) : null);

/**
 * The only two calls that can send mail. One request, with the count the person saw. A 409 COUNT_CHANGED is not retried:
 * it comes back as `changed`, and the person must read the new number and click again.
 */
export async function submitGate(api: MailApi, id: string, choice: 'now' | 'later', at: string, n: number): Promise<{ done: string } | { changed: string }> {
  try {
    if (choice === 'now') {
      await api.startSend(id, n);
      return { done: 'Started. The page updates while it goes out.' };
    }
    const x = await api.scheduleSend(id, { scheduled_at: at, expected_count: n });
    return { done: `Scheduled for ${x.data.club_time} (${x.data.zone}).${x.warnings.length ? ` ${x.warnings.map((w) => w.message).join(' ')}` : ''}` };
  } catch (e) {
    if (countFrom(e) !== null) return { changed: e instanceof Error ? e.message : 'The audience changed.' };
    throw e;
  }
}

const ZONE_NOTE = 'The audience is read again when sending starts, not when you schedule it. If it has grown by more than 10% (and at least 5 addresses) since you confirmed, the email goes back to draft.';

function useFocusTrap(ref: React.RefObject<HTMLElement | null>, onEsc: () => void) {
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onEsc(); return; }
      if (e.key !== 'Tab' || !ref.current) return;
      const list = [...ref.current.querySelectorAll<HTMLElement>('button, input, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !(x as HTMLButtonElement).disabled);
      if (!list.length) return;
      const first = list[0], last = list[list.length - 1], at = document.activeElement;
      if (e.shiftKey && (at === first || at === ref.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (before && document.contains(before)) before.focus(); };
    // The trap lives as long as the modal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function Tick({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <li className={ok ? '' : 'font-medium text-red-800 dark:text-red-200'}><span aria-hidden>{ok ? '✓' : '✗'} </span>{children}<span className="sr-only">{ok ? ' (done)' : ' (not done)'}</span></li>;
}

/** One screen: what will happen, the count read just now, and the one button that does it. */
function ReviewModal({ send, api, admin, onClose, onDone }: { send: Send; api: MailApi; admin: boolean; onClose: () => void; onDone: (text: string) => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useFocusTrap(panel, () => { if (!busyRef.current) onClose(); });
  const [r, setR] = useState<Review | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [zone, setZone] = useState('club time');
  const [choice, setChoice] = useState<'now' | 'later'>(send.status === 'scheduled' ? 'later' : 'now');
  const [at, setAt] = useState('');
  const [busy, setBusy] = useState<'go' | 'resume' | null>(null);
  const busyRef = useRef(false);
  busyRef.current = busy !== null;
  const [err, setErr] = useState<string | null>(null);
  const [changed, setChanged] = useState<string | null>(null);
  const note = useRef<HTMLDivElement>(null);
  useReveal(note, changed ?? err);

  async function read(): Promise<Review | null> {
    setLoadErr(null);
    try { const x = (await api.review(send.id)).data; setR(x); return x; } catch (e) { setLoadErr(msg(e, 'Could not count who gets this.')); return null; }
  }
  useEffect(() => {
    void read();
    api.settings().then((s) => { const z = s.data.find((x) => x.key === 'timezone')?.value; if (z) setZone(z); }).catch(() => undefined);
    // Read once when the modal opens. A later read happens only after a changed count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const n = r?.counts.addresses_to_mail ?? 0;
  const bl: Blocker[] = r?.blockers ?? [];
  const guaranteed = send.type === 'guaranteed';
  const stopped = !!r?.kill_switch.paused;
  const canNow = !!r && canStartNow(bl) && !stopped;
  const canLater = !!r && canScheduleNow(bl) && looksLikeClubTime(at);
  const missing = r ? bl.filter((b) => !(choice === 'later' && ['SEND_MODE_OFF', 'KILL_SWITCH_ON'].includes(b.code))) : [];

  async function go() {
    if (!r) return;
    setBusy('go'); setErr(null); setChanged(null);
    try {
      const x = await submitGate(api, send.id, choice, at, n);
      if ('done' in x) { onDone(x.done); return; }
      // The count moved. Show the new number and the time it was read. The person must click again.
      const again = await read();
      setChanged(`${x.changed} Read ${again?.as_of ? when(again.as_of) : 'just now'}. Check the number, then click again.`);
    } catch (e) { setErr(msg(e, 'That did not work.')); } finally { setBusy(null); }
  }
  async function resume() {
    setBusy('resume'); setErr(null);
    try { await api.resumeAll('resumed from the review'); await read(); } catch (e) { setErr(msg(e, 'Could not resume sending.')); } finally { setBusy(null); }
  }

  const mainText = choice === 'now' ? sendNowText(n, guaranteed) : at && looksLikeClubTime(at) ? scheduleText(at.replace('T', ' ')) : 'Schedule';
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 md:items-center">
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="review-title" tabIndex={-1} className="grid max-h-[92dvh] w-full content-start gap-3 overflow-y-auto rounded-t-xl bg-white p-4 text-neutral-900 md:w-[44rem] md:rounded-xl dark:bg-neutral-900 dark:text-neutral-100">
        <h2 id="review-title" className="text-xl font-semibold">Review</h2>
        {!r && !loadErr && <p role="status" className="flex items-center gap-2"><span aria-hidden className="size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />Counting who gets this…</p>}
        {loadErr && <Alert>{loadErr} <button type="button" className="min-h-11 underline" onClick={() => void read()}>Try again</button></Alert>}
        {r && (
          <>
            <ul className="grid gap-1 text-sm" aria-label="Checklist">
              <Tick ok={n > 0}>Audience: {n} {n === 1 ? 'address' : 'addresses'}</Tick>
              <Tick ok={!!r.sender && !bl.some((b) => ['SENDER_INACTIVE', 'FROM_NOT_ALLOWED', 'SENDER_TYPE_MISMATCH'].includes(b.code))}>From: {r.sender ? `${r.sender.display_name} <${r.sender.from_address}>` : 'none'}</Tick>
              <Tick ok={!!send.subject.trim()}>Subject: {send.subject || 'empty'}</Tick>
              <Tick ok={!bl.some((b) => b.code === 'CONTENT_LINT_ERRORS')}>Content</Tick>
              <Tick ok={!!r.send.test_sent_at && !bl.some((b) => b.code === 'TEST_SEND_REQUIRED')}>Test sent{r.send.test_sent_at ? ` ${when(r.send.test_sent_at)}` : ''}</Tick>
            </ul>
            <p className="text-sm"><span className="font-medium">Type:</span> {guaranteed ? 'Guaranteed' : 'Marketing'}</p>
            {guaranteed && (
              <div role="note" className="grid gap-1 rounded-md bg-red-100 p-3 text-red-900 dark:bg-red-900 dark:text-red-100">
                <p className="font-semibold">Purpose: {send.purpose}</p>
                <p className="text-sm">This ignores opt-outs for marketing mail.</p>
              </div>
            )}
            <div className={card}>
              <p><span className="font-medium">To:</span> {n} {n === 1 ? 'address' : 'addresses'}{r.counts.addresses_skipped ? `. ${r.counts.addresses_skipped} skipped: ${Object.entries(r.counts.skipped_by_reason ?? {}).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(', ')}` : ''}.</p>
              <p className={`text-sm ${muted}`}>Count read {r.as_of ? when(r.as_of) : 'just now'}.</p>
              {r.daily_cap && <p className="text-sm">Today&apos;s limit: {r.daily_cap.cap}, already sent today {r.daily_cap.used}. This email adds {n}.</p>}
              {r.allowlist?.enabled && <p className="text-sm font-medium">Only {r.allowlist.would_send} of {r.allowlist.of} will be mailed (allow-list mode).</p>}
            </div>
            {stopped && (
              <div role="alert" className="grid gap-2 rounded-md bg-amber-100 p-3 text-amber-900 dark:bg-amber-900 dark:text-amber-100">
                <p className="font-medium">{admin ? 'Sending is stopped.' : 'Sending is stopped. Ask an admin to resume.'}{choice === 'later' ? ' This email will wait until sending resumes.' : ''}</p>
                {admin && <BusyButton variant="secondary" busy={busy === 'resume'} busyLabel="Resuming…" onClick={resume} className="justify-self-start">Resume sending</BusyButton>}
              </div>
            )}
            {missing.length > 0 && (
              <ul role="alert" className="grid gap-1 rounded-md bg-amber-100 p-3 text-sm text-amber-900 dark:bg-amber-900 dark:text-amber-100">{missing.map((b) => <li key={b.code}>{blockerText(b)}</li>)}</ul>
            )}
            <fieldset className="grid gap-2">
              <legend className="font-medium">When</legend>
              <label className="flex min-h-11 items-center gap-2"><input type="radio" name="when" checked={choice === 'now'} onChange={() => setChoice('now')} />Send now</label>
              <label className="flex min-h-11 items-center gap-2"><input type="radio" name="when" checked={choice === 'later'} onChange={() => setChoice('later')} />Pick a date and time</label>
              {choice === 'later' && <Labeled label={`Date and time (${zone})`}><input type="datetime-local" className={field} value={at} onChange={(e) => setAt(e.target.value)} /></Labeled>}
              <p className={`text-sm ${muted}`}>{choice === 'later' ? `${ZONE_NOTE} It starts within 5 minutes of the time you pick.` : 'The audience is read again when sending starts.'}</p>
            </fieldset>
          </>
        )}
        <div ref={note} role="status" aria-live="polite">{changed && <p className="rounded-md bg-amber-100 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">{changed}</p>}{err && <Alert>{err}</Alert>}</div>
        <ButtonRow
          back={<button type="button" className={secondary} disabled={busy === 'go'} onClick={onClose}>Back to edit</button>}
          main={<BusyButton busy={busy === 'go'} busyLabel="Working…" disabled={!r || (choice === 'now' ? !canNow : !canLater)} onClick={go}>{mainText}</BusyButton>}
        />
      </div>
    </div>
  );
}

/** The one place that can send mail. Buttons sit in three fixed slots; a slot that does not apply stays empty. */
export default function SendActions({ send, api, admin, review = false, onChanged, layout }: SendActionsProps) {
  const router = useRouter();
  // Only a draft or a scheduled email can open the gate. An old ?review=1 link on any other status is ignored and cleared.
  const canOpen = send.status === 'draft' || send.status === 'scheduled';
  const [open, setOpen] = useState(review && canOpen);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, note ?? err);
  useEffect(() => { if (review && canOpen) setOpen(true); else if (review) setParams({ review: null }); }, [review, canOpen]);
  const show = (v: boolean) => { setOpen(v); setParams({ review: v ? '1' : null }); };
  /** `rethrow` is for Confirm: when the call fails the question stays open (Confirm's contract) and the error shows below. */
  async function run(key: string, fn: () => Promise<string | void>, rethrow = false) {
    setBusy(key); setErr(null); setNote(null);
    try { const t = await fn(); if (t) { setNote(t); pushToast({ text: t }); } onChanged(); } catch (e) { setErr(msg(e, 'That did not work.')); if (rethrow) throw e; } finally { setBusy(null); }
  }
  const test = () => run('test', async () => {
    const r = await api.testSend(send.id);
    const sent = r.data.results.filter((x) => x.outcome === 'sent').length;
    // Not an ApiError, so msg() would hide it behind "That did not work." Show the real reason.
    if (!r.data.test_recorded) { setErr(testFailureText(r.data.results)); return; }
    return sent ? 'Test sent to you. Check your inbox.' : 'Test checked. Sending is in practice mode, so nothing was mailed.';
  });
  const duplicate = () => run('duplicate', async () => {
    const x = await api.createSend(duplicateBody(send));
    router.push(`${EMAIL_EDIT}?id=${encodeURIComponent(x.data.id)}`);
    return 'Copied to a new draft. It has not been tested or scheduled.';
  });
  const s = send.status;
  const isDraft = s === 'draft';
  const slot1 = isDraft ? <BusyButton onClick={() => show(true)}>Review and send</BusyButton>
    : s === 'scheduled' ? <BusyButton onClick={() => show(true)}>Reschedule</BusyButton>
    : canPause(s) ? <BusyButton busy={busy === 'pause'} busyLabel="Pausing…" onClick={() => run('pause', async () => { await api.pauseSend(send.id); return 'Paused. No more mail goes out until you resume.'; })}>Pause</BusyButton>
    : s === 'paused' ? <BusyButton busy={busy === 'resume'} busyLabel="Resuming…" onClick={() => run('resume', async () => { await api.resumeSend(send.id); return 'Resumed.'; })}>Resume</BusyButton>
    : <a href={reportHref(send.id)} className="inline-flex min-h-11 items-center rounded-lg bg-brand px-4 font-semibold text-white">View report</a>;
  const slot2 = <BusyButton variant="secondary" busy={busy === 'duplicate'} busyLabel="Copying…" onClick={duplicate}>Duplicate</BusyButton>;
  const slot3 = s === 'scheduled'
    ? <Confirm text="Cancel the schedule? The email goes back to a draft." yes="Yes, cancel the schedule" busy={busy === 'unschedule'} onYes={() => run('unschedule', async () => { await api.unscheduleSend(send.id); return 'Taken off the calendar. It is a draft again.'; }, true)}>
        {(o) => <button type="button" className={secondary} onClick={o}>Cancel schedule</button>}
      </Confirm>
    : canCancel(s)
      ? <Confirm text={cancelText(s)} yes="Yes, cancel it" busy={busy === 'cancel'} onYes={() => run('cancel', async () => { await api.cancelSend(send.id); return 'Canceled.'; }, true)}>
          {(o) => <button type="button" className={secondary} onClick={o}>{canPause(s) || s === 'paused' ? 'Cancel sending' : 'Cancel'}</button>}
        </Confirm>
      : null;
  return (
    <section className={card} aria-label="Actions" data-layout={layout}>
      <h2 className="text-lg font-semibold">What to do</h2>
      {isDraft && (
        <div className="flex flex-wrap items-center gap-2">
          <p>Test: {send.test_sent_at ? <Badge tone="ok">Sent {when(send.test_sent_at)}</Badge> : <Badge tone="warn">Not tested yet</Badge>}</p>
          <BusyButton variant="secondary" busy={busy === 'test'} busyLabel="Sending the test…" onClick={test}>Send a test to me</BusyButton>
        </div>
      )}
      <div className={layout === 'detail' ? 'grid gap-2 sm:grid-cols-3' : 'flex flex-wrap items-start justify-between gap-2'}>
        <div className="sm:order-1">{slot1}</div>
        <div className="sm:order-2">{slot2}</div>
        <div className={`sm:order-3 ${slot3 ? '' : 'hidden sm:block'}`}>{slot3}</div>
      </div>
      <div ref={ref} role="status" aria-live="polite">{note && <p className="font-medium">{note}</p>}{err && <Alert>{err}</Alert>}</div>
      {open && <ReviewModal send={send} api={api} admin={admin} onClose={() => show(false)} onDone={(t) => { show(false); setNote(t); pushToast({ text: t }); onChanged(); }} />}
    </section>
  );
}
