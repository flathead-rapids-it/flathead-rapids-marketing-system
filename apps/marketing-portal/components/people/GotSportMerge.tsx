'use client';

// Merge two possible duplicates: compare both records, pick the one to keep (nothing is picked for you), settle conflicts, confirm, merge.
// The address keeps the state: ?merge=<suggestion>&keep=<person>&fix=first_name:other&step=confirm, so a link reopens the same screen.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import IdChip from '../IdChip';
import Wait from '../Wait';
import { ApiError } from '../../lib/api';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { Badge, LoadState, NotFoundPanel, card, muted, useLoad } from './parts';
import { personHref } from '../../lib/people-api';
import { GOTSPORT } from '../../lib/mail-routes';
import {
  BLOCKER_HELP, FIELD_LABEL, MERGE_ACTION_TEXT, MERGE_COUNT_LABELS, conflictFields, countRows, decodeChoices, encodeChoices,
  type GsApi, type MergeChoices, type MergeContact, type MergeField, type MergePlan, type MergeProfile,
} from '../../lib/gotsport-api';

const name = (p: MergeProfile) => `${p.first_name} ${p.last_name}`;
const val = (p: MergeProfile, f: MergeField) => (p[f] == null || p[f] === '' ? 'blank' : String(p[f]));

function Part({ title, children }: { title: string; children: ReactNode }) {
  return <div className="grid gap-0.5"><dt className={`text-sm ${muted}`}>{title}</dt><dd className="grid gap-0.5">{children}</dd></div>;
}
const none = <span className={muted}>none</span>;
const contacts = (list: MergeContact[]) => (list.length ? list.map((c) => (
  <span key={c.id} className={c.removed ? `${muted} line-through` : ''}>{c.address}{c.is_primary ? ' (main)' : ''}{c.removed ? ' (removed)' : ''}{c.opted_out.length ? ' (opted out)' : ''}</span>
)) : none);

function Record({ p, label, picked, onPick, disabled }: { p: MergeProfile; label: string; picked: boolean; onPick: () => void; disabled: boolean }) {
  return (
    <section aria-label={`Record ${label}`} className={`${card} ${picked ? 'border-brand ring-2 ring-brand' : ''}`}>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
        <input type="radio" name="keep" checked={picked} onChange={onPick} disabled={disabled} className="h-5 w-5" />
        Keep record {label}
      </label>
      <p className="flex flex-wrap items-center gap-2"><a className="text-lg font-semibold underline" href={personHref(p.id)}>{name(p)}</a><IdChip id={p.id} label={`Person ${label} ID`} />{p.status !== 'active' && <Badge tone="warn">{p.status}</Badge>}</p>
      <dl className="grid gap-2 text-sm">
        <Part title="Gender">{p.gender ?? none}</Part>
        <Part title="Date of birth">{p.birth_date ?? (p.birth_year ? `year ${p.birth_year}` : none)}</Part>
        <Part title="Emails">{contacts(p.emails)}</Part>
        <Part title="Phones">{contacts(p.phones)}</Part>
        <Part title="Postal addresses">{p.addresses.length ? p.addresses.map((a) => <span key={a.id} className={a.removed ? `${muted} line-through` : ''}>{a.text}</span>) : none}</Part>
        <Part title="Roles">{[p.is_player ? 'player' : null, ...new Set(p.teams.map((t) => t.role))].filter(Boolean).join(', ') || none}</Part>
        <Part title="Family links">{p.relationships.length ? p.relationships.map((r) => (
          <span key={r.id}>{r.this_is === 'player' ? 'Parent or guardian: ' : 'Child or player: '}<a className="underline" href={personHref(r.other_id)}>{r.other_name}</a>{r.ended_on ? ` (ended ${r.ended_on})` : ''}</span>)) : none}</Part>
        <Part title="Teams">{p.teams.length ? p.teams.map((t) => <span key={t.id}>{t.team}{t.season ? `, ${t.season}` : ''}: {t.role}{t.ended_on ? ` (ended ${t.ended_on})` : ''}</span>) : none}</Part>
        <Part title="GotSport ids">{p.gotsport_ids.length ? p.gotsport_ids.map((g) => <span key={g.id}>{g.kind} {g.ext_id}</span>) : none}</Part>
        <Part title="Where it came from">{p.imports.length ? p.imports.map((i) => <span key={i.id}>{i.kind} file {i.filename ?? ''}, row {i.row_no}</span>) : <span>{p.source === 'manual' ? 'typed in by hand' : p.source}</span>}</Part>
      </dl>
    </section>
  );
}

export function GotSportMerge({ api, mergeId, onChanged }: { api: GsApi; mergeId: string; onChanged: () => void }) {
  const [, setMerge] = useQueryParam('merge');
  const [keep, setKeep] = useQueryParam('keep');
  const [fix, setFix] = useQueryParam('fix');
  const [step, setStep] = useQueryParam('step');
  const detail = useLoad(() => api.suggestion(mergeId), [api, mergeId]);
  const d = detail.data?.data ?? null;
  const survivor = d && keep && (keep === d.person_a || keep === d.person_b) ? keep : null;
  const choices = decodeChoices(fix);
  const [plan, setPlan] = useState<MergePlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ merge_id: string; survivor: string } | null>(null);
  const [undone, setUndone] = useState(false);
  const planRef = useRef<HTMLElement>(null);
  const doneRef = useRef<HTMLElement>(null);
  const confirming = step === 'confirm' && !!plan;
  useReveal(planRef, confirming ? `${survivor}${fix}` : null);
  useReveal(doneRef, done ? done.merge_id : null);

  const canMerge = !!d && d.can_merge && !!d.a && !!d.b && d.status === 'open';
  useEffect(() => {
    if (!d || !survivor || !canMerge || done) { setPlan(null); return; }
    let live = true;
    setPlanBusy(true); setErr(null);
    api.mergePreview(d.id, survivor, decodeChoices(fix)).then((r) => { if (live) setPlan(r.data); })
      .catch((e) => { if (live) { setPlan(null); setErr(msg(e, 'Could not work out what would move.')); } })
      .finally(() => { if (live) setPlanBusy(false); });
    return () => { live = false; };
  }, [api, d, survivor, fix, canMerge, done]);

  const notFound = detail.error instanceof ApiError && (detail.error.status === 404 || detail.error.status === 400);
  const close = () => { setMerge(null, 'push'); setKeep(null); setFix(null); setStep(null); };
  const setChoice = (f: MergeField, v: 'survivor' | 'other') => { setFix(encodeChoices({ ...choices, [f]: v } as MergeChoices)); setStep(null); };

  async function doMerge() {
    if (!d || !survivor || !plan) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.merge(d.id, survivor, choices, plan.plan_hash);
      setDone({ merge_id: r.data.merge_id, survivor }); setStep(null); onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PLAN_CHANGED') { setErr('The records changed while you looked. Read the new list, then merge.'); setStep(null); }
      else setErr(msg(e, 'The merge did not finish. Nothing was changed.'));
    } finally { setBusy(false); }
  }
  async function undo() {
    if (!done) return;
    setBusy(true); setErr(null);
    try { await api.undoMerge(done.merge_id); setUndone(true); onChanged(); detail.reload(); }
    catch (e) { setErr(msg(e, 'Could not undo this merge.')); }
    finally { setBusy(false); }
  }

  if (notFound) return <NotFoundPanel what="suggestion" id={mergeId} backHref={GOTSPORT} backLabel="Back to GotSport import" />;
  if (!d) return <LoadState busy={detail.busy} error={detail.error} onRetry={detail.reload} message="Loading both records" />;

  if (done) {
    return (
      <section ref={doneRef} aria-label="Merge result" className={card}>
        <h2 className="text-lg font-semibold">{undone ? 'Merge undone' : 'Merged'}</h2>
        <p className="flex flex-wrap items-center gap-2">Merge ID <IdChip id={done.merge_id} label="Merge ID" /></p>
        {err && <Alert>{err}</Alert>}
        <div className="flex flex-wrap gap-2">
          <a className={`${secondary} inline-flex items-center`} href={personHref(done.survivor)}>Open the person you kept</a>
          {!undone && <BusyButton variant="secondary" busy={busy} busyLabel="Undoing…" onClick={undo}>Undo this merge</BusyButton>}
          <button type="button" className={secondary} onClick={close}>Back to the list</button>
        </div>
      </section>
    );
  }

  const a = d.a, b = d.b;
  const sP = survivor === d.person_a ? a : b, oP = survivor === d.person_a ? b : a;
  const conflicts = a && b ? conflictFields(a, b) : [];
  const blockers = [...d.blockers, ...(plan?.blockers ?? [])].filter((x, i, all) => all.findIndex((y) => y.code === x.code) === i);
  const lines = plan?.lines ?? [];

  return (
    <section aria-label="Merge two records" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Merge two records</h2>
        <span className="flex flex-wrap items-center gap-2"><IdChip id={d.id} label="Suggestion ID" /><button type="button" className={secondary} onClick={close}>Close</button></span>
      </div>
      {d.status !== 'open' && <p className="font-medium">This suggestion is already {d.status}.</p>}
      {blockers.length > 0 && <Alert>{blockers.map((x) => BLOCKER_HELP[x.code] ?? x.message).join(' ')}</Alert>}
      {err && <Alert>{err}</Alert>}
      {a && b && step !== 'confirm' && (
        <>
          <p className={`text-sm ${muted}`}>Pick the record to keep. Everything of the other one moves to it, nothing is deleted, and you can undo the merge. Nothing is picked for you.</p>
          <div className="grid gap-3 md:grid-cols-2">
            <Record p={a} label="A" picked={survivor === a.id} onPick={() => { setKeep(a.id); setStep(null); }} disabled={!canMerge} />
            <Record p={b} label="B" picked={survivor === b.id} onPick={() => { setKeep(b.id); setStep(null); }} disabled={!canMerge} />
          </div>
          {canMerge && !survivor && <p className="font-medium">Choose which record to keep.</p>}
          {survivor && sP && oP && conflicts.length > 0 && (
            <fieldset className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <legend className="px-1 font-semibold">These differ. Which value stays?</legend>
              {conflicts.map((f) => (
                <div key={f} role="radiogroup" aria-label={FIELD_LABEL[f]} className="grid gap-1">
                  <span className="text-sm font-medium">{FIELD_LABEL[f]}</span>
                  {(['survivor', 'other'] as const).map((v) => (
                    <label key={v} className="flex min-h-11 cursor-pointer items-center gap-2">
                      <input type="radio" name={`fix-${f}`} className="h-5 w-5" checked={(choices[f] ?? 'survivor') === v} onChange={() => setChoice(f, v)} />
                      {val(v === 'survivor' ? sP : oP, f)} <span className={muted}>({v === 'survivor' ? 'kept record' : 'other record'})</span>
                    </label>
                  ))}
                </div>
              ))}
            </fieldset>
          )}
          {survivor && <p className={`text-sm ${muted}`}>A blank detail on the kept record is filled from the other one. The name that is not kept is saved as a former name.</p>}
          {planBusy && <Wait active message="Working out what would move" usually="A second or two." />}
          {survivor && plan && !planBusy && (
            <div className="flex flex-wrap gap-2">
              <BusyButton busy={false} busyLabel="" disabled={!plan.can_merge} onClick={() => setStep('confirm', 'push')}>Review the merge</BusyButton>
            </div>
          )}
        </>
      )}
      {confirming && plan && sP && oP && (
        <section ref={planRef} aria-label="Confirm the merge" className="grid gap-3 rounded-lg p-2">
          <h3 className="text-base font-semibold">Merge {name(oP)} into {name(sP)}?</h3>
          <p className={`text-sm ${muted}`}>You keep <strong>{name(sP)}</strong>. <strong>{name(oP)}</strong> stays in the database as merged and is hidden from lists. This is exactly what will move:</p>
          <ul className="grid gap-1 text-sm">
            {plan.fields.filter((f) => f.how === 'filled' || f.how === 'chosen_other').map((f) => <li key={f.field}>{FIELD_LABEL[f.field as MergeField]}: {f.how === 'filled' ? 'filled in' : 'changed'} to {String(f.result)}</li>)}
            {plan.fields.filter((f) => f.how === 'conflict_kept' || f.how === 'kept').map((f) => <li key={f.field}>{FIELD_LABEL[f.field as MergeField]}: stays {String(f.survivor)} (the other said {String(f.other)})</li>)}
            {lines.map((l, i) => <li key={`${l.kind}${i}`}>{l.kind}: {l.label} {MERGE_ACTION_TEXT[l.action] ?? l.action}</li>)}
          </ul>
          <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {countRows(plan.counts, MERGE_COUNT_LABELS).map(([l, n]) => <div key={l} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700"><dt className={`text-sm ${muted}`}>{l}</dt><dd className="text-xl font-semibold">{n}</dd></div>)}
          </dl>
          <p className="text-sm">Addresses that opted out stay opted out. Re-importing the same GotSport files will match {name(sP)}, not make {name(oP)} again.</p>
          <div className="flex flex-wrap gap-2">
            <BusyButton busy={busy} busyLabel="Merging…" disabled={!plan.can_merge} onClick={doMerge}>Merge now</BusyButton>
            <BusyButton variant="secondary" busy={false} busyLabel="" disabled={busy} onClick={() => setStep(null, 'push')}>Back</BusyButton>
          </div>
          {busy && <Wait active message="Moving everything over" usually="Usually a few seconds. Keep this page open." />}
        </section>
      )}
    </section>
  );
}
