'use client';

import { useMemo, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, PeoplePage, card, field, muted, useLoad } from './parts';
import { peopleApi, teamHref, type Season, type Team } from '../../lib/people-api';

export function TeamRows({ teams, seasons }: { teams: Team[]; seasons: Season[] }) {
  if (!teams.length) return <p className={`${card} ${muted}`}>No teams here yet.</p>;
  const name = (id: string) => seasons.find((s) => s.id === id)?.name ?? 'Unknown season';
  return (
    <ul className="grid gap-2">
      {teams.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <a href={teamHref(t.id)} className="inline-flex min-h-11 items-center text-lg font-medium underline underline-offset-2">{t.name}</a>
            {t.age_group && <Badge tone="plain">{t.age_group}</Badge>}
            <span className={`text-sm ${muted}`}>{name(t.season_id)}</span>
            {t.status === 'archived' && <Badge tone="warn">Archived</Badge>}
          </div>
          <IdChip id={t.id} label="Team ID" />
        </li>
      ))}
    </ul>
  );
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
