'use client';

// The checklist of one draft (design 4.2): To, From, Subject, Content, Test, Schedule. A row opens as a panel in place.
// Saving happens when a person clicks Done or Save draft, never on a timer: each save of the words makes one new version.
// Test, Review and Send are SendActions (the one send gate). This page never calls startSend or scheduleSend.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { ApiError } from '../../lib/api';
import { setParams } from '../../lib/deeplink';
import { pushToast } from '../../lib/toast';
import { Alert, msg, secondary } from '../ui';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad } from '../people/parts';
import { BusyButton, LintPanel, PreviewFrame, SizeToggle, useIsAdmin } from './parts';
import { AudiencePicker, SenderPicker } from './ComposePickers';
import SendActions from './SendActions';
import { EMAILS_LIST, EMAIL_NEW, sendHref } from '../../lib/mail-routes';
import { timeLabel, validZone } from '../../lib/mail-calendar';
import {
  EDIT_STEPS, STATE_LABEL, checklistRows, findContent, leavesPage, makeCopy, missingText, namesOf, parseEditStep, saveChanges, sameAudience, sameWords, senderBlocked, wordsOf, audienceOf,
  type Changes, type EditStep, type Row,
} from '../../lib/mail-api-compose';
import {
  KIND_LABEL, SEND_STATUS_LABEL, SEND_STATUS_TONE, contentBody, mailApi, parseSize, slotField,
  type AudChoice, type Blocker, type Preview,
} from '../../lib/mail-api';

const PREVIEW_DELAY_MS = 500;
const TONE: Record<Row['state'], 'ok' | 'warn' | 'bad' | 'plain'> = { done: 'ok', todo: 'warn', problem: 'bad', info: 'plain' };

export default function EmailChecklist() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const admin = useIsAdmin();
  const router = useRouter();
  const [id, , ready] = useQueryParam('id');
  const [stepParam] = useQueryParam('step');
  const [contentParam, setContentParam] = useQueryParam('content');
  const [reviewParam] = useQueryParam('review');
  const [dateParam] = useQueryParam('date');
  const [previewParam, setPreviewParam] = useQueryParam('preview');
  const [sizeParam, setSizeParam] = useQueryParam('size');
  const size = parseSize(sizeParam);
  const open = parseEditStep(stepParam);

  const send = useLoad(() => (id ? api.send(id) : Promise.resolve(null)), [api, id]);
  const review = useLoad(() => (id ? api.review(id) : Promise.resolve(null)), [api, id]);
  const senders = useLoad(() => api.senders(), [api]);
  const groups = useLoad(() => api.groups(), [api]);
  const segments = useLoad(() => api.segments(), [api]);
  const s = send.data?.data ?? null;
  const r = review.data?.data ?? null;
  const words = useLoad(() => (s ? findContent(shared, s, contentParam) : Promise.resolve(undefined)), [shared, s?.id, s?.content_version_id, contentParam]); // eslint-disable-line react-hooks/exhaustive-deps
  const found = words.data ?? null;
  const v = found && s && found.version.id === s.content_version_id ? found.version : null;
  const names = useMemo(() => namesOf(v), [v]);
  const [zone, setZone] = useState('America/Denver');
  useEffect(() => { api.settings().then((x) => { const z = x.data.find((q) => q.key === 'timezone')?.value; if (z) setZone(validZone(z)); }).catch(() => undefined); }, [api]);

  // The form. It starts from what the service holds and starts again when the draft changes under it (after a save).
  const [name, setName] = useState('');
  const [senderId, setSenderId] = useState<string | null>(null);
  const [aud, setAud] = useState<AudChoice | null>(null);
  const [purpose, setPurpose] = useState('');
  const [subject, setSubject] = useState('');
  const [preheader, setPreheader] = useState('');
  const [slots, setSlots] = useState<Record<string, string>>({});
  const [initFor, setInitFor] = useState<string | null>(null);
  const sig = s && v ? [s.id, s.name, s.sender_id, JSON.stringify(audienceOf(s)), s.content_version_id, s.purpose].join('|') : null;
  useEffect(() => {
    if (!s || !v || !sig || sig === initFor || send.busy || words.busy) return;
    setInitFor(sig);
    setName(s.name); setSenderId(s.sender_id); setAud(audienceOf(s)); setPurpose(s.purpose ?? '');
    setSubject(v.subject); setPreheader(v.preheader); setSlots({ ...(v.body?.slots ?? {}) });
  }, [s, v, sig, initFor, send.busy, words.busy]);
  const ready2 = !!s && !!v && initFor === sig;

  const form = { subject, preheader, slots };
  const guaranteed = s?.type === 'guaranteed';
  const changes: Changes = {};
  if (s && v && ready2) {
    if (name.trim() !== s.name) changes.name = name;
    if (senderId && senderId !== s.sender_id) changes.senderId = senderId;
    if (aud && !sameAudience(aud, audienceOf(s))) changes.audience = aud;
    if (guaranteed && purpose.trim() !== (s.purpose ?? '')) changes.purpose = purpose;
    if (!sameWords(form, wordsOf(v), names)) changes.words = { ...form, names };
  }
  const dirty = Object.keys(changes).length > 0;
  const purposeBad = changes.purpose !== undefined && purpose.trim().length < 5;

  // The preview of what is in the form, drawn by the mail service, a moment after the last key press.
  const layoutVersionId = v?.email_template_version_id ?? null;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pBusy, setPBusy] = useState(false);
  const [pErr, setPErr] = useState<unknown>(null);
  const turn = useRef(0);
  useEffect(() => {
    if (!layoutVersionId || !ready2 || !names.length) return;
    const mine = ++turn.current;
    const t = setTimeout(() => {
      setPBusy(true); setPErr(null);
      api.preview({ template_version_id: layoutVersionId, content: contentBody({ subject, preheader, slots, names }) })
        .then((x) => { if (mine === turn.current) setPreview(x.data); }, (e) => { if (mine === turn.current) setPErr(e); })
        .finally(() => { if (mine === turn.current) setPBusy(false); });
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(t);
  }, [api, layoutVersionId, ready2, names, subject, preheader, slots]);

  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [problems, setProblems] = useState<Blocker[]>([]);
  const [testCleared, setTestCleared] = useState(false);
  async function save(): Promise<boolean> {
    if (!s || !v || !found || !dirty) return true;
    if (purposeBad) { setErr('Say why everyone must get this (at least 5 characters).'); return false; }
    setSaving(true); setErr(null);
    try {
      const x = await saveChanges(shared, s, found.content, v.email_template_version_id, changes);
      if (x.testCleared) setTestCleared(true);
      setProblems(x.problems);
      setSavedAt(new Date().toISOString());
      if (contentParam !== x.contentId) setContentParam(x.contentId);
      send.reload(); review.reload();
      return true;
    } catch (e) { setErr(msg(e, 'Could not save.')); return false; } finally { setSaving(false); }
  }

  // Leaving with unsaved changes asks once (the browser's own question).
  useEffect(() => {
    if (!dirty) return;
    const on = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', on);
    // The left nav and tabs navigate inside the page (next/link), which beforeunload never sees: ask on the click.
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!leavesPage(a && { href: a.href, target: a.target, download: a.hasAttribute('download') }, window.location.href, e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)) return;
      if (!window.confirm('Save before leaving? You have changes that are not saved. OK stays here so you can save; Cancel leaves without saving.')) return;
      e.preventDefault(); e.stopPropagation();
    };
    window.addEventListener('beforeunload', on);
    document.addEventListener('click', click, true);
    return () => { window.removeEventListener('beforeunload', on); document.removeEventListener('click', click, true); };
  }, [dirty]);

  // After Send now or Schedule the email is no longer a draft: go to its page.
  const wasDraft = useRef(false);
  useEffect(() => {
    if (!s || !id) return;
    if (s.status === 'draft') { wasDraft.current = true; return; }
    if (wasDraft.current) router.push(sendHref(id));
  }, [s?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const panel = useRef<HTMLDivElement>(null);
  useReveal(panel, open);
  const actionsRef = useRef<HTMLDivElement>(null);
  const openRow = (k: EditStep | null) => setParams({ step: k }, 'replace');
  const startReview = () => setParams({ review: '1' }, 'replace');

  const audName = (() => {
    const a = s ? audienceOf(s) : null;
    if (!a) return 'A custom rule';
    const hit = (a.kind === 'group' ? groups.data?.data : segments.data?.data)?.find((x) => x.id === a.id);
    return `${a.kind === 'group' ? 'Group' : 'Segment'} "${hit?.name ?? '…'}"`;
  })();
  const sd = (senders.data?.data ?? []).find((x) => x.id === s?.sender_id);
  const noWords = !!s && !words.busy && !words.error && words.data === null;
  const rows: Row[] = s ? checklistRows({
    send: s, audience: audName, count: r ? r.counts.addresses_to_mail : null, skipped: r?.counts.skipped_by_reason, noAddress: r?.counts.no_reachable_address, deliverTo: r?.deliver_to,
    sender: sd ? `${sd.display_name} <${sd.from_address}>` : null, senderBlocked: senderBlocked(r, problems),
    lint: preview?.lint ?? v?.lint ?? null, testCleared, date: dateParam, noWords,
  }) : [];
  const missing = missingText(rows);
  const reason = saving ? 'Saving…' : dirty ? 'Save your changes first.' : missing;

  const notFound = send.error instanceof ApiError && (send.error.status === 404 || send.error.status === 400) && !!send.error.code;
  const idMissing = ready && !id;
  const changed = () => { send.reload(); review.reload(); };

  const pane = (
    <div className="grid gap-2" aria-label="Preview">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Preview</h2><SizeToggle size={size} onSize={(x) => setSizeParam(x === 'phone' ? null : x)} /></div>
      {(pBusy || (!preview && !pErr)) && <p role="status" className="flex items-center gap-2 text-sm"><span aria-hidden className="size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />Drawing the preview…</p>}
      {!!pErr && <Alert>{msg(pErr, 'Could not draw the preview.')}</Alert>}
      {preview && <p className="break-words text-sm"><span className="font-medium">Subject:</span> {preview.subject}{preview.preheader ? <><br /><span className="font-medium">Preview line:</span> {preview.preheader}</> : null}</p>}
      {preview && <PreviewFrame html={preview.html} size={size} />}
    </div>
  );

  useEffect(() => {
    if (previewParam !== '1') return;
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') setPreviewParam(null); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [previewParam, setPreviewParam]);

  function panelBody(k: EditStep) {
    if (!s) return null;
    const done = (
      <div className="flex justify-end">
        <BusyButton busy={saving} busyLabel="Saving…" disabled={purposeBad} onClick={async () => { if (await save()) openRow(null); }}>Done</BusyButton>
      </div>
    );
    if (k === 'to') return (<><AudiencePicker api={api} type={s.type} value={aud} onChange={setAud} current={audName} />{aud && !sameAudience(aud, audienceOf(s)) && <p className={`text-sm ${muted}`}>Changing who gets it means the email needs a new test.</p>}{done}</>);
    if (k === 'from') return (<><SenderPicker api={api} type={s.type} value={senderId} onChange={setSenderId} />{problems.some((b) => b.code === 'SENDER_TYPE_MISMATCH') && <Alert>This From address is for the other kind of email.</Alert>}{done}</>);
    if (k === 'subject') return (
      <>
        <Labeled label="Subject"><input className={field} value={subject} onChange={(e) => setSubject(e.target.value)} disabled={!v} /></Labeled>
        <Labeled label="Preview line (shown next to the subject in the inbox)"><input className={field} value={preheader} onChange={(e) => setPreheader(e.target.value)} disabled={!v} /></Labeled>
        {done}
      </>
    );
    if (k === 'content') return (
      <>
        {noWords && <Alert>The words of this email cannot be opened here. Start a new email from a template instead.</Alert>}
        {names.map((n) => {
          const f = slotField(n);
          return (
            <Labeled key={n} label={f.label}>
              {f.multiline
                ? <textarea className={`${field} min-h-32 py-2`} value={slots[n] ?? ''} onChange={(e) => setSlots({ ...slots, [n]: e.target.value })} />
                : <input className={field} type={f.type === 'url' ? 'url' : 'text'} value={slots[n] ?? ''} onChange={(e) => setSlots({ ...slots, [n]: e.target.value })} />}
            </Labeled>
          );
        })}
        <LintPanel lint={preview?.lint ?? v?.lint} />
        {preview && <details><summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">Plain-text version</summary><pre className="whitespace-pre-wrap break-words text-sm">{preview.text}</pre></details>}
        <SaveAsTemplate disabled={!v || dirty} onSave={async () => { if (!v || !s) return; await makeCopy(shared, `Template from ${s.name}`, v.email_template_version_id, wordsOf(v), names); pushToast({ text: 'Saved as a new template.' }); }} />
        {done}
      </>
    );
    if (k === 'test') return (
      <>
        <p>{s.test_sent_at ? 'A test was sent. Change the email and you will need a new one.' : 'Use "Send a test to me" under What to do. It goes to your own address only.'}</p>
        <button type="button" className={`${secondary} justify-self-start`} onClick={() => actionsRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })}>Go to What to do</button>
      </>
    );
    return (
      <>
        <p>Send now, or pick a date and time in Review (club time zone: {zone}). A time must be 10 minutes to 120 days ahead.</p>
        <p className={`text-sm ${muted}`}>The audience is read again when sending starts, not when you schedule it. If it has grown by more than 10% (and at least 5 addresses) since you confirmed, the email goes back to draft.</p>
        <button type="button" className={`${secondary} justify-self-start`} disabled={!!reason} onClick={startReview}>Review and send</button>
      </>
    );
  }

  const body = () => {
    if (idMissing) return <NotFoundPanel what="email" id="(none in the address)" backHref={EMAILS_LIST} backLabel="Back to emails" />;
    if (notFound && id) return <NotFoundPanel what="email" id={id} backHref={EMAILS_LIST} backLabel="Back to emails" />;
    if (!s) return <LoadState busy={send.busy || !ready} error={send.error} onRetry={send.reload} message="Loading this email" />;
    if (s.status !== 'draft') {
      return (
        <div className={card} role="status">
          <p className="font-medium">This email is {SEND_STATUS_LABEL[s.status].toLowerCase()}. Only a draft can be edited.</p>
          {s.status === 'scheduled' && <p className={muted}>Cancel the schedule on its page first. It goes back to a draft.</p>}
          <a href={sendHref(s.id)} className="inline-flex min-h-11 items-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">Open the email</a>
        </div>
      );
    }
    return (
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <div className="grid min-w-0 content-start gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={SEND_STATUS_TONE[s.status]}>{SEND_STATUS_LABEL[s.status]}</Badge><Badge tone="plain">{KIND_LABEL[s.type]}</Badge>
            <button type="button" className={`${secondary} lg:hidden`} onClick={() => setPreviewParam('1')}>Preview</button>
          </div>
          {s.error && <p role="alert" className="rounded-md bg-red-100 p-3 text-sm font-medium text-red-900 dark:bg-red-900 dark:text-red-100">It went back to draft: {s.error}</p>}
          <div className={card}>
            <Labeled label="Name (private, staff only)"><input className={field} value={name} maxLength={160} onChange={(e) => setName(e.target.value)} /></Labeled>
            {guaranteed && <Labeled label="Why must everyone get this?"><input className={field} value={purpose} maxLength={200} onChange={(e) => setPurpose(e.target.value)} /></Labeled>}
            <p className={`text-sm ${muted}`}>The kind of email ({KIND_LABEL[s.type]}) is fixed. To change it, start a new email.</p>
          </div>
          {words.busy && <WordsStatus />}
          <ol className="grid gap-2" aria-label="Checklist">
            {rows.map((row, i) => (
              <li key={row.key} id={`row-${row.key}`} className={`${card} gap-2`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="grid min-w-0 gap-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">{i + 1} {row.label} <Badge tone={TONE[row.state]}>{STATE_LABEL[row.state]}</Badge></p>
                    <p className="break-words text-sm">{row.value}</p>
                  </div>
                  <button type="button" className={secondary} aria-expanded={open === row.key} aria-controls={`panel-${row.key}`} onClick={() => openRow(open === row.key ? null : row.key)}>{open === row.key ? 'Close' : row.key === 'test' ? 'Test' : row.key === 'schedule' ? 'Choose' : 'Edit'}</button>
                </div>
                {open === row.key && <div id={`panel-${row.key}`} ref={panel} aria-label={row.label} className="grid gap-3 border-t border-neutral-300 pt-3 dark:border-neutral-700">{panelBody(row.key)}</div>}
              </li>
            ))}
          </ol>
          {err && <Alert>{err}</Alert>}
          <div ref={actionsRef} className="grid gap-1">
            {(dirty || saving) && <p role="status" className={`text-sm ${muted}`}>Save your changes first. A test or a review would use the saved words, not what is on the screen.</p>}
            <fieldset disabled={dirty || saving} className="contents"><SendActions send={s} api={api} admin={admin} review={reviewParam === '1' && !dirty && !saving} onChanged={changed} layout="checklist" /></fieldset>
          </div>
          <div className="sticky bottom-[var(--tabbar-space,0px)] z-20 -mx-4 grid gap-1 border-t border-neutral-300 bg-white px-4 py-2 dark:border-neutral-700 dark:bg-neutral-950" aria-label="Save and review">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" aria-live="polite" className={`text-sm ${muted}`}>{dirty ? 'Unsaved changes' : savedAt ? `Saved ${timeLabel(savedAt, zone)}` : 'Nothing changed yet'}</p>
              <div className="flex flex-wrap items-center gap-2">
                <BusyButton variant="secondary" busy={saving} busyLabel="Saving…" disabled={!dirty || purposeBad} onClick={() => void save()}>Save draft</BusyButton>
                <BusyButton disabled={!!reason} onClick={startReview}>Review and send</BusyButton>
              </div>
            </div>
            {reason && <p className={`text-right text-sm ${muted}`}>{reason}</p>}
          </div>
        </div>
        <div className="hidden min-w-0 lg:sticky lg:top-28 lg:block lg:self-start">{pane}</div>
        {previewParam === '1' && (
          <div role="dialog" aria-modal="true" aria-label="Preview" className="fixed inset-0 z-[55] grid content-start gap-3 overflow-y-auto bg-white p-4 dark:bg-neutral-950 lg:hidden">
            <div className="flex justify-end"><button type="button" className={secondary} onClick={() => setPreviewParam(null)}>Close</button></div>
            {pane}
          </div>
        )}
      </div>
    );
  };

  return (
    <PeoplePage title={s ? s.name : 'Email'} id={id ?? undefined} idLabel="Email ID"
      linkParams={{ id, step: open, content: contentParam, review: reviewParam, date: dateParam, preview: previewParam, size: sizeParam }}
      actions={<><a href={EMAIL_NEW} className={`${secondary} inline-flex items-center`}>New email</a><a href={EMAILS_LIST} className={`${secondary} inline-flex items-center`}>All emails</a></>}>
      {body()}
    </PeoplePage>
  );
}

/** Shown while the message that holds the words is being looked up. */
export function WordsStatus() {
  return <p role="status" className="flex items-center gap-2 text-sm"><span aria-hidden className="size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />Looking for the words…</p>;
}

/** "Changes here will not change the template." Saves the words as a new template (a message that stays in the library). */
function SaveAsTemplate({ disabled, onSave }: { disabled: boolean; onSave: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="grid gap-1">
      <p className={`text-sm ${muted}`}>Changes here will not change the template.</p>
      <BusyButton variant="secondary" busy={busy} busyLabel="Saving…" className="justify-self-start" disabled={disabled}
        onClick={async () => { setBusy(true); setErr(null); try { await onSave(); } catch (e) { setErr(msg(e, 'Could not save the template.')); } finally { setBusy(false); } }}>Save as template</BusyButton>
      {err && <Alert>{err}</Alert>}
    </div>
  );
}
