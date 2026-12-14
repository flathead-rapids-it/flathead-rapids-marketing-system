'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { BusyButton, Alert, msg, secondary } from '../ui';
import { Badge, LoadState, PeoplePage, card, field, muted, useLoad, Labeled } from './parts';
import { GENDER_FILTERS, GENDER_LABEL, PAGE_SIZE, PHONE_NOTE, PLAYER_FILTERS, STATUS_FILTERS, createPersonWithContacts, emailLooksValid, fullName, parseGender, parsePlayer, parseStatus, peopleApi, peopleQuery, personHref, phoneLooksValid, type Gender, type NewPerson, type Person } from '../../lib/people-api';

const STATUS_TONE = (s: string) => (s === 'active' ? 'ok' : s === 'deceased' || s === 'archived' ? 'plain' : 'warn') as 'ok' | 'warn' | 'plain';

/** The rows. A person with no match gets a plain empty line, not a blank page. */
export function PeopleRows({ rows, filtered }: { rows: Person[]; filtered: boolean }) {
  if (!rows.length) return <p className={`${card} ${muted}`}>{filtered ? 'Nobody matches these filters.' : 'No people yet. Add one above, or import a CSV file.'}</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <a href={personHref(p.id)} className="inline-flex min-h-11 items-center text-lg font-medium underline underline-offset-2">{fullName(p)}</a>
            {p.is_player && <Badge tone="plain">Player</Badge>}
            {p.birth_year && <span className={`text-sm ${muted}`}>born {p.birth_year}</span>}
            <Badge tone={STATUS_TONE(p.status)}>{p.status}</Badge>
          </div>
          <IdChip id={p.id} label="Person ID" />
        </li>
      ))}
    </ul>
  );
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

export default function PeopleList() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [qParam, setQ] = useQueryParam('q');
  const [statusParam, setStatus] = useQueryParam('status');
  const [playerParam, setPlayer] = useQueryParam('who');
  const [genderParam, setGender] = useQueryParam('gender');
  const [pageParam, setPage] = useQueryParam('page');
  const q = qParam ?? '';
  const status = parseStatus(statusParam);
  const player = parsePlayer(playerParam);
  const gender = parseGender(genderParam);
  const page = Math.max(0, (Number.parseInt(pageParam ?? '0', 10) || 0));
  const [text, setText] = useState('');
  useEffect(() => { setText(q); }, [q]);
  useEffect(() => {
    if (text === q) return;
    const t = setTimeout(() => { setQ(text.trim() || null); setPage(null); }, 300);
    return () => clearTimeout(t);
  }, [text, q, setQ, setPage]);

  const list = useLoad(() => api.people(peopleQuery({ q, status, player, page, gender })), [api, q, status, player, page, gender]);
  const rows = list.data?.data ?? [];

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

  const filtered = !!q || status !== 'active' || player !== 'all' || gender !== 'all';
  return (
    <PeoplePage title="People" linkParams={{ q: q || null, status: status === 'active' ? null : status, who: player === 'all' ? null : player, gender: gender === 'all' ? null : gender, page: page ? String(page) : null }}
      actions={<a href="/people/import/" className={`${secondary} inline-flex items-center`}>Import CSV</a>}>
      <nav aria-label="People area" className="flex flex-wrap gap-2">
        {[['/people/teams/', 'Teams'], ['/people/seasons/', 'Seasons'], ['/people/groups/', 'Groups'], ['/people/import/', 'Import']].map(([h, l]) => (
          <a key={h} href={h} className={`${secondary} inline-flex items-center`}>{l}</a>
        ))}
      </nav>
      <AddPersonForm onCreate={create} busy={adding} error={err} />
      {made && (
        <div ref={madeRef} role="status" className={`${card} bg-green-50 dark:bg-green-950`}>
          <p className="font-medium">Added {fullName(made)}.</p>
          {problems.length > 0 && <Alert>{problems.join(' ')} {fullName(made)} was added. Open their page to add what is missing.</Alert>}
          <a href={personHref(made.id)} className="inline-flex min-h-11 items-center justify-self-start font-semibold underline">Open {fullName(made)}</a>
        </div>
      )}
      <section aria-label="Find people" className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <Labeled label="Search by name"><input type="search" className={field} value={text} onChange={(e) => setText(e.target.value)} placeholder="First or last name" /></Labeled>
          <Labeled label="Status"><select className={field} value={status} onChange={(e) => { setStatus(e.target.value === 'active' ? null : e.target.value); setPage(null); }}>{STATUS_FILTERS.map((s) => <option key={s} value={s}>{s === 'all' ? 'Any status' : s[0].toUpperCase() + s.slice(1)}</option>)}</select></Labeled>
          <Labeled label="Who"><select className={field} value={player} onChange={(e) => { setPlayer(e.target.value === 'all' ? null : e.target.value); setPage(null); }}>{PLAYER_FILTERS.map((s) => <option key={s} value={s}>{s === 'all' ? 'Everyone' : s === 'players' ? 'Players' : 'Adults'}</option>)}</select></Labeled>
          <Labeled label="Gender"><select className={field} value={gender} onChange={(e) => { setGender(e.target.value === 'all' ? null : e.target.value); setPage(null); }}>{GENDER_FILTERS.map((g) => <option key={g} value={g}>{g === 'all' ? 'Any gender' : GENDER_LABEL[g]}</option>)}</select></Labeled>
        </div>
        <LoadState busy={list.busy} error={list.error} onRetry={list.reload} message="Loading people" />
        {!list.error && !list.busy && <PeopleRows rows={rows} filtered={filtered} />}
        {!list.error && (page > 0 || rows.length === PAGE_SIZE) && (
          <div className="flex items-center gap-2">
            <button type="button" className={secondary} disabled={page === 0} onClick={() => setPage(page > 1 ? String(page - 1) : null)}>Previous</button>
            <span className={`text-sm ${muted}`}>Page {page + 1}</span>
            <button type="button" className={secondary} disabled={rows.length < PAGE_SIZE} onClick={() => setPage(String(page + 1))}>Next</button>
          </div>
        )}
      </section>
    </PeoplePage>
  );
}
