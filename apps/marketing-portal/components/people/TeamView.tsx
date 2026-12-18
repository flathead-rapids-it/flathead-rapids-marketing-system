'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import DataTable from '../DataTable';
import { useTableState } from '../useTableState';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { ApiError } from '../../lib/api';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad } from './parts';
import PersonPicker from './PersonPicker';
import { useNames } from './PersonTabs';
import { ROLE_LABEL, peopleApi, personHref, skipText, type CopyResult, type RosterRow, type Team } from '../../lib/people-api';

/** Result of "copy roster from last season". A check first (dry run) lists who would be copied and who is skipped, with a reason. */
export function CopySummary({ result, names }: { result: CopyResult; names: Record<string, string> }) {
  return (
    <div className={`${card} bg-neutral-50 dark:bg-neutral-900`} role="status">
      <h3 className="font-semibold">{result.dry_run ? 'Check: nothing was changed yet' : 'Roster copied'}</h3>
      <p>{result.data.length} {result.data.length === 1 ? 'person' : 'people'} {result.dry_run ? 'would be copied' : 'copied'}, {result.skipped.length} skipped. People who were on the old team on {result.as_of} start here on {result.started_on}.</p>
      {result.skipped.length > 0 && (
        <ul className="grid gap-1 text-sm">
          {result.skipped.map((s, i) => (
            <li key={`${s.person_id}-${s.role}-${i}`}><a className="underline" href={personHref(s.person_id)}>{names[s.person_id] ?? s.person_id}</a> ({ROLE_LABEL[s.role] ?? s.role}): {skipText(s.reason)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

type TeamStatus = Team['status'];

const ROSTER_COLS = ['person', 'role', 'from', 'to', 'note', 'id', 'end'] as const;
/** The roster as a table (everyone who was on the team, with dates). Sorts and pages its own rows. */
export function RosterRows({ rows, onEnd, busyId }: { rows: RosterRow[]; onEnd: (r: RosterRow) => void; busyId: string | null }) {
  const table = useTableState({ prefix: 'r', sorts: ROSTER_COLS, columns: ROSTER_COLS, dflt: { id: 'person', desc: false } });
  const columns = useMemo<ColumnDef<RosterRow, any>[]>(() => [
    { id: 'person', header: 'Person', accessorFn: (r) => `${r.last_name ?? ''} ${r.first_name ?? ''}`.toLowerCase(), cell: ({ row: { original: r } }) => <a href={personHref(r.person_id)} className="inline-flex min-h-11 items-center whitespace-nowrap font-medium underline underline-offset-2">{r.last_name}, {r.first_name}</a> },
    { id: 'role', header: 'Role', accessorFn: (r) => r.role, cell: ({ row: { original: r } }) => <Badge tone="plain">{ROLE_LABEL[r.role] ?? r.role}</Badge> },
    { id: 'from', header: 'From', accessorFn: (r) => r.started_on, cell: ({ row: { original: r } }) => <span className="whitespace-nowrap">{r.started_on}</span> },
    { id: 'to', header: 'To', accessorFn: (r) => r.ended_on ?? '9999', cell: ({ row: { original: r } }) => <span className="whitespace-nowrap">{r.ended_on ?? 'now'}</span> },
    { id: 'note', header: 'Note', accessorFn: (r) => r.note ?? '', cell: ({ row: { original: r } }) => r.note ?? <span className={muted}>None</span> },
    { id: 'id', header: 'Person ID', enableSorting: false, cell: ({ row: { original: r } }) => <IdChip id={r.person_id} label="Person ID" /> },
    { id: 'end', header: 'Action', enableSorting: false, cell: ({ row: { original: r } }) => (!r.ended_on ? <BusyButton variant="secondary" busy={busyId === r.id} busyLabel="Ending…" onClick={() => onEnd(r)}>End today</BusyButton> : null) },
  ], [busyId, onEnd]);
  return <DataTable label="Roster" data={rows} columns={columns} getRowId={(r) => r.id} rowHref={(r) => personHref(r.person_id)} sort={table.sort} onSort={table.setSort} hidden={table.hidden} onHidden={table.setHidden}
    page={table.page} onPage={table.setPage} empty={<p className={muted}>Nobody on the roster for this view.</p>} />;
}

export default function TeamView() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [id, , ready] = useQueryParam('id');
  const [on, setOn] = useQueryParam('on');
  const [allParam, setAll] = useQueryParam('all');
  const all = allParam === '1';
  const team = useLoad(() => (id ? api.team(id) : Promise.resolve(null)), [api, id]);
  const roster = useLoad(() => (id ? api.teamRoster(id, { on, all }) : Promise.resolve({ data: [] as RosterRow[] })), [api, id, on, all]);
  const seasons = useLoad(() => api.seasons(), [api]);
  const teams = useLoad(() => api.teams({ status: null }), [api]);
  const [patched, setPatched] = useState<Team | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const loaded = team.data?.data ?? null;
  useEffect(() => { setPatched(null); }, [loaded]); // a fresh read replaces the quick answer
  const t = patched && patched.id === id ? patched : loaded;
  const rows = roster.data?.data ?? [];
  const season = seasons.data?.data.find((s) => s.id === t?.season_id);

  const [role, setRole] = useState('player');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [copy, setCopy] = useState<CopyResult | null>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  useReveal(copyRef, copy);
  const others = (teams.data?.data ?? []).filter((x) => x.season_id !== t?.season_id);
  const fromId = from || t?.carried_from_team_id || '';
  const names = useNames(api, copy?.skipped.map((s) => s.person_id) ?? []);

  async function add(personId: string) {
    if (!id) return;
    setBusy('add'); setErr(null);
    try { await api.addToRoster(id, { person_id: personId, role }); pushToast({ text: 'Added to the roster.' }); roster.reload(); }
    catch (e) { setErr(msg(e, 'Could not add this person.')); } finally { setBusy(null); }
  }
  async function end(r: RosterRow) {
    setBusy(r.id); setErr(null);
    try { await api.endRoster(r.id); roster.reload(); } catch (e) { setErr(msg(e, 'Could not end this row.')); } finally { setBusy(null); }
  }
  async function doCopy(dry: boolean) {
    if (!id || !fromId) return;
    setBusy(dry ? 'check' : 'copy'); setErr(null);
    try { const r = await api.copyRoster(id, { from_team_id: fromId, dry_run: dry }); setCopy(r); if (!dry) roster.reload(); }
    catch (e) { setErr(msg(e, 'Could not copy the roster.')); } finally { setBusy(null); }
  }
  /** Soft archive: the team and its roster stay as history, the team leaves the default list. Same call for Unarchive. */
  async function setStatus(next: TeamStatus) {
    if (!t) return;
    setBusy('archive'); setErr(null); setDone(null);
    try {
      const r = await api.updateTeam(t.id, { status: next });
      setPatched(r.data); // show the answer at once, then re-read the page
      const text = next === 'archived' ? `${r.data.name} is archived. It is hidden from the team list, and its roster is kept.` : `${r.data.name} is active again.`;
      setDone(text);
      pushToast({ text, reverse: { label: next === 'archived' ? 'Unarchive' : 'Archive again', onReverse: () => { void setStatus(next === 'archived' ? 'active' : 'archived'); } } });
      team.reload();
    } catch (e) { setErr(msg(e, next === 'archived' ? 'Could not archive this team.' : 'Could not unarchive this team.')); } finally { setBusy(null); }
  }

  const notFound = team.error instanceof ApiError && !!team.error.code && (team.error.status === 404 || team.error.status === 400);
  const missing = ready && !id;
  const body = () => {
    if (missing) return <NotFoundPanel what="team" id="(none in the address)" backHref="/people/teams/" backLabel="Back to Teams" />;
    if (notFound && id) return <NotFoundPanel what="team" id={id} backHref="/people/teams/" backLabel="Back to Teams" />;
    if (!t) return <LoadState busy={team.busy || !ready} error={team.error} onRetry={team.reload} message="Loading this team" />;
    return (
      <>
        <div className="flex flex-wrap items-center gap-2">
          {t.age_group && <Badge tone="plain">{t.age_group}</Badge>}
          <span className={muted}>{season?.name ?? 'Season'}</span>
          {t.status === 'archived' && <Badge tone="warn">Archived</Badge>}
          <BusyButton variant="secondary" busy={busy === 'archive'} busyLabel={t.status === 'archived' ? 'Unarchiving…' : 'Archiving…'} onClick={() => { void setStatus(t.status === 'archived' ? 'active' : 'archived'); }}>{t.status === 'archived' ? 'Unarchive team' : 'Archive team'}</BusyButton>
        </div>
        {err && <Alert>{err}</Alert>}
        {done && !err && <p role="status" className="text-sm font-medium">{done}</p>}
        <section aria-label="Roster" className={card}>
          <h2 className="text-lg font-semibold">Roster</h2>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <Labeled label="Who was on the team on"><input type="date" className={field} value={on ?? ''} disabled={all} onChange={(e) => setOn(e.target.value || null)} /></Labeled>
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-5" checked={all} onChange={(e) => setAll(e.target.checked ? '1' : null)} />Every row ever</label>
          </div>
          <LoadState busy={roster.busy} error={roster.error} onRetry={roster.reload} message="Loading the roster" />
          {!roster.busy && !roster.error && <RosterRows rows={rows} onEnd={end} busyId={busy} />}
        </section>
        <section aria-label="Add to roster" className={card}>
          <h2 className="text-lg font-semibold">Add someone</h2>
          <Labeled label="Role"><select className={field} value={role} onChange={(e) => setRole(e.target.value)}>{Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
          <PersonPicker label="Find the person" playersOnly={role === 'player'} onPick={(p) => { void add(p.id); }} />
          {busy === 'add' && <p role="status" className={`text-sm ${muted}`}>Adding…</p>}
        </section>
        <section aria-label="Copy roster" className={card}>
          <h2 className="text-lg font-semibold">Copy the roster from a team in another season</h2>
          {others.length === 0 ? <p className={muted}>There is no team in another season to copy from.</p> : (
            <>
              <Labeled label="Copy from"><select className={field} value={fromId} onChange={(e) => { setFrom(e.target.value); setCopy(null); }}><option value="">Choose a team</option>{others.map((o) => <option key={o.id} value={o.id}>{o.name}{seasons.data?.data.find((s) => s.id === o.season_id) ? ` (${seasons.data.data.find((s) => s.id === o.season_id)!.name})` : ''}</option>)}</select></Labeled>
              <p className={`text-sm ${muted}`}>Old rows stay as they are. Everyone who was on the old team on its last day gets a new row here.</p>
              <div className="flex flex-wrap gap-2">
                <BusyButton variant="secondary" busy={busy === 'check'} busyLabel="Checking…" disabled={!fromId} onClick={() => doCopy(true)}>Check first</BusyButton>
                <BusyButton busy={busy === 'copy'} busyLabel="Copying…" disabled={!fromId || !copy?.dry_run} onClick={() => doCopy(false)}>Copy roster</BusyButton>
              </div>
              <div ref={copyRef}>{copy && <CopySummary result={copy} names={names} />}</div>
            </>
          )}
        </section>
      </>
    );
  };
  return (
    <PeoplePage title={t ? t.name : 'Team'} id={id ?? undefined} idLabel="Team ID" linkParams={{ id, on: all ? null : on, all: all ? '1' : null }} actions={<a href="/people/teams/" className={`${secondary} inline-flex items-center`}>All teams</a>}>
      {body()}
    </PeoplePage>
  );
}
