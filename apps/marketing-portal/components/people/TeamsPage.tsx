'use client';

import { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import DataTable from '../DataTable';
import { useTableState } from '../useTableState';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad } from './parts';
import { peopleApi, teamHref, type Season, type Team } from '../../lib/people-api';

const TEAM_COLS = ['name', 'age', 'season', 'status', 'id'] as const;
/** The teams as a table. Sorts and pages its own rows (a club has dozens of teams, not thousands). */
export function TeamRows({ teams, seasons }: { teams: Team[]; seasons: Season[] }) {
  const season = (id: string) => seasons.find((s) => s.id === id)?.name ?? 'Unknown season';
  const table = useTableState({ prefix: 't', sorts: TEAM_COLS, columns: TEAM_COLS, dflt: { id: 'name', desc: false } });
  const columns = useMemo<ColumnDef<Team, any>[]>(() => [
    { id: 'name', header: 'Team', accessorFn: (t) => t.name.toLowerCase(), cell: ({ row: { original: t } }) => <a href={teamHref(t.id)} className="inline-flex min-h-11 items-center whitespace-nowrap font-medium underline underline-offset-2">{t.name}</a> },
    { id: 'age', header: 'Age group', accessorFn: (t) => t.age_group ?? '', cell: ({ row: { original: t } }) => t.age_group ? <Badge tone="plain">{t.age_group}</Badge> : <span className={muted}>None</span> },
    { id: 'season', header: 'Season', accessorFn: (t) => season(t.season_id), cell: ({ row: { original: t } }) => <span className="whitespace-nowrap">{season(t.season_id)}</span> },
    { id: 'status', header: 'Status', accessorFn: (t) => t.status, cell: ({ row: { original: t } }) => <Badge tone={t.status === 'archived' ? 'warn' : 'ok'}>{t.status === 'archived' ? 'Archived' : 'Active'}</Badge> },
    { id: 'id', header: 'Team ID', enableSorting: false, cell: ({ row: { original: t } }) => <IdChip id={t.id} label="Team ID" /> },
  ], [seasons]); // eslint-disable-line react-hooks/exhaustive-deps
  return <DataTable label="Teams" data={teams} columns={columns} getRowId={(t) => t.id} rowHref={(t) => teamHref(t.id)} sort={table.sort} onSort={table.setSort} hidden={table.hidden} onHidden={table.setHidden}
    page={table.page} onPage={table.setPage} empty={<p className={`${card} ${muted}`}>No teams here yet.</p>} />;
}

export default function TeamsPage() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [seasonId, setSeason] = useQueryParam('season');
  const [statusParam, setStatus] = useQueryParam('status');
  const status = statusParam === 'archived' || statusParam === 'all' ? statusParam : 'active';
  const seasons = useLoad(() => api.seasons(), [api]);
  const teams = useLoad(() => api.teams({ season_id: seasonId, status: status === 'all' ? null : status }), [api, seasonId, status]);
  const [name, setName] = useState('');
  const [age, setAge] = useState('');
  const [newSeason, setNewSeason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const list = seasons.data?.data ?? [];
  const target = newSeason || seasonId || list[0]?.id || '';
  async function create() {
    setBusy(true); setErr(null);
    try {
      const r = await api.createTeam({ season_id: target, name: name.trim(), age_group: age.trim() || undefined });
      pushToast({ text: `Team ${r.data.name} added.` });
      setName(''); setAge(''); teams.reload();
    } catch (e) { setErr(msg(e, 'Could not add this team.')); } finally { setBusy(false); }
  }
  const down = seasons.error || teams.error;
  return (
    <PeoplePage title="Teams" linkParams={{ season: seasonId, status: status === 'active' ? null : status }} actions={<a href="/people/seasons/" className={`${secondary} inline-flex items-center`}>Seasons</a>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labeled label="Season"><select className={field} value={seasonId ?? ''} onChange={(e) => setSeason(e.target.value || null)}><option value="">All seasons</option>{list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Labeled>
        <Labeled label="Show"><select className={field} value={status} onChange={(e) => setStatus(e.target.value === 'active' ? null : e.target.value)}><option value="active">Active teams</option><option value="archived">Archived teams</option><option value="all">All teams</option></select></Labeled>
      </div>
      <LoadState busy={teams.busy || seasons.busy} error={down} onRetry={() => { seasons.reload(); teams.reload(); }} message="Loading teams" />
      {!down && !teams.busy && <TeamRows teams={teams.data?.data ?? []} seasons={list} />}
      {!down && (
        <form className={card} aria-label="Add a team" onSubmit={(e) => { e.preventDefault(); if (name.trim() && target) void create(); }}>
          <h2 className="text-lg font-semibold">Add a team</h2>
          {list.length === 0 && !seasons.busy ? <p className={muted}>Add a season first. A team belongs to one season.</p> : (
            <div className="grid gap-3 sm:grid-cols-3">
              <Labeled label="Season"><select className={field} value={target} onChange={(e) => setNewSeason(e.target.value)}>{list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Labeled>
              <Labeled label="Team name"><input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="U12 Blue" /></Labeled>
              <Labeled label="Age group (optional)"><input className={field} value={age} onChange={(e) => setAge(e.target.value)} placeholder="U12" /></Labeled>
            </div>
          )}
          {err && <Alert>{err}</Alert>}
          <BusyButton type="submit" busy={busy} busyLabel="Adding…" disabled={!name.trim() || !target} className="justify-self-start">Add team</BusyButton>
        </form>
      )}
    </PeoplePage>
  );
}
