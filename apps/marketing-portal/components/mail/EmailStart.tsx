'use client';

// New email, the Start step (design 4.1). One screen: name, type, where the words come from, From and To. "Create and continue"
// makes a hidden copy of the words and the draft, then opens the checklist. It never starts or schedules anything.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApi } from '../Shell';
import { useQueryParam } from '../useQueryParam';
import { setParams } from '../../lib/deeplink';
import { Alert, msg, secondary } from '../ui';
import { LoadState, Labeled, PeoplePage, card, field, muted, useLoad } from '../people/parts';
import { BusyButton, ButtonRow } from './parts';
import { AudiencePicker, SenderPicker } from './ComposePickers';
import { EMAILS_LIST, TEMPLATES, editHref } from '../../lib/mail-routes';
import {
  blankWords, findContent, fromPast, loadLayouts, namesOf, parseStartParams, startEmail, startProblem, wordsOf, type StartMemo,
} from '../../lib/mail-api-compose';
import { matchName } from '../../lib/mail-api-templates';
import { GUARANTEED_RULE, KIND_LABEL, KIND_MEANS, mailApi, type AudChoice, type Kind } from '../../lib/mail-api';

type Mode = 'template' | 'past' | 'blank';
const radio = 'flex min-h-11 items-start gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700';

export default function EmailStart() {
  const shared = useApi();
  const api = useMemo(() => mailApi(shared), [shared]);
  const router = useRouter();
  const [tParam, , ready] = useQueryParam('template');
  const [fParam] = useQueryParam('from');
  const [dParam] = useQueryParam('date');
  const p = parseStartParams({ template: tParam, from: fParam, date: dParam });

  const [mode, setMode] = useState<Mode | null>(null);
  useEffect(() => { if (ready) setMode((m) => m ?? (p.from ? 'past' : p.blank ? 'blank' : p.template ? 'template' : null)); }, [ready, p.from, p.blank, p.template]);
  const [name, setName] = useState('');
  const [type, setType] = useState<Kind>('marketing');
  const [note, setNote] = useState<string | null>(null);
  const [purpose, setPurpose] = useState('');
  const [sender, setSender] = useState<string | null>(null);
  const [aud, setAud] = useState<AudChoice | null>(null);
  const [layoutId, setLayoutId] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const memo = useRef<StartMemo>({});

  const contents = useLoad(() => api.contents(false), [api]);
  const past = useLoad(() => api.sends({}), [api]);
  const layouts = useLoad(() => loadLayouts(shared), [shared]);
  // The words to copy: a template's newest version, or a past email's version. Blank has none.
  const src = useLoad(async () => {
    memo.current = {};
    if (p.template) {
      const c = (await api.content(p.template)).data;
      if (!c.version) throw new Error('This template has no saved words yet. Open it, write something and save it first.');
      return { label: c.content.name, version: c.version, send: null };
    }
    if (p.from) {
      const s = (await api.send(p.from)).data;
      const f = await findContent(shared, s, null);
      if (!f) throw new Error('Could not find the words of that email to copy.');
      return { label: s.name, version: f.version, send: s };
    }
    return null;
  }, [api, shared, p.template, p.from]);
  const layoutOf = (versionId: string | undefined) => layouts.data?.find((l) => l.versionId === versionId) ?? null;

  // A past email gives its type, From, audience and purpose (never the test or the schedule).
  const copied = useRef<string | null>(null);
  useEffect(() => {
    const s = src.data?.send;
    if (!s || copied.current === s.id) return;
    copied.current = s.id;
    const c = fromPast(s);
    setType(c.type); setSender(c.senderId); setAud(c.audience); setPurpose(c.purpose);
    setName((n) => n || `Copy of ${s.name}`.slice(0, 160));
    setNote(c.audience ? null : 'That email went to a custom rule. Pick who gets this one.');
  }, [src.data]);
  // A template with a layout of the other kind changes the type, and says so.
  useEffect(() => {
    const kind = layoutOf(src.data?.version.email_template_version_id)?.kind;
    if (kind && kind !== type && !src.data?.send) { setType(kind); setNote(`The type is now "${KIND_LABEL[kind]}" because this template uses a ${KIND_LABEL[kind].toLowerCase()} layout.`); }
    // Only when the template or the layouts arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src.data, layouts.data]);

  const blankLayouts = (layouts.data ?? []).filter((l) => l.kind === type);
  const hasSource = mode === 'blank' || !!src.data;
  const srcKind = src.data ? layoutOf(src.data.version.email_template_version_id)?.kind ?? null : null;
  const problem = startProblem({ name, type, purpose, hasSource, hasLayout: mode !== 'blank' || blankLayouts.some((l) => l.templateId === layoutId), sender, audience: aud, layoutKind: srcKind });
  const usable = matchName((contents.data?.data ?? []).filter((c) => c.current_version > 0), q);

  const pick = (changes: Record<string, string | null>) => { memo.current = {}; setParams(changes, 'replace'); };
  async function create() {
    if (busy || problem || !sender || !aud) return;
    setBusy(true); setErr(null);
    try {
      let layoutVersionId: string; let words; let names: string[];
      if (src.data) {
        layoutVersionId = src.data.version.email_template_version_id; words = wordsOf(src.data.version); names = namesOf(src.data.version);
      } else {
        const l = blankLayouts.find((x) => x.templateId === layoutId);
        if (!l) throw new Error('Pick a layout for the blank email.');
        layoutVersionId = l.versionId; ({ words, names } = await blankWords(shared, l));
      }
      const r = await startEmail(shared, { name, type, senderId: sender, audience: aud, purpose, layoutVersionId, words, names }, memo.current);
      router.push(editHref(r.send.id, { content: r.contentId, step: words.subject.trim() ? null : 'subject', date: p.date }));
    } catch (e) { setErr(msg(e, 'Could not create the email.')); setBusy(false); } // on success it stays busy until the page changes, so a second tap cannot make a second draft
  }

  return (
    <PeoplePage title="New email" linkParams={{ template: p.blank ? 'blank' : p.template, from: p.from, date: p.date }} actions={<a href={EMAILS_LIST} className={`${secondary} inline-flex items-center`}>All emails</a>}>
      <form className="grid gap-4" aria-label="New email" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <section className={card}>
          <Labeled label="Name (private, staff only)"><input className={field} value={name} maxLength={160} onChange={(e) => { memo.current = {}; setName(e.target.value); }} /></Labeled>
          <fieldset className="grid gap-2">
            <legend className="font-medium">Type</legend>
            {(['marketing', 'guaranteed'] as const).map((k) => (
              <label key={k} className={radio}>
                <input type="radio" name="kind" className="mt-1 size-5" checked={type === k} onChange={() => { memo.current = {}; setType(k); setNote(null); }} />
                <span className="grid gap-1"><span className="font-semibold">{KIND_LABEL[k]}</span><span className={`text-sm ${muted}`}>{KIND_MEANS[k]}</span></span>
              </label>
            ))}
          </fieldset>
          {note && <p role="status" className="rounded-md bg-amber-100 p-3 text-sm font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">{note}</p>}
          {type === 'guaranteed' && (
            <>
              <Labeled label="Why must everyone get this? (required, 5 or more characters)"><input className={field} value={purpose} maxLength={200} onChange={(e) => setPurpose(e.target.value)} /></Labeled>
              <p className={`text-sm ${muted}`}>{GUARANTEED_RULE}</p>
            </>
          )}
        </section>

        <section className={card} aria-label="Template">
          <h2 className="text-lg font-semibold">Words</h2>
          <div role="radiogroup" aria-label="Where the words come from" className="grid gap-2 sm:grid-cols-3">
            {([['template', 'A template'], ['past', 'A past email'], ['blank', 'Blank']] as const).map(([m, label]) => (
              <label key={m} className={radio}>
                <input type="radio" name="mode" className="mt-1 size-5" checked={mode === m} onChange={() => { setMode(m); pick({ template: m === 'blank' ? 'blank' : null, from: null }); }} />
                <span className="font-medium">{label}</span>
              </label>
            ))}
          </div>
          {mode === 'template' && (
            <div className="grid gap-2">
              <Labeled label="Search templates"><input className={field} type="search" value={q} onChange={(e) => setQ(e.target.value)} /></Labeled>
              <LoadState busy={contents.busy} error={contents.error} onRetry={contents.reload} message="Loading templates" />
              {!contents.busy && !contents.error && !usable.length && <p className={muted}>No template matches. <a className="underline underline-offset-2" href={TEMPLATES}>Make one in Templates</a>, or start blank.</p>}
              <div role="radiogroup" aria-label="Template" className="grid max-h-72 gap-2 overflow-y-auto">
                {usable.map((c) => (
                  <label key={c.id} className={radio}>
                    <input type="radio" name="template" className="mt-1 size-5" checked={p.template === c.id} onChange={() => pick({ template: c.id, from: null })} />
                    <span className="grid gap-1"><span className="font-medium">{c.name}</span><span className={`text-sm ${muted}`}>Version {c.current_version}</span></span>
                  </label>
                ))}
              </div>
            </div>
          )}
          {mode === 'past' && (
            <div className="grid gap-2">
              <LoadState busy={past.busy} error={past.error} onRetry={past.reload} message="Loading past emails" />
              <Labeled label="Past email">
                <select className={field} value={p.from ?? ''} onChange={(e) => pick({ from: e.target.value || null, template: null })}>
                  <option value="">Pick an email</option>
                  {(past.data?.data ?? []).filter((s) => s.status !== 'canceled').map((s) => <option key={s.id} value={s.id}>{s.name} ({s.status})</option>)}
                </select>
              </Labeled>
              <p className={`text-sm ${muted}`}>This copies the words, From, To, type and purpose. It does not copy the test or the time.</p>
            </div>
          )}
          {mode === 'blank' && (
            <div className="grid gap-2">
              <LoadState busy={layouts.busy} error={layouts.error} onRetry={layouts.reload} message="Loading layouts" />
              {!layouts.busy && !blankLayouts.length && <p className={muted}>No ready layout for this kind of email.</p>}
              {blankLayouts.length > 0 && (
                <Labeled label="Layout"><select className={field} value={layoutId} onChange={(e) => { memo.current = {}; setLayoutId(e.target.value); }}><option value="">Pick a layout</option>{blankLayouts.map((l) => <option key={l.templateId} value={l.templateId}>{l.name}</option>)}</select></Labeled>
              )}
            </div>
          )}
          {mode !== 'blank' && (p.template || p.from) && <LoadState busy={src.busy} error={src.error} onRetry={src.reload} message="Reading the words" />}
          {src.data && <p role="status" className="text-sm">Words from: <span className="font-medium">{src.data.label}</span>. Changes you make later do not change the {src.data.send ? 'past email' : 'template'}.</p>}
        </section>

        <section className={card}>
          <SenderPicker api={api} type={type} value={sender} onChange={setSender} />
          <AudiencePicker api={api} type={type} value={aud} onChange={setAud} />
        </section>

        {p.date && <p className="text-sm">Planned for {p.date}. You choose the time in Review.</p>}
        {problem && <p role="status" className={`text-sm ${muted}`}>{problem}</p>}
        {err && <Alert>{err}</Alert>}
        <ButtonRow
          back={<a href={EMAILS_LIST} className={`${secondary} inline-flex items-center`}>Cancel</a>}
          main={<BusyButton type="submit" busy={busy} busyLabel="Creating…" disabled={!!problem}>Create and continue</BusyButton>}
        />
      </form>
    </PeoplePage>
  );
}
