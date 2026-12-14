'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { setParams } from '../../lib/deeplink';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad } from '../people/parts';
import {
  DEDUPE_TEXT, GUARANTEED_RULE, KIND_LABEL, KIND_MEANS, WIZARD_LABEL, WIZARD_STEPS, audText, countOf, firstMissing, lintSummary, mailApi, parseAud, parseKind, parseStep, sendHref, stepIndex,
  type AudChoice, type AudiencePreview, type Kind, type MailApi, type WizardStep,
} from '../../lib/mail-api';

const go = (changes: Record<string, string | null>) => setParams(changes, 'push');
const radio = 'flex min-h-11 items-start gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700';
const next = 'inline-flex min-h-11 items-center rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-50';

export function Stepper({ step }: { step: WizardStep }) {
  return (
    <ol aria-label="Steps" className="flex flex-wrap gap-2">
      {WIZARD_STEPS.map((s, i) => (
        <li key={s} aria-current={s === step ? 'step' : undefined} className={`rounded-full px-3 py-1 text-sm font-medium ${s === step ? 'bg-brand text-white' : i < stepIndex(step) ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100' : 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200'}`}>
          {i + 1}. {WIZARD_LABEL[s]}
        </li>
      ))}
    </ol>
  );
}

function TypeStep({ type }: { type: Kind | null }) {
  return (
    <section className={card} aria-label="Kind of mail">
      <h2 className="text-lg font-semibold">What kind of mail is this?</h2>
      <div role="radiogroup" aria-label="Kind of mail" className="grid gap-2">
        {(['marketing', 'guaranteed'] as const).map((k) => (
          <label key={k} className={radio}>
            <input type="radio" name="kind" className="mt-1 size-5" checked={type === k} onChange={() => go({ type: k })} />
            <span className="grid gap-1"><span className="font-semibold">{KIND_LABEL[k]}</span><span className={`text-sm ${muted}`}>{KIND_MEANS[k]}</span></span>
          </label>
        ))}
      </div>
      {type === 'guaranteed' && <p role="note" className="rounded-md bg-amber-100 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">{GUARANTEED_RULE}</p>}
      <button type="button" className={`${next} justify-self-start`} disabled={!type} onClick={() => go({ step: 'message' })}>Next: message and sender</button>
    </section>
  );
}

function MessageStep({ api, type, content, sender }: { api: MailApi; type: Kind; content: string | null; sender: string | null }) {
  const contents = useLoad(() => api.contents(false), [api]);
  const senders = useLoad(() => api.senders(), [api]);
  const detail = useLoad(() => (content ? api.content(content) : Promise.resolve(null)), [api, content]);
  const usable = (contents.data?.data ?? []).filter((c) => c.current_version > 0);
  const ok = (senders.data?.data ?? []).filter((s) => s.kind === type && s.active && s.channel === 'email');
  const lint = detail.data?.data.version?.lint ?? null;
  return (
    <section className={card} aria-label="Message and sender">
      <h2 className="text-lg font-semibold">Pick the message</h2>
      <LoadState busy={contents.busy} error={contents.error} onRetry={contents.reload} message="Loading messages" />
      {!contents.busy && !contents.error && !usable.length && <p className={muted}>There is no saved message yet. <a className="underline underline-offset-2" href="/mail/templates/?view=messages">Write one first</a>.</p>}
      <div role="radiogroup" aria-label="Message" className="grid gap-2">
        {usable.map((c) => (
          <label key={c.id} className={radio}>
            <input type="radio" name="content" className="mt-1 size-5" checked={content === c.id} onChange={() => go({ content: c.id })} />
            <span className="grid gap-1"><span className="font-medium">{c.name}</span><span className={`text-sm ${muted}`}>Version {c.current_version}</span></span>
          </label>
        ))}
      </div>
      {content && detail.data && <p className="text-sm" role="status">Checks on this message: <Badge tone={lint?.ok ? 'ok' : 'bad'}>{lintSummary(lint)}</Badge> <a className="underline underline-offset-2" href={`/mail/messages/edit/?id=${encodeURIComponent(content)}`}>Open it</a></p>}
      <h2 className="text-lg font-semibold">Who is it from?</h2>
      <LoadState busy={senders.busy} error={senders.error} onRetry={senders.reload} message="Loading senders" />
      {!senders.busy && !senders.error && !ok.length && <p className={muted}>No active From address is set up for {KIND_LABEL[type].toLowerCase()}.</p>}
      <div role="radiogroup" aria-label="Sender" className="grid gap-2">
        {ok.map((s) => (
          <label key={s.id} className={radio}>
            <input type="radio" name="sender" className="mt-1 size-5" checked={sender === s.id} onChange={() => go({ sender: s.id })} />
            <span className="grid gap-1"><span className="font-medium">{s.display_name}</span><span className={`text-sm ${muted}`}>{s.from_address}{s.reply_to ? `, replies go to ${s.reply_to}` : ''}</span></span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} onClick={() => go({ step: 'type' })}>Back</button>
        <button type="button" className={next} disabled={!content || !sender || lint?.ok === false} onClick={() => go({ step: 'audience' })}>Next: who gets it</button>
      </div>
    </section>
  );
}

export function Counts({ p }: { p: AudiencePreview }) {
  const items: [string, number][] = [['Addresses to mail', countOf(p.counts, 'addresses_to_mail')], ['Addresses skipped', countOf(p.counts, 'addresses_skipped')], ['People in the audience', countOf(p.counts, 'subjects')], ['Players reached', countOf(p.counts, 'players_reached')]];
  return (
    <div className={`${card} bg-neutral-50 dark:bg-neutral-900`} role="status" aria-label="Live count">
      <h3 className="font-semibold">If you sent today</h3>
      {p.empty && <p role="alert" className="font-medium text-amber-800 dark:text-amber-200">Nobody would get mail from this.</p>}
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{items.map(([k, v]) => <div key={k} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700"><dt className={`text-sm ${muted}`}>{k}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}</dl>
      <p className="text-sm">{DEDUPE_TEXT}</p>
      {!p.suppression_checked && <p className={`text-sm ${muted}`}>Opt-outs were not checked in this count.</p>}
    </div>
  );
}

function AudienceStep({ api, type, aud }: { api: MailApi; type: Kind; aud: AudChoice | null }) {
  const groups = useLoad(() => api.groups(), [api]);
  const segments = useLoad(() => api.segments(), [api]);
  const [p, setP] = useState<AudiencePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, p);
  useEffect(() => {
    setP(null); setErr(null);
    if (!aud) return;
    let live = true;
    setBusy(true);
    api.audiencePreview({ [aud.kind === 'group' ? 'group_id' : 'segment_id']: aud.id, type })
      .then((r) => { if (live) setP(r.data); }, (e) => { if (live) setErr(msg(e, 'Could not count this audience.')); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [api, aud?.kind, aud?.id, type]); // eslint-disable-line react-hooks/exhaustive-deps
  const choices: { c: AudChoice; name: string; note: string }[] = [
    ...(groups.data?.data ?? []).map((g) => ({ c: { kind: 'group' as const, id: g.id }, name: g.name, note: `Group${g.member_count !== undefined ? `, ${g.member_count} people` : ''}` })),
    ...(segments.data?.data ?? []).map((s) => ({ c: { kind: 'segment' as const, id: s.id }, name: s.name, note: 'Segment (a rule that fills itself)' })),
  ];
  return (
    <section className={card} aria-label="Who gets it">
      <h2 className="text-lg font-semibold">Who should get it?</h2>
      <LoadState busy={groups.busy || segments.busy} error={groups.error ?? segments.error} onRetry={() => { groups.reload(); segments.reload(); }} message="Loading groups and segments" />
      {!groups.busy && !segments.busy && !choices.length && <p className={muted}>There is no group or segment yet. <a className="underline underline-offset-2" href="/people/groups/">Make one first</a>.</p>}
      <div role="radiogroup" aria-label="Audience" className="grid gap-2">
        {choices.map(({ c, name, note }) => (
          <label key={audText(c)} className={radio}>
            <input type="radio" name="aud" className="mt-1 size-5" checked={aud?.id === c.id} onChange={() => go({ aud: audText(c) })} />
            <span className="grid gap-1"><span className="font-medium">{name}</span><span className={`text-sm ${muted}`}>{note}</span></span>
          </label>
        ))}
      </div>
      <p className={`text-sm ${muted}`}>{DEDUPE_TEXT}</p>
      <div ref={ref}>
        <LoadState busy={busy} error={null} onRetry={() => {}} message="Counting who would get it" />
        {p && <Counts p={p} />}
        {err && <Alert>{err}</Alert>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} onClick={() => go({ step: 'message' })}>Back</button>
        <button type="button" className={next} disabled={!aud || !p || p.empty} onClick={() => go({ step: 'name' })}>Next: name and save</button>
      </div>
    </section>
  );
}

function NameStep({ api, type, content, sender, aud }: { api: MailApi; type: Kind; content: string; sender: string; aud: AudChoice }) {
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const needPurpose = type === 'guaranteed';
  const ready = name.trim().length > 0 && (!needPurpose || purpose.trim().length >= 5);
  async function create() {
    setBusy(true); setErr(null);
    try {
      const c = await api.content(content);
      if (!c.data.version) throw new Error('This message has no saved version.');
      const r = await api.createSend({
        name: name.trim(), type, sender_id: sender, content_version_id: c.data.version.id, audience: { [aud.kind === 'group' ? 'group_id' : 'segment_id']: aud.id },
        ...(needPurpose ? { purpose: purpose.trim() } : {}),
      });
      window.location.assign(sendHref(r.data.id));
    } catch (e) { setErr(msg(e, 'Could not save the draft.')); setBusy(false); }
  }
  return (
    <form className={card} aria-label="Name and save" onSubmit={(e) => { e.preventDefault(); if (ready) void create(); }}>
      <h2 className="text-lg font-semibold">Name it and save the draft</h2>
      <p className={muted}>Saving makes a draft. Nothing is sent. On the next page you see the exact count, who is skipped, sample mails, send yourself a test, then send or schedule.</p>
      <Labeled label="Name (only staff see it)"><input className={field} value={name} maxLength={160} onChange={(e) => setName(e.target.value)} /></Labeled>
      {needPurpose && <Labeled label="Why must everyone get this? (required)"><input className={field} value={purpose} maxLength={200} onChange={(e) => setPurpose(e.target.value)} /></Labeled>}
      {needPurpose && <p className={`text-sm ${muted}`}>{GUARANTEED_RULE}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} onClick={() => go({ step: 'audience' })}>Back</button>
        <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!ready}>Save the draft and review it</BusyButton>
      </div>
      {err && <Alert>{err}</Alert>}
    </form>
  );
}

/** Four steps. Every choice is in the address (?step=&type=&content=&sender=&aud=), so a half-done send can be shared or reloaded. */
export default function SendWizard() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const [stepParam, , ready] = useQueryParam('step');
  const [typeParam] = useQueryParam('type');
  const [content] = useQueryParam('content');
  const [sender] = useQueryParam('sender');
  const [audParam] = useQueryParam('aud');
  const type = parseKind(typeParam);
  const aud = parseAud(audParam);
  const wanted = parseStep(stepParam);
  // Someone who opens a later step by hand lands on the first step that lacks a choice.
  const missing = firstMissing({ type, content, sender, aud });
  const step = stepIndex(wanted) > stepIndex(missing) ? missing : wanted;
  useEffect(() => { if (ready && step !== wanted) setParams({ step }, 'replace'); }, [ready, step, wanted]);
  return (
    <PeoplePage title="New send" linkParams={{ step: step === 'type' ? null : step, type, content, sender, aud: audParam }} actions={<a href="/mail/sends/" className={`${secondary} inline-flex items-center`}>All sends</a>}>
      <Stepper step={step} />
      {step === 'type' && <TypeStep type={type} />}
      {step === 'message' && type && <MessageStep api={api} type={type} content={content} sender={sender} />}
      {step === 'audience' && type && <AudienceStep api={api} type={type} aud={aud} />}
      {step === 'name' && type && content && sender && aud && <NameStep api={api} type={type} content={content} sender={sender} aud={aud} />}
    </PeoplePage>
  );
}
