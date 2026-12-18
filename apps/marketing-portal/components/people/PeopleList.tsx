'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import DataTable from '../DataTable';
import { useTableState } from '../useTableState';
import { useReveal } from '../useReveal';
import { BusyButton, Alert, msg, secondary } from '../ui';
import { readParam, setParams, URL_EVENT } from '../../lib/deeplink';
import { Badge, LoadState, PeoplePage, card, field, muted, useLoad, Labeled } from './parts';
import { GENDER_LABEL, PHONE_NOTE, createPersonWithContacts, emailLooksValid, fullName, peopleApi, personHref, phoneLooksValid, type Gender, type NewPerson, type Person } from '../../lib/people-api';
import { COLUMNS, DEFAULT_HIDDEN, DEFAULT_SORT, EMPTY_FILTERS, GENDERS, ROLE_CHIPS, SORT_COLUMNS, STATUSES, TABLE_PAGE, activeFilterCount, ageGroupOf, chipLabel, filterParams, parseFilters, rolesOf, tableQuery, type PeopleFilters, type PeopleRow } from '../../lib/people-table';

const STATUS_TONE = (s: string) => (s === 'active' ? 'ok' : s === 'deceased' || s === 'archived' ? 'plain' : 'warn') as 'ok' | 'warn' | 'plain';

/** The columns of the People table. `endYear` is the year the current season ends, to turn a birth year into an age group. */
export function peopleColumns(endYear: number): ColumnDef<PeopleRow, any>[] {
  return [
    { id: 'name', header: 'Name', cell: ({ row: { original: p } }) => (
      <span className="flex flex-wrap items-center gap-x-2">
        <a href={personHref(p.id)} className="inline-flex min-h-11 items-center whitespace-nowrap font-medium underline underline-offset-2">{p.last_name}, {p.first_name}</a>
        {p.possible_duplicate && <Badge tone="warn">Possible duplicate</Badge>}
      </span>) },
    { id: 'roles', header: 'Role', enableSorting: false, cell: ({ row: { original: p } }) => <span className="flex flex-wrap gap-1">{rolesOf(p).map((r) => <Badge key={r} tone="plain">{r}</Badge>)}</span> },
    { id: 'birth', header: 'Age group', cell: ({ row: { original: p } }) => {
      const g = ageGroupOf(p.birth_year, endYear);
      return p.birth_year ? <span className="whitespace-nowrap">{g && <b className="font-semibold">{g} </b>}<span className={muted}>born {p.birth_date ?? p.birth_year}</span></span> : <span className={muted}>Not known</span>;
    } },
    { id: 'teams', header: 'Teams', enableSorting: false, cell: ({ row: { original: p } }) => <span className="block min-w-32">{p.teams ?? <span className={muted}>None</span>}</span> },
    { id: 'email', header: 'Email', cell: ({ row: { original: p } }) => (
      <span className="flex flex-wrap items-center gap-1">{p.email ? <span className="break-all">{p.email}</span> : <span className={muted}>No email</span>}{p.opted_out && <Badge tone="warn">Opted out</Badge>}</span>) },
    { id: 'phone', header: 'Phone', enableSorting: false, cell: ({ row: { original: p } }) => <span className="whitespace-nowrap">{p.phone ?? <span className={muted}>None</span>}</span> },
    { id: 'gotsport', header: 'GotSport ID', enableSorting: false, cell: ({ row: { original: p } }) => <span className="whitespace-nowrap">{p.gotsport_ids ?? <span className={muted}>None</span>}</span> },
    { id: 'status', header: 'Status', cell: ({ row: { original: p } }) => <Badge tone={STATUS_TONE(p.status)}>{p.status}</Badge> },
    { id: 'created', header: 'Added', cell: ({ row: { original: p } }) => <span className="whitespace-nowrap">{p.created_at.slice(0, 10)}{p.recently_imported && <> <Badge tone="plain">New import</Badge></>}</span> },
    { id: 'id', header: 'Person ID', enableSorting: false, cell: ({ row: { original: p } }) => <IdChip id={p.id} label="Person ID" /> },
  ];
}

export function AddPersonForm({ onCreate, busy, error }: { onCreate: (b: NewPerson) => void; busy: boolean; error: string | null }) {
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [year, setYear] = useState('');
  const [player, setPlayer] = useState(false);
  const [gender, setGender] = useState<Gender | ''>('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const y = year.trim() === '' ? null : Number(year);
  const bad = !first.trim() || !last.trim() || (y !== null && !(Number.isInteger(y) && y >= 1900 && y <= 2100))
    || (email.trim() !== '' && !emailLooksValid(email)) || (phone.trim() !== '' && !phoneLooksValid(phone));
  return (
    <form className={card} aria-label="Add a person" onSubmit={(e) => { e.preventDefault(); if (!bad) onCreate({ first_name: first.trim(), last_name: last.trim(), birth_year: y, is_player: player, gender: gender || null, email: email.trim(), phone: phone.trim() }); }}>
      <h2 className="text-lg font-semibold">Add a person</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Labeled label="First name"><input className={field} value={first} onChange={(e) => setFirst(e.target.value)} autoComplete="off" /></Labeled>
        <Labeled label="Last name"><input className={field} value={last} onChange={(e) => setLast(e.target.value)} autoComplete="off" /></Labeled>
        <Labeled label="Birth year (optional)"><input className={field} inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} /></Labeled>
        <label className="flex min-h-11 items-center gap-2 self-end text-sm font-medium"><input type="checkbox" className="size-5" checked={player} onChange={(e) => setPlayer(e.target.checked)} />This person is a player</label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Labeled label="Gender (optional)">
          <select className={field} value={gender} onChange={(e) => setGender(e.target.value as Gender | '')}>
            <option value="">Not recorded</option><option value="female">Female</option><option value="male">Male</option>
          </select>
        </Labeled>
        <Labeled label="Email (optional)"><input type="email" className={field} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></Labeled>
        <Labeled label="Phone (optional)"><input type="tel" className={field} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" placeholder="(406) 555-0123" /></Labeled>
      </div>
      <p className={`text-sm ${muted}`}>{PHONE_NOTE}</p>
      {error && <Alert>{error}</Alert>}
      <BusyButton type="submit" busy={busy} busyLabel="Adding…" disabled={bad} className="justify-self-start">Add person</BusyButton>
    </form>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={`min-h-11 whitespace-nowrap rounded-full border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${on ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>
      {children}
    </button>
  );
}

/** What the table shows when nothing matches: a plain line, and the way out. */
export function PeopleEmpty({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  return (
    <div className={`${card} ${muted}`} role="status">
      <p>{filtered ? 'Nobody matches these filters.' : 'No people yet. Add one above, or import a CSV file.'}</p>
      {filtered && <button type="button" className={`${secondary} justify-self-start`} onClick={onClear}>Clear all filters</button>}
    </div>
  );
}

export default function PeopleList() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [search, setSearch] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setSearch(window.location.search);
    read();
    window.addEventListener('popstate', read);
    window.addEventListener(URL_EVENT, read);
    return () => { window.removeEventListener('popstate', read); window.removeEventListener(URL_EVENT, read); };
  }, []);
  const ready = search !== null;
  const f: PeopleFilters = useMemo(() => parseFilters((n) => readParam(search ?? '', n)), [search]);
  const table = useTableState({ sorts: SORT_COLUMNS, columns: COLUMNS, dflt: DEFAULT_SORT, hiddenDefault: DEFAULT_HIDDEN });

  // Every filter change goes to the address bar and goes back to page 1.
  const change = (patch: Partial<PeopleFilters>) => setParams({ ...filterParams({ ...f, ...patch }), page: null });
  const clearAll = () => { setText(''); setParams({ ...filterParams(EMPTY_FILTERS), page: null, sort: null, dir: null, hide: null }); };

  // The search box: typing waits 300 ms, then the address bar changes.
  const [text, setText] = useState('');
  useEffect(() => { setText(f.q); }, [f.q]);
  useEffect(() => {
    if (!ready || text.trim() === f.q.trim()) return;
    const t = setTimeout(() => change({ q: text }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, f.q, ready]);

  const list = useLoad(() => (ready ? api.peopleTable(tableQuery(f, table.sort, table.page)) : Promise.resolve(null)), [api, ready, search]);
  const teams = useLoad(() => api.teams({ status: null }), [api]);
  const seasons = useLoad(() => api.seasons(), [api]);
  const answer = list.data;
  const rows = answer?.data ?? [];
  const counts = answer?.counts;
  const endYear = answer?.facets.season_end_year ?? new Date().getFullYear() + 1;
  const columns = useMemo(() => peopleColumns(endYear), [endYear]);
  const seasonName = (id: string) => seasons.data?.data.find((s) => s.id === id)?.name ?? '';

  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<Person | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const madeRef = useRef<HTMLDivElement>(null);
  useReveal(madeRef, made?.id);
  async function create(b: NewPerson) {
    setAdding(true); setErr(null); setProblems([]);
    try { const r = await createPersonWithContacts(api, b); setMade(r.person); setProblems(r.problems); list.reload(); }
    catch (e) { setErr(msg(e, 'Could not add this person.')); }
    finally { setAdding(false); }
  }

  const nFilters = activeFilterCount(f);
  const linkParams = { ...filterParams(f), ...table.params };
  return (
    <PeoplePage title="People" linkParams={linkParams} actions={<a href="/people/import/" className={`${secondary} inline-flex items-center`}>Import CSV</a>}>
      <details className="rounded-lg border border-neutral-300 dark:border-neutral-700" open={!!made || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center px-4 font-medium">Add a person</summary>
        <div className="p-3"><AddPersonForm onCreate={create} busy={adding} error={err} /></div>
      </details>
      {made && (
        <div ref={madeRef} role="status" className={`${card} bg-green-50 dark:bg-green-950`}>
          <p className="font-medium">Added {fullName(made)}.</p>
          {problems.length > 0 && <Alert>{problems.join(' ')} {fullName(made)} was added. Open their page to add what is missing.</Alert>}
          <a href={personHref(made.id)} className="inline-flex min-h-11 items-center justify-self-start font-semibold underline">Open {fullName(made)}</a>
        </div>
      )}
      <section aria-label="Find people" className="grid gap-3">
        <Labeled label="Search by name, email, phone, GotSport ID or person ID">
          <input type="search" className={field} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: Smith, name@example.org, 406 555, 123456" autoComplete="off" />
        </Labeled>
        <div role="group" aria-label="Quick filters" className="flex flex-wrap items-center gap-2">
          {ROLE_CHIPS.map(([k, label]) => <Chip key={k} on={f.role === k} onClick={() => change({ role: f.role === k ? '' : k })}>{chipLabel(label, counts?.[k])}</Chip>)}
          <span aria-hidden className="mx-1 h-6 w-px bg-neutral-300 dark:bg-neutral-700" />
          <Chip on={f.has_email === 'yes'} onClick={() => change({ has_email: f.has_email === 'yes' ? '' : 'yes' })}>{chipLabel('Has email', counts?.has_email)}</Chip>
          <Chip on={f.has_email === 'no'} onClick={() => change({ has_email: f.has_email === 'no' ? '' : 'no' })}>{chipLabel('No email', counts?.no_email)}</Chip>
          <Chip on={f.opted_out} onClick={() => change({ opted_out: !f.opted_out })}>{chipLabel('Opted out', counts?.opted_out)}</Chip>
          <Chip on={f.dup} onClick={() => change({ dup: !f.dup })}>{chipLabel('Possible duplicate', counts?.dup)}</Chip>
          <Chip on={f.recent} onClick={() => change({ recent: !f.recent })}>{chipLabel(`Imported in the last ${answer?.facets.recent_days ?? 14} days`, counts?.recent)}</Chip>
          {nFilters > 0 && <button type="button" className={secondary} onClick={clearAll}>Clear all ({nFilters})</button>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Labeled label="Season">
            <select className={field} value={f.season_id} onChange={(e) => change({ season_id: e.target.value })}>
              <option value="">Any season</option>
              {(answer?.facets.seasons ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.n})</option>)}
              {f.season_id && !answer?.facets.seasons.some((s) => s.id === f.season_id) && <option value={f.season_id}>{seasonName(f.season_id) || 'This season'}</option>}
            </select>
          </Labeled>
          <Labeled label="Team">
            <select className={field} value={f.team_id} onChange={(e) => change({ team_id: e.target.value })}>
              <option value="">Any team</option>
              {(teams.data?.data ?? []).filter((t) => !f.season_id || t.season_id === f.season_id).map((t) => <option key={t.id} value={t.id}>{t.name} ({seasonName(t.season_id)})</option>)}
            </select>
          </Labeled>
          <Labeled label="Age group (birth year known)">
            <select className={field} value={f.age} onChange={(e) => change({ age: e.target.value })}>
              <option value="">Any age</option>
              {(answer?.facets.ages ?? []).map((a) => <option key={a.age} value={String(a.age)}>U{a.age} ({a.n})</option>)}
            </select>
          </Labeled>
          <Labeled label="Status">
            <select className={field} value={f.status} onChange={(e) => change({ status: e.target.value })}>
              {STATUSES.map((s) => <option key={s} value={s}>{s === 'all' ? 'Any status' : s[0].toUpperCase() + s.slice(1)}</option>)}
            </select>
          </Labeled>
          <Labeled label="Gender">
            <select className={field} value={f.gender} onChange={(e) => change({ gender: e.target.value })}>
              <option value="">Any gender</option>
              {GENDERS.map((g) => <option key={g} value={g}>{GENDER_LABEL[g]}</option>)}
            </select>
          </Labeled>
        </div>
        <p className={`text-sm ${muted}`}>The numbers on the chips count people who match the search and status, before the other filters.</p>
        <LoadState busy={list.busy && !answer} error={list.error} onRetry={list.reload} message="Loading people" />
        {!list.error && (answer || !list.busy) && (
          <DataTable label="People" data={rows} columns={columns} getRowId={(r) => r.id} rowHref={(r) => personHref(r.id)}
            sort={table.sort} onSort={table.setSort} hidden={table.hidden} onHidden={table.setHidden} page={table.page} onPage={table.setPage}
            pageSize={TABLE_PAGE} total={answer?.total ?? 0} busy={list.busy}
            empty={<PeopleEmpty filtered={nFilters > 0} onClear={clearAll} />} />
        )}
      </section>
    </PeoplePage>
  );
}
