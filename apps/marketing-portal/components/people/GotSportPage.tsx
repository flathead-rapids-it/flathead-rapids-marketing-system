'use client';

import { useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import DataTable from '../DataTable';
import { useTableState } from '../useTableState';
import { useApi } from '../Shell';
import { API_URL, useAuth } from '../AuthProvider';
import IdChip from '../IdChip';
import Wait from '../Wait';
import { ApiError } from '../../lib/api';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad, when } from './parts';
import { peopleApi, personHref } from '../../lib/people-api';
import { GOTSPORT, IMPORT, SEASONS } from '../../lib/mail-routes';
import { GotSportMerge } from './GotSportMerge';
import { CHANGE_LABELS, INFO_LABELS, KIND_LABEL, ORDER_TEXT, REASON_LABEL, applyUntilDone, countRows, gotsportApi, seasonCounts, yearOnlyCounts, previewUntilDone, uploadGotsport, type GsRun, type GsSuggestion } from '../../lib/gotsport-api';

const MAX_BYTES = 5 * 1024 * 1024;

function Numbers({ rows }: { rows: [string, number][] }) {
  if (!rows.length) return null;
  return (
    <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      {rows.map(([l, n]) => <div key={l} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700"><dt className={`text-sm ${muted}`}>{l}</dt><dd className="text-xl font-semibold">{n}</dd></div>)}
    </dl>
  );
}

function SeasonNumbers({ counts }: { counts: Record<string, number> }) {
  const rows = seasonCounts(counts);
  if (!rows.length) return null;
  const hint = yearOnlyCounts(counts).map(([y, c]) => [`Unknown, but the playing year ending ${y} is known (no Spring or Fall in the name)`, c] as [string, number]);
  return (<><h3 className="font-semibold">Teams by season</h3><Numbers rows={[...rows.map(([n, c]) => [n === 'Unknown' ? 'Unknown (year or term not known)' : n, c] as [string, number]), ...hint]} /></>);
}

const DUP_COLS = ['reason', 'a', 'b', 'id', 'actions'] as const;
const personText = (first: string | null, last: string | null, dob: string | null) => `${last ?? ''}, ${first ?? ''}${dob ? ` (born ${dob})` : ''}`;
/** Possible duplicates as a table: the reason, both people (linked), the suggestion ID, and the two answers. */
export function DuplicatesTable({ rows, busy, onMerge, onDismiss }: { rows: GsSuggestion[]; busy: boolean; onMerge: (id: string) => void; onDismiss: (id: string) => void }) {
  const table = useTableState({ prefix: 'dup', sorts: DUP_COLS, columns: DUP_COLS, dflt: { id: 'reason', desc: false } });
  const columns = useMemo<ColumnDef<GsSuggestion, any>[]>(() => [
    { id: 'reason', header: 'Why it looks like a duplicate', accessorFn: (s) => REASON_LABEL[s.reason] ?? s.reason, cell: ({ row: { original: s } }) => <span className="block min-w-48 font-medium">{REASON_LABEL[s.reason] ?? s.reason}</span> },
    { id: 'a', header: 'Person A', accessorFn: (s) => personText(s.a_first, s.a_last, s.a_dob).toLowerCase(), cell: ({ row: { original: s } }) => <a className="inline-flex min-h-11 items-center underline" href={personHref(s.person_a)}>{personText(s.a_first, s.a_last, s.a_dob)}</a> },
    { id: 'b', header: 'Person B', accessorFn: (s) => personText(s.b_first, s.b_last, s.b_dob).toLowerCase(), cell: ({ row: { original: s } }) => s.person_b ? <a className="inline-flex min-h-11 items-center underline" href={personHref(s.person_b)}>{personText(s.b_first, s.b_last, s.b_dob)}</a> : <span className={muted}>A held row of the file</span> },
    { id: 'id', header: 'Suggestion ID', enableSorting: false, cell: ({ row: { original: s } }) => <IdChip id={s.id} label="Suggestion ID" /> },
    { id: 'actions', header: 'Actions', enableSorting: false, cell: ({ row: { original: s } }) => (
      <span className="flex flex-wrap gap-2">{s.person_b && <button type="button" className={secondary} onClick={() => onMerge(s.id)}>Compare and merge</button>}<button type="button" className={secondary} onClick={() => onDismiss(s.id)}>Not the same person</button></span>) },
  ], [onMerge, onDismiss]);
  return <DataTable label="Possible duplicates" data={rows} columns={columns} getRowId={(s) => s.id} sort={table.sort} onSort={table.setSort} hidden={table.hidden} onHidden={table.setHidden}
    page={table.page} onPage={table.setPage} busy={busy} empty={<p className={muted}>None to review.</p>} />;
}

const HIST_COLS = ['kind', 'file', 'uploaded', 'rows', 'status', 'applied', 'id', 'open'] as const;
/** Earlier imports as a table, newest first. */
export function HistoryTable({ rows, busy, onOpen }: { rows: GsRun[]; busy: boolean; onOpen: (id: string) => void }) {
  const table = useTableState({ prefix: 'hist', sorts: HIST_COLS, columns: HIST_COLS, dflt: { id: 'uploaded', desc: true }, hiddenDefault: ['applied'] });
  const columns = useMemo<ColumnDef<GsRun, any>[]>(() => [
    { id: 'kind', header: 'Type', accessorFn: (r) => r.kind, cell: ({ row: { original: r } }) => <span className="font-medium">{KIND_LABEL[r.kind]}</span> },
    { id: 'file', header: 'File', accessorFn: (r) => (r.filename ?? '').toLowerCase(), cell: ({ row: { original: r } }) => <span className="break-all">{r.filename}<span className={`block text-xs ${muted}`}>file {r.file_sha256.slice(0, 8)}{r.season_mode?.startsWith('infer') ? ' · seasons from team names' : ''}</span></span> },
    { id: 'uploaded', header: 'Uploaded', accessorFn: (r) => r.uploaded_at, cell: ({ row: { original: r } }) => <span className="whitespace-nowrap">{when(r.uploaded_at)}</span> },
    { id: 'rows', header: 'Rows', accessorFn: (r) => r.row_count, cell: ({ row: { original: r } }) => r.row_count },
    { id: 'status', header: 'Status', accessorFn: (r) => r.status, cell: ({ row: { original: r } }) => <Badge tone={r.status === 'applied' ? 'ok' : r.status === 'failed' ? 'bad' : 'plain'}>{r.status}</Badge> },
    { id: 'applied', header: 'Applied', accessorFn: (r) => r.applied_at ?? '', cell: ({ row: { original: r } }) => <span className="whitespace-nowrap">{r.applied_at ? when(r.applied_at) : ''}</span> },
    { id: 'id', header: 'Import ID', enableSorting: false, cell: ({ row: { original: r } }) => <IdChip id={r.id} label="Import ID" /> },
    { id: 'open', header: 'Open', enableSorting: false, cell: ({ row: { original: r } }) => <button type="button" className={secondary} onClick={() => onOpen(r.id)}>Open</button> },
  ], [onOpen]);
  return <DataTable label="Import history" data={rows} columns={columns} getRowId={(r) => r.id} sort={table.sort} onSort={table.setSort} hidden={table.hidden} onHidden={table.setHidden}
    page={table.page} onPage={table.setPage} busy={busy} empty={<p className={muted}>No GotSport imports yet.</p>} />;
}

export default function GotSportPage() {
  const shared = useApi();
  const { getToken } = useAuth();
  const api = useMemo(() => gotsportApi(shared), [shared]);
  const people = useMemo(() => peopleApi(shared), [shared]);
  const [runId, setRunId] = useQueryParam('run');
  const [seasonQ, setSeasonQ] = useQueryParam('season');
  const [termQ, setTermQ] = useQueryParam('term');
  const seasons = useLoad(() => people.seasons(), [people]);
  const past = useLoad(() => api.runs(), [api]);
  const one = useLoad(() => (runId ? api.run(runId) : Promise.resolve(null)), [api, runId]);
  const sug = useLoad(() => api.suggestions(), [api]);
  const merges = useLoad(() => api.merges(), [api]);
  const [mergeId, setMergeId] = useQueryParam('merge');
  const [keepQ] = useQueryParam('keep');
  const [fixQ] = useQueryParam('fix');
  const [stepQ] = useQueryParam('step');
  const [undoing, setUndoing] = useState<string | null>(null);
  const run = one.data?.data ?? null;

  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [calls, setCalls] = useState(0);
  const resultRef = useRef<HTMLDivElement>(null);
  useReveal(resultRef, run?.status === 'applied' ? run.id : null);
  const previewRef = useRef<HTMLElement>(null);
  useReveal(previewRef, run?.status === 'previewed' ? run.id : null);

  const seasonList = seasons.data?.data ?? [];
  // No season chosen = each team goes to the season read from its name. A chosen season is an override for the whole file.
  const seasonId = seasonQ && seasonList.some((s) => s.id === seasonQ) ? seasonQ : '';
  const term = termQ === 'spring' || termQ === 'fall' ? termQ : null;
  const tooBig = !!file && file.size > MAX_BYTES;

  async function runPreview(id: string, restart = false) {
    setBusy('preview'); setErr(null); setCalls(0);
    try {
      if (restart) await api.preview(id, true);
      await previewUntilDone(api, id, (_s, n) => setCalls(n));
    } catch (e) { setErr(msg(e, 'Checking stopped. Press Check again to carry on.')); }
    finally { setBusy(null); one.reload(); past.reload(); }
  }
  async function upload() {
    if (!file || tooBig) return;
    setBusy('upload'); setErr(null);
    try {
      const text = await file.text();
      const r = await uploadGotsport(API_URL, getToken, seasonId || null, file.name, text, fetch, term);
      setFile(null); setRunId(r.id, 'push'); past.reload();
      await runPreview(r.id);
    } catch (e) { setErr(msg(e, 'The file could not be sent.')); setBusy(null); }
  }
  async function apply() {
    if (!run?.preview_hash) return;
    setBusy('apply'); setErr(null); setCalls(0);
    try { await applyUntilDone(api, run.id, run.preview_hash, (_s, n) => setCalls(n)); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'PREVIEW_CHANGED') setErr('The check was run again while you looked at it. Read the new numbers, then apply.');
      else setErr(msg(e, 'Applying stopped. Nothing is lost: press Apply again to carry on.'));
    } finally { setBusy(null); one.reload(); past.reload(); sug.reload(); }
  }
  async function dismiss(id: string) {
    try { await api.dismiss(id); } catch (e) { setErr(msg(e, 'Could not dismiss this.')); }
    sug.reload();
  }

  async function undoMerge(id: string) {
    setUndoing(id); setErr(null);
    try { await api.undoMerge(id); } catch (e) { setErr(msg(e, 'Could not undo this merge.')); }
    finally { setUndoing(null); merges.reload(); sug.reload(); }
  }

  const notFound = one.error instanceof ApiError && (one.error.status === 404 || one.error.status === 400);
  const changeRows = run ? countRows(run.counts, CHANGE_LABELS) : [];
  const infoRows = run ? countRows(run.counts, INFO_LABELS) : [];
  const nothing = !!run && run.changes_total === 0;
  const kindHint = (k: GsRun['kind']) => KIND_LABEL[k];

  return (
    <PeoplePage title="GotSport import" id={runId ?? undefined} idLabel="Import ID" linkParams={{ run: runId, season: seasonQ, term: termQ, merge: mergeId, keep: keepQ, fix: fixQ, step: stepQ }}
      actions={<a href={IMPORT} className={`${secondary} inline-flex items-center`}>Other CSV import</a>}>
      <section aria-label="Upload a GotSport file" className={card}>
        <h2 className="text-lg font-semibold">1. Choose a GotSport export</h2>
        <p className={`text-sm ${muted}`}>{ORDER_TEXT} The file type is found from its columns, whatever the file is called. Health details, insurance and emergency contacts are never read. Uploading and checking change nothing.</p>
        <Labeled label="Season of the teams">
          <select className={field} value={seasonId} onChange={(e) => setSeasonQ(e.target.value || null)}>
            <option value="">Read each team's season from its name (recommended)</option>
            {seasonList.map((s) => <option key={s.id} value={s.id}>Put every team in {s.name}</option>)}
          </select>
        </Labeled>
        {!seasonId && (
          <Labeled label="When a team's name does not say Spring or Fall">
            <select className={field} value={term ?? ''} onChange={(e) => setTermQ(e.target.value || null)}>
              <option value="">Put it in Unknown (recommended)</option>
              <option value="spring">Assume Spring</option>
              <option value="fall">Assume Fall</option>
            </select>
          </Labeled>
        )}
        <p className={`text-sm ${muted}`}>A season is a year and a term: 2027 Spring, 2026 Fall. A team name like B2014AC with age group U13 means born 2014, so the playing year that ends in 2027 (2014 + 13). Fall 2026 and Spring 2027 share that age group and GotSport does not say which one, so a team goes to Unknown unless its name says Spring or Fall or you choose a term above. Nothing is guessed. Missing seasons are made when you apply. <a className="underline" href={SEASONS}>Seasons</a></p>
        <Labeled label="GotSport CSV file"><input type="file" accept=".csv,text/csv" className={`${field} py-2`} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(null); }} /></Labeled>
        {tooBig && <p role="alert" className="text-sm text-red-700 dark:text-red-300">This file is over 5 MB.</p>}
        <BusyButton busy={busy === 'upload'} busyLabel="Sending the file…" disabled={!file || tooBig || !!busy} onClick={upload} className="justify-self-start">Upload and check</BusyButton>
      </section>

      {err && <Alert>{err}</Alert>}
      {busy === 'preview' && <Wait active message="Checking every row against what is already in the database" usually="Big files take a minute or two. Keep this page open." />}

      {runId && notFound && <NotFoundPanel what="import" id={runId} backHref={GOTSPORT} backLabel="Back to GotSport import" />}
      {runId && !notFound && (
        <>
          <LoadState busy={one.busy && !run} error={one.error} onRetry={one.reload} message="Loading the import" />
          {run && (
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{kindHint(run.kind)}: {run.filename}</span>
              <Badge tone={run.status === 'applied' ? 'ok' : run.status === 'failed' ? 'bad' : 'plain'}>{run.status}</Badge>
              <span className={muted}>{run.row_count} people or teams from {run.file_notes.lines ?? run.row_count} lines, uploaded {when(run.uploaded_at)}</span>
              <button type="button" className={secondary} onClick={() => setRunId(null, 'push')}>Close</button>
            </p>
          )}
          {run?.file_notes.same_file_applied_in_run && <p className="text-sm font-medium text-amber-800 dark:text-amber-200">This exact file was already imported (import {run.file_notes.same_file_applied_in_run.slice(-8)}). Applying it again changes nothing.</p>}
          {run?.last_error && <Alert>{run.last_error}</Alert>}

          {run && (run.status === 'previewed' || run.status === 'uploaded' || run.status === 'previewing') && (
            <section ref={previewRef} aria-label="What would happen" className={card}>
              <h2 className="text-lg font-semibold">2. What would happen</h2>
              {run.status !== 'previewed' && !busy && <BusyButton busy={false} busyLabel="" onClick={() => runPreview(run.id)} className="justify-self-start">Check this file</BusyButton>}
              {run.status === 'previewed' && (
                <>
                  <Numbers rows={changeRows} />
                  {nothing && <p className="font-medium">Nothing would change: this file is already in.</p>}
                  <Numbers rows={infoRows} />
                  <SeasonNumbers counts={run.counts} />
                  <p className={`text-sm ${muted}`}>{run.rows_processed} rows checked. {run.file_notes.lines_joined ? `${run.file_notes.lines_joined} lines were the same person as an earlier line and were joined. ` : ''}Look-alikes are only listed below, never merged.</p>
                  <h3 className="font-semibold">Rows with a problem or a note ({run.problems.length})</h3>
                  <ProblemList problems={run.problems} />
                  <div className="flex flex-wrap gap-2">
                    <BusyButton busy={busy === 'apply'} busyLabel="Importing…" disabled={!!busy || nothing} onClick={apply}>Apply this import</BusyButton>
                    <BusyButton variant="secondary" busy={false} busyLabel="" disabled={!!busy} onClick={() => runPreview(run.id, true)}>Check again</BusyButton>
                  </div>
                  {busy === 'apply' && <Wait active message="Adding people, teams and links" usually={`Working, call ${calls}. Keep this page open.`} />}
                </>
              )}
            </section>
          )}

          <div ref={resultRef}>
            {run?.status === 'applied' && (
              <section aria-label="Result" className={card}>
                <h2 className="text-lg font-semibold">Done {run.applied_at ? when(run.applied_at) : ''}</h2>
                <Numbers rows={countRows(run.counts, CHANGE_LABELS)} />
                {run.changes_total === 0 && <p className="font-medium">Nothing changed.</p>}
                <Numbers rows={countRows(run.counts, INFO_LABELS)} />
                <SeasonNumbers counts={run.counts} />
                <ProblemList problems={run.problems} />
              </section>
            )}
          </div>
        </>
      )}

      {mergeId && <GotSportMerge api={api} mergeId={mergeId} onChanged={() => { sug.reload(); merges.reload(); }} />}

      <section aria-label="Possible duplicates" className={card}>
        <h2 className="text-lg font-semibold">Possible duplicates ({sug.data?.data.length ?? 0})</h2>
        <p className={`text-sm ${muted}`}>The import never merges people. Open both, then merge them or keep them apart.</p>
        <LoadState busy={sug.busy} error={sug.error} onRetry={sug.reload} message="Loading possible duplicates" />
        {!sug.error && (sug.data || !sug.busy) && <DuplicatesTable rows={sug.data?.data ?? []} busy={sug.busy} onMerge={(id) => setMergeId(id, 'push')} onDismiss={dismiss} />}
      </section>

      <section aria-label="Recent merges" className={card}>
        <h2 className="text-lg font-semibold">Recent merges</h2>
        <LoadState busy={merges.busy} error={merges.error} onRetry={merges.reload} message="Loading merges" />
        {!merges.busy && !merges.error && ((merges.data?.data ?? []).length === 0 ? <p className={muted}>No merges yet.</p> : (
          <ul className="grid gap-2">{(merges.data?.data ?? []).map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <div className="grid gap-1">
                <span className="font-medium">{m.loser_first} {m.loser_last} into <a className="underline" href={personHref(m.survivor_id)}>{m.survivor_first} {m.survivor_last}</a></span>
                <span className={`text-sm ${muted}`}>{when(m.merged_at)} · <Badge tone={m.status === 'merged' ? 'ok' : 'plain'}>{m.status === 'merged' ? 'merged' : 'undone'}</Badge></span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <IdChip id={m.id} label="Merge ID" />
                {m.status === 'merged' && <BusyButton variant="secondary" busy={undoing === m.id} busyLabel="Undoing…" disabled={!!undoing} onClick={() => undoMerge(m.id)}>Undo</BusyButton>}
              </div>
            </li>))}</ul>
        ))}
      </section>

      <section aria-label="Import history" className={card}>
        <h2 className="text-lg font-semibold">Import history</h2>
        <LoadState busy={past.busy} error={past.error} onRetry={past.reload} message="Loading earlier imports" />
        {!past.error && (past.data || !past.busy) && <HistoryTable rows={past.data?.data ?? []} busy={past.busy} onOpen={(id) => setRunId(id, 'push')} />}
      </section>
    </PeoplePage>
  );
}

function ProblemList({ problems }: { problems: { row_no: number; label: string | null; outcome: string | null; error: string | null; issues: { code: string; message: string }[] }[] }) {
  if (!problems.length) return <p className={muted}>No row has a problem.</p>;
  return (
    <ul className="grid max-h-96 gap-1 overflow-auto text-sm">
      {problems.map((r) => (
        <li key={r.row_no} className="rounded-md border border-neutral-300 p-2 dark:border-neutral-700">
          <span className="font-medium">Row {r.row_no}{r.label ? `, ${r.label}` : ''}{r.outcome === 'held' ? ' (held, not applied)' : r.outcome === 'error' ? ' (skipped)' : ''}</span>
          {r.error && <div className="text-red-800 dark:text-red-300">{r.error}</div>}
          {r.issues.map((e, i) => <div key={`${e.code}${i}`} className={r.outcome === 'error' ? 'text-red-800 dark:text-red-300' : muted}>{e.message}</div>)}
        </li>
      ))}
    </ul>
  );
}
