'use client';

import { useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { API_URL, useAuth } from '../AuthProvider';
import IdChip from '../IdChip';
import Wait from '../Wait';
import { ApiError } from '../../lib/api';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad, when } from './parts';
import { applyProgress, applyUntilDone, countLines, fetchProblems, peopleApi, uploadCsv, type ApplyStep, type Decision, type ImportPreview } from '../../lib/people-api';

export const MAX_BYTES = 5 * 1024 * 1024;

export function Counts({ counts }: { counts: Record<string, number> | null | undefined }) {
  const lines = countLines(counts);
  if (!lines.length) return null;
  return (
    <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      {lines.map(([l, n]) => <div key={l} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700"><dt className={`text-sm ${muted}`}>{l}</dt><dd className="text-xl font-semibold">{n}</dd></div>)}
    </dl>
  );
}

/** One possible duplicate: the person picks "same as ..." for each match, "new person", or "skip this row". */
export function DuplicateCard({ d, choice, onChoose }: { d: ImportPreview['possible_duplicates'][number]; choice: string; onChoose: (v: string) => void }) {
  const name = `dup-${d.row_no}`;
  const opts = [
    ...d.candidates.map((c, i) => ({ v: c.kind === 'existing' ? `merge:${c.person_id}` : `row:${c.row_no}`, l: `Same person as ${c.name}${c.birth_year ? ` (born ${c.birth_year})` : ''}${c.kind === 'row' ? ` (row ${c.row_no} of this file)` : ''}`, why: c.reason === 'same_address' ? 'same email address' : 'same name', key: i })),
    { v: 'new', l: 'A new person', why: '', key: -1 }, { v: 'clear', l: 'Skip this row', why: '', key: -2 },
  ];
  return (
    <fieldset className="grid gap-1 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <legend className="px-1 font-semibold">Row {d.row_no}: {d.name}</legend>
      {opts.map((o) => (
        <label key={o.key} className="flex min-h-11 items-center gap-2"><input type="radio" className="size-5" name={name} checked={choice === o.v} onChange={() => onChoose(o.v)} /><span>{o.l}{o.why && <span className={muted}> ({o.why})</span>}</span></label>
      ))}
    </fieldset>
  );
}

/** Turns the radio values into API decisions. Only rows with a choice are sent. */
export function decisionsFrom(choices: Record<number, string>): Decision[] {
  return Object.entries(choices).map(([row, v]) => {
    const row_no = Number(row);
    if (v === 'new') return { row_no, action: 'new' as const };
    if (v === 'clear') return { row_no, action: 'clear' as const };
    if (v.startsWith('row:')) return { row_no, action: 'merge' as const, merge_row: Number(v.slice(4)) };
    return { row_no, action: 'merge' as const, person_id: v.slice(6) };
  });
}

export function IssueList({ rows }: { rows: ImportPreview['rows'] }) {
  if (!rows.length) return <p className={muted}>No row has a problem.</p>;
  return (
    <ul className="grid gap-1 text-sm">
      {rows.map((r) => (
        <li key={r.row_no} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700">
          <span className="font-medium">Row {r.row_no}{r.name ? `, ${r.name}` : ''}</span>
          {r.errors.map((e) => <div key={e.code} className="text-red-800 dark:text-red-300">Error: {e.message}</div>)}
          {r.warnings.map((e) => <div key={e.code} className={muted}>Note: {e.message}</div>)}
        </li>
      ))}
    </ul>
  );
}

export default function ImportPage() {
  const shared = useApi();
  const { getToken } = useAuth();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [importId, setImportId] = useQueryParam('import');
  const past = useLoad(() => api.imports(), [api]);
  const one = useLoad(() => (importId ? api.importOne(importId) : Promise.resolve(null)), [api, importId]);
  const prev = useLoad(() => (importId ? api.importPreview(importId) : Promise.resolve(null)), [api, importId]);
  const [local, setLocal] = useState<ImportPreview | null>(null);
  const preview = local && local.import_id === importId ? local : prev.data?.data ?? null;
  const imp = one.data?.data ?? null;

  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [skipErrors, setSkipErrors] = useState(false);
  const [step, setStep] = useState<ApplyStep | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);
  useReveal(resultRef, step?.done);
  const dupRef = useRef<HTMLDivElement>(null);
  useReveal(dupRef, preview?.possible_duplicates.length === 0 ? null : preview?.plan_hash);

  const tooBig = !!file && file.size > MAX_BYTES;
  async function upload() {
    if (!file || tooBig) return;
    setBusy('upload'); setErr(null);
    try {
      const text = await file.text();
      const r = await uploadCsv(API_URL, getToken, file.name, text);
      setLocal(r.preview); setStep(null); setChoices({}); setFile(null);
      setImportId(r.data.id, 'push'); past.reload();
    } catch (e) { setErr(msg(e, 'The file could not be sent.')); } finally { setBusy(null); }
  }
  async function resolve() {
    if (!importId) return;
    setBusy('resolve'); setErr(null);
    try { const r = await api.resolve(importId, decisionsFrom(choices)); setLocal(r.data); setChoices({}); }
    catch (e) { setErr(msg(e, 'Could not save these choices.')); } finally { setBusy(null); }
  }
  async function apply() {
    if (!importId || !preview) return;
    setBusy('apply'); setErr(null); setStep(null);
    try { await applyUntilDone(api, importId, preview.plan_hash, skipErrors, (s) => setStep(s)); one.reload(); }
    catch (e) {
      // 409 PLAN_CHANGED: the plan moved since this screen loaded. Show the new one and ask again.
      if (e instanceof ApiError && e.code === 'PLAN_CHANGED') { prev.reload(); setLocal(null); setErr('The file plan changed while you looked at it. Check the new numbers, then apply again.'); }
      else setErr(msg(e, 'Applying stopped. Nothing is lost: press Apply again to continue.'));
      one.reload();
    } finally { setBusy(null); }
  }
  async function undo() {
    if (!importId) return;
    setBusy('undo'); setErr(null); setConfirmUndo(false);
    try { for (let i = 0; i < 100; i++) { const r = await api.undo(importId); if (r.data.done) break; } one.reload(); }
    catch (e) { setErr(msg(e, 'Undo stopped. Press Undo again to continue.')); one.reload(); } finally { setBusy(null); }
  }
  async function problems() {
    if (!importId) return;
    setBusy('problems'); setErr(null);
    try {
      const blob = await fetchProblems(API_URL, getToken, importId);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `import-${importId.slice(-8)}-problems.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { setErr(msg(e, 'Could not get the problems file.')); } finally { setBusy(null); }
  }

  const notFound = one.error instanceof ApiError && !!one.error.code && (one.error.status === 404 || one.error.status === 400);
  const status = imp?.status ?? preview?.status;
  const open = !!importId;
  const picked = Object.keys(choices).length;
  const dups = preview?.possible_duplicates ?? [];
  const errorRows = preview?.counts?.rows_error ?? 0;
  const canApply = !!preview && preview.can_apply && status === 'previewed' && (errorRows === 0 || skipErrors);
  const progress = step ? applyProgress(step) : null;

  return (
    <PeoplePage title="Import people" id={importId ?? undefined} idLabel="Import ID" linkParams={{ import: importId }} actions={<a href="/people/" className={`${secondary} inline-flex items-center`}>All people</a>}>
      <section aria-label="Upload a file" className={card}>
        <h2 className="text-lg font-semibold">1. Choose a CSV file</h2>
        <p className={`text-sm ${muted}`}>Up to 5 MB and 5,000 rows. Uploading changes nothing: you see what would happen first.</p>
        <Labeled label="CSV file"><input type="file" accept=".csv,text/csv" className={`${field} py-2`} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(null); }} /></Labeled>
        {tooBig && <p role="alert" className="text-sm text-red-700 dark:text-red-300">This file is over 5 MB. Split it in two.</p>}
        <BusyButton busy={busy === 'upload'} busyLabel="Checking the file…" disabled={!file || tooBig} onClick={upload} className="justify-self-start">Upload and check</BusyButton>
        {busy === 'upload' && <Wait active message="Reading your file and checking every row" usually="Usually under 10 seconds." />}
      </section>

      {err && <Alert>{err}</Alert>}

      {!open && (
        <section aria-label="Earlier imports" className={card}>
          <h2 className="text-lg font-semibold">Earlier imports</h2>
          <LoadState busy={past.busy} error={past.error} onRetry={past.reload} message="Loading earlier imports" />
          {!past.busy && !past.error && ((past.data?.data ?? []).length === 0 ? <p className={muted}>No imports yet.</p> : (
            <ul className="grid gap-2">{(past.data?.data ?? []).map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <div className="grid gap-1"><span className="font-medium">{i.filename}</span><span className={`text-sm ${muted}`}>{when(i.uploaded_at)} · {i.row_count} rows · {i.status}</span></div>
                <div className="flex flex-wrap items-center gap-2"><IdChip id={i.id} label="Import ID" /><button type="button" className={secondary} onClick={() => setImportId(i.id, 'push')}>Open</button></div>
              </li>))}</ul>
          ))}
        </section>
      )}

      {open && notFound && importId && <NotFoundPanel what="import" id={importId} backHref="/people/import/" backLabel="Back to Import" />}
      {open && !notFound && (
        <>
          <LoadState busy={(one.busy || prev.busy) && !preview} error={prev.error && !preview ? prev.error : one.error} onRetry={() => { one.reload(); prev.reload(); }} message="Loading the import" />
          {imp && <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{imp.filename}</span><Badge tone={imp.status === 'applied' ? 'ok' : imp.status === 'failed' ? 'bad' : 'plain'}>{imp.status}</Badge><span className={muted}>{imp.row_count} rows, uploaded {when(imp.uploaded_at)}</span><button type="button" className={secondary} onClick={() => { setImportId(null, 'push'); setLocal(null); }}>Close</button></p>}
          {imp?.last_error && <Alert>{imp.last_error}</Alert>}

          {preview && status === 'previewed' && (
            <section aria-label="What would happen" className={card}>
              <h2 className="text-lg font-semibold">2. What would happen</h2>
              <Counts counts={preview.counts} />
              {preview.blockers.length > 0 && <ul className="text-sm font-medium text-amber-800 dark:text-amber-200">{preview.blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
              {preview.not_checked.length > 0 && <p className={`text-sm ${muted}`}>Not checked yet: {preview.not_checked.join('; ')}.</p>}
              {preview.players_without_address.length > 0 && <p className="text-sm">{preview.players_without_address.length} players have no address in this file: {preview.players_without_address.slice(0, 5).map((p) => p.name).join(', ')}{preview.players_without_address.length > 5 ? ', …' : ''}. They get no mail until one is added.</p>}
              <h3 className="font-semibold">Rows with a problem or a note ({preview.rows_with_issues})</h3>
              <IssueList rows={preview.rows} />
              {preview.rows_with_issues > 0 && <BusyButton variant="secondary" busy={busy === 'problems'} busyLabel="Preparing…" onClick={problems} className="justify-self-start">Download problems as CSV</BusyButton>}
            </section>
          )}

          {dups.length > 0 && status === 'previewed' && (
            <section ref={dupRef} aria-label="Possible duplicates" className={card}>
              <h2 className="text-lg font-semibold">Is this the same person?</h2>
              <p className={`text-sm ${muted}`}>Choose for each row. Apply stays off until every row has an answer.</p>
              {dups.map((d) => <DuplicateCard key={d.row_no} d={d} choice={choices[d.row_no] ?? ''} onChoose={(v) => setChoices({ ...choices, [d.row_no]: v })} />)}
              <BusyButton busy={busy === 'resolve'} busyLabel="Saving choices…" disabled={picked === 0} onClick={resolve} className="justify-self-start">Save my choices ({picked})</BusyButton>
            </section>
          )}

          {preview && status === 'previewed' && (
            <section aria-label="Apply" className={card}>
              <h2 className="text-lg font-semibold">3. Apply</h2>
              {errorRows > 0 && <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={skipErrors} onChange={(e) => setSkipErrors(e.target.checked)} />Skip the {errorRows} rows with errors and import the rest</label>}
              <BusyButton busy={busy === 'apply'} busyLabel="Importing…" disabled={!canApply} onClick={apply} className="justify-self-start">Apply this import</BusyButton>
              {busy === 'apply' && <Wait active message="Adding people and links to the database" usually="Big files take a few minutes. Keep this page open." progress={progress} />}
            </section>
          )}

          <div ref={resultRef}>
            {(status === 'applied' || step?.done) && imp && (
              <section aria-label="Result" className={card}>
                <h2 className="text-lg font-semibold">Done</h2>
                <Counts counts={imp.applied_counts} />
                {step?.matches_preview === false && <p className="text-sm font-medium text-amber-800 dark:text-amber-200">The result differs from the preview. Check the numbers above.</p>}
                {imp.status === 'applied' && !confirmUndo && <button type="button" className={`${secondary} justify-self-start`} onClick={() => setConfirmUndo(true)}>Undo this import</button>}
                {confirmUndo && (
                  <div role="alertdialog" aria-label="Undo import" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
                    <p className="font-semibold">Undo this import? The people it made are archived and its links end. Nothing is deleted.</p>
                    <div className="flex flex-wrap gap-2"><BusyButton variant="danger" busy={busy === 'undo'} busyLabel="Undoing…" onClick={undo}>Yes, undo it</BusyButton><button type="button" className={secondary} onClick={() => setConfirmUndo(false)}>Cancel</button></div>
                  </div>
                )}
              </section>
            )}
            {busy === 'undo' && <Wait active message="Undoing the import" usually="Keep this page open." />}
            {imp?.status === 'undone' && <p role="status" className={card}>This import was undone on {when(imp.undone_at)}.</p>}
          </div>
        </>
      )}
    </PeoplePage>
  );
}
