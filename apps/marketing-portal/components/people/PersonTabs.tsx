'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import IdChip from '../IdChip';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, StateBadge, card, field, muted, useLoad, when } from './parts';
import PersonPicker from './PersonPicker';
import {
  END_REASONS, PHONE_NOTE, PHONE_REMOVE_REASONS, POSTAL_KINDS, POSTAL_REMOVE_REASONS, RELATION_LABEL, REMOVE_REASONS, ROLE_LABEL, fullName, personHref, phoneLooksValid, postalLine, teamHref,
  type Address, type Gender, type PeopleApi, type PersonDetail, type PostalAddress, type Relationship, type RosterRow,
} from '../../lib/people-api';

type TabProps = { person: PersonDetail; api: PeopleApi; onChanged: () => void };

/** Names for a list of person ids, one fetch each (a person has a handful of relatives). */
export function useNames(api: PeopleApi, ids: string[]): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  const key = [...new Set(ids)].sort().join(',');
  useEffect(() => {
    let live = true;
    const want = key ? key.split(',') : [];
    Promise.all(want.map((id) => api.person(id).then((r) => [id, fullName(r.data)] as const, () => [id, 'Unknown person'] as const)))
      .then((pairs) => { if (live) setNames(Object.fromEntries(pairs)); });
    return () => { live = false; };
  }, [api, key]);
  return names;
}

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section aria-label={title} className={card}><h2 className="text-lg font-semibold">{title}</h2>{children}</section>
);

// ---------------- Details ----------------
export function DetailsTab({ person, api, onChanged }: TabProps) {
  const [first, setFirst] = useState(person.first_name);
  const [last, setLast] = useState(person.last_name);
  const [year, setYear] = useState(person.birth_year?.toString() ?? '');
  const [isPlayer, setIsPlayer] = useState(person.is_player);
  const [status, setStatus] = useState(person.status);
  const [gender, setGender] = useState<Gender | ''>(person.gender ?? '');
  const [notes, setNotes] = useState(person.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const y = year.trim() === '' ? null : Number(year);
  const bad = !first.trim() || !last.trim() || (y !== null && !(Number.isInteger(y) && y >= 1900 && y <= 2100));
  const readOnly = person.status === 'merged';
  async function save() {
    setBusy(true); setErr(null);
    try {
      await api.updatePerson(person.id, { first_name: first.trim(), last_name: last.trim(), birth_year: y, is_player: isPlayer, status, gender: gender || null, notes: notes.trim() || null });
      pushToast({ text: 'Saved.' });
      onChanged();
    } catch (e) { setErr(msg(e, 'Could not save.')); } finally { setBusy(false); }
  }
  return (
    <Section title="Details">
      {readOnly && <Alert>This person was merged into another person. Edit that person.{person.merged_into_id && <> <a className="underline" href={personHref(person.merged_into_id)}>Open it</a></>}</Alert>}
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (!bad && !readOnly) void save(); }}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Labeled label="First name"><input className={field} value={first} onChange={(e) => setFirst(e.target.value)} disabled={readOnly} /></Labeled>
          <Labeled label="Last name"><input className={field} value={last} onChange={(e) => setLast(e.target.value)} disabled={readOnly} /></Labeled>
          <Labeled label="Birth year"><input className={field} inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} disabled={readOnly} /></Labeled>
          <Labeled label="Status">
            <select className={field} value={status} onChange={(e) => setStatus(e.target.value as PersonDetail['status'])} disabled={readOnly}>
              {['active', 'inactive', 'archived', 'deceased'].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
            </select>
          </Labeled>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Labeled label="Gender (optional)">
            <select className={field} value={gender} onChange={(e) => setGender(e.target.value as Gender | '')} disabled={readOnly}>
              <option value="">Not recorded</option><option value="female">Female</option><option value="male">Male</option>
            </select>
          </Labeled>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-5" checked={isPlayer} onChange={(e) => setIsPlayer(e.target.checked)} disabled={readOnly} />This person is a player</label>
        <Labeled label="Notes (staff only, 500 characters)"><textarea className={`${field} py-2`} rows={3} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={readOnly} /></Labeled>
        {status === 'deceased' && person.status !== 'deceased' && <p className={`text-sm ${muted}`}>Saving closes this person's relationships and mail links today.</p>}
        {err && <Alert>{err}</Alert>}
        <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={bad || readOnly} className="justify-self-start">Save</BusyButton>
      </form>
      <dl className="grid gap-1 text-sm sm:grid-cols-2">
        {person.aka.length > 0 && <div><dt className={`inline ${muted}`}>Also known as: </dt><dd className="inline">{person.aka.join(', ')}</dd></div>}
        <div><dt className={`inline ${muted}`}>Source: </dt><dd className="inline">{person.source}</dd></div>
        <div><dt className={`inline ${muted}`}>Added: </dt><dd className="inline">{when(person.created_at)}{person.created_by ? ` by ${person.created_by}` : ''}</dd></div>
        <div><dt className={`inline ${muted}`}>Last changed: </dt><dd className="inline">{when(person.updated_at)}</dd></div>
      </dl>
    </Section>
  );
}

// ---------------- Emails ----------------
export function AddressRow({ a, onRemove }: { a: Address; onRemove?: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-all font-medium">{a.address}</span>
        <StateBadge state={a.state} />
        {a.shared && <Badge tone="warn">Shared with {a.shared_with_count} {a.shared_with_count === 1 ? 'other person' : 'other people'}</Badge>}
        {a.is_primary && <Badge tone="plain">Main</Badge>}
        <span className={`text-sm ${muted}`}>{a.label}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={a.id} label="Address link ID" />
        {onRemove && !a.removed_at && <button type="button" onClick={onRemove} className={secondary}>Remove</button>}
      </div>
    </li>
  );
}

export function EmailsTab({ person, api, onChanged }: TabProps) {
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Address | null>(null);
  const [reason, setReason] = useState(REMOVE_REASONS[0][0]);
  const [removeBusy, setRemoveBusy] = useState(false);
  const askRef = useRef<HTMLDivElement>(null);
  useReveal(askRef, removing?.id);
  const shown = person.addresses;
  async function add() {
    setBusy(true); setErr(null);
    try { await api.addAddress(person.id, { address: address.trim() }); setAddress(''); pushToast({ text: 'Address added. Open Who gets email to choose which players it is for.' }); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not add this address.')); } finally { setBusy(false); }
  }
  async function remove() {
    if (!removing) return;
    setRemoveBusy(true); setErr(null);
    try { await api.removeAddress(person.id, removing.id, reason); setRemoving(null); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not remove this address.')); } finally { setRemoveBusy(false); }
  }
  return (
    <Section title="Emails">
      {shown.length === 0 ? <p className={muted}>No email address yet.</p> : (
        <ul className="grid gap-2">{shown.map((a) => <AddressRow key={a.id} a={a} onRemove={() => setRemoving(a)} />)}</ul>
      )}
      {removing && (
        <div ref={askRef} role="alertdialog" aria-label="Remove address" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
          <p className="font-semibold">Remove {removing.address} from {fullName(person)}? The history stays, and its mail links end today.</p>
          <Labeled label="Why"><select className={field} value={reason} onChange={(e) => setReason(e.target.value)}>{REMOVE_REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
          <div className="flex flex-wrap gap-2">
            <BusyButton variant="danger" busy={removeBusy} busyLabel="Removing…" onClick={remove}>Yes, remove it</BusyButton>
            <button type="button" className={secondary} onClick={() => setRemoving(null)}>Cancel</button>
          </div>
        </div>
      )}
      <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (address.trim()) void add(); }}>
        <Labeled label="Add an email address"><input type="email" className={field} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" /></Labeled>
        <BusyButton type="submit" busy={busy} busyLabel="Adding…" disabled={!address.trim()}>Add address</BusyButton>
      </form>
      {err && <Alert>{err}</Alert>}
    </Section>
  );
}

// ---------------- Phone ----------------
export function PhoneTab({ person, api, onChanged }: TabProps) {
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Address | null>(null);
  const [reason, setReason] = useState(PHONE_REMOVE_REASONS[0][0]);
  const [removeBusy, setRemoveBusy] = useState(false);
  const askRef = useRef<HTMLDivElement>(null);
  useReveal(askRef, removing?.id);
  const shown = person.phones ?? [];
  const bad = !phone.trim() || !phoneLooksValid(phone);
  async function add() {
    setBusy(true); setErr(null);
    try { await api.addPhone(person.id, { phone: phone.trim() }); setPhone(''); pushToast({ text: 'Phone number saved.' }); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not add this phone number.')); } finally { setBusy(false); }
  }
  async function remove() {
    if (!removing) return;
    setRemoveBusy(true); setErr(null);
    try { await api.removePhone(person.id, removing.id, reason); setRemoving(null); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not remove this phone number.')); } finally { setRemoveBusy(false); }
  }
  return (
    <Section title="Phone">
      <p role="note" className={`rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-800 ${muted}`}>{PHONE_NOTE}</p>
      {shown.length === 0 ? <p className={muted}>No phone number yet.</p> : (
        <ul className="grid gap-2">
          {shown.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 break-all font-medium">{a.address}</span>
                {a.address !== (a as Address & { address_norm?: string }).address_norm && <span className={`text-sm ${muted}`}>{(a as Address & { address_norm?: string }).address_norm}</span>}
                <StateBadge state={a.state} />
                {a.shared && <Badge tone="warn">Shared with {a.shared_with_count} {a.shared_with_count === 1 ? 'other person' : 'other people'}</Badge>}
                <span className={`text-sm ${muted}`}>{a.label}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <IdChip id={a.id} label="Phone link ID" />
                <button type="button" onClick={() => setRemoving(a)} className={secondary}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {removing && (
        <div ref={askRef} role="alertdialog" aria-label="Remove phone number" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
          <p className="font-semibold">Remove {removing.address} from {fullName(person)}? The history stays.</p>
          <Labeled label="Why"><select className={field} value={reason} onChange={(e) => setReason(e.target.value)}>{PHONE_REMOVE_REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
          <div className="flex flex-wrap gap-2">
            <BusyButton variant="danger" busy={removeBusy} busyLabel="Removing…" onClick={remove}>Yes, remove it</BusyButton>
            <button type="button" className={secondary} onClick={() => setRemoving(null)}>Cancel</button>
          </div>
        </div>
      )}
      <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (!bad) void add(); }}>
        <Labeled label="Add a phone number"><input type="tel" className={field} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" placeholder="(406) 555-0123" /></Labeled>
        <BusyButton type="submit" busy={busy} busyLabel="Adding…" disabled={bad}>Add phone</BusyButton>
      </form>
      {phone.trim() !== '' && !phoneLooksValid(phone) && <p className={`text-sm ${muted}`}>Use a 10 digit US number, or start with + and the country code.</p>}
      {err && <Alert>{err}</Alert>}
    </Section>
  );
}

// ---------------- Postal addresses ----------------
const BLANK = { kind: 'home', line1: '', line2: '', city: '', region: '', postal_code: '', country: 'US' };

export function PostalRow({ a, onEdit, onRemove }: { a: PostalAddress; onEdit?: () => void; onRemove?: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge tone="plain">{POSTAL_KINDS.find(([k]) => k === a.kind)?.[1] ?? a.kind}</Badge>
        <span className="min-w-0 font-medium">{postalLine(a)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={a.id} label="Postal address ID" />
        {onEdit && <button type="button" onClick={onEdit} className={secondary}>Edit</button>}
        {onRemove && <button type="button" onClick={onRemove} className={secondary}>Remove</button>}
      </div>
    </li>
  );
}

export function PostalTab({ person, api, onChanged }: TabProps) {
  const [form, setForm] = useState(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PostalAddress | null>(null);
  const [reason, setReason] = useState(POSTAL_REMOVE_REASONS[0][0]);
  const [removeBusy, setRemoveBusy] = useState(false);
  const askRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useReveal(askRef, removing?.id);
  useReveal(formRef, editing ?? undefined);
  const shown = person.postal_addresses ?? [];
  const set = (k: keyof typeof BLANK) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const us = form.country.trim().toUpperCase() === 'US' || form.country.trim() === '';
  const bad = !form.line1.trim() || !form.city.trim() || (us && (!/^[A-Za-z]{2}$/.test(form.region.trim()) || !/^\d{5}(-\d{4})?$/.test(form.postal_code.trim())));
  function edit(a: PostalAddress) {
    setEditing(a.id); setErr(null);
    setForm({ kind: a.kind, line1: a.line1, line2: a.line2 ?? '', city: a.city, region: a.region ?? '', postal_code: a.postal_code ?? '', country: a.country });
  }
  async function save() {
    setBusy(true); setErr(null);
    const body = { ...form, country: form.country.trim() || 'US' };
    try {
      if (editing) await api.updatePostal(person.id, editing, body); else await api.addPostal(person.id, body);
      pushToast({ text: editing ? 'Address saved.' : 'Address added.' });
      setForm(BLANK); setEditing(null); onChanged();
    } catch (e) { setErr(msg(e, 'Could not save this address.')); } finally { setBusy(false); }
  }
  async function remove() {
    if (!removing) return;
    setRemoveBusy(true); setErr(null);
    try { await api.removePostal(person.id, removing.id, reason); setRemoving(null); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not remove this address.')); } finally { setRemoveBusy(false); }
  }
  return (
    <Section title="Postal addresses">
      <p role="note" className={`rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-800 ${muted}`}>Where this person lives or gets post. A club record only. It is never used to send email.</p>
      {shown.length === 0 ? <p className={muted}>No postal address yet.</p> : (
        <ul className="grid gap-2">{shown.map((a) => <PostalRow key={a.id} a={a} onEdit={() => edit(a)} onRemove={() => setRemoving(a)} />)}</ul>
      )}
      {removing && (
        <div ref={askRef} role="alertdialog" aria-label="Remove postal address" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
          <p className="font-semibold">Remove {postalLine(removing)} from {fullName(person)}? The history stays.</p>
          <Labeled label="Why"><select className={field} value={reason} onChange={(e) => setReason(e.target.value)}>{POSTAL_REMOVE_REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
          <div className="flex flex-wrap gap-2">
            <BusyButton variant="danger" busy={removeBusy} busyLabel="Removing…" onClick={remove}>Yes, remove it</BusyButton>
            <button type="button" className={secondary} onClick={() => setRemoving(null)}>Cancel</button>
          </div>
        </div>
      )}
      <form ref={formRef} className="grid gap-3" aria-label={editing ? 'Edit postal address' : 'Add a postal address'} onSubmit={(e) => { e.preventDefault(); if (!bad) void save(); }}>
        <h3 className="font-semibold">{editing ? 'Edit this address' : 'Add an address'}</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Labeled label="Kind"><select className={field} value={form.kind} onChange={set('kind')}>{POSTAL_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
          <Labeled label="Street address" className="sm:col-span-2"><input className={field} value={form.line1} onChange={set('line1')} autoComplete="off" /></Labeled>
          <Labeled label="Apartment, suite (optional)"><input className={field} value={form.line2} onChange={set('line2')} autoComplete="off" /></Labeled>
          <Labeled label="City"><input className={field} value={form.city} onChange={set('city')} autoComplete="off" /></Labeled>
          <Labeled label={us ? 'State (2 letters)' : 'State or region (optional)'}><input className={field} value={form.region} onChange={set('region')} autoComplete="off" maxLength={us ? 2 : 80} /></Labeled>
          <Labeled label={us ? 'ZIP code' : 'Postal code (optional)'}><input className={field} inputMode={us ? 'numeric' : 'text'} value={form.postal_code} onChange={set('postal_code')} autoComplete="off" /></Labeled>
          <Labeled label="Country (2 letters)"><input className={field} value={form.country} onChange={set('country')} autoComplete="off" maxLength={2} /></Labeled>
        </div>
        {err && <Alert>{err}</Alert>}
        <div className="flex flex-wrap gap-2">
          <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={bad}>{editing ? 'Save address' : 'Add address'}</BusyButton>
          {editing && <button type="button" className={secondary} onClick={() => { setEditing(null); setForm(BLANK); setErr(null); }}>Cancel</button>}
        </div>
      </form>
    </Section>
  );
}

// ---------------- Relationships ----------------
export function RelationshipRow({ r, otherName, otherId, mine, onEnd }: { r: Relationship; otherName: string; otherId: string; mine: 'player' | 'contact'; onEnd?: () => void }) {
  return (
    <li className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <a href={personHref(otherId)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">{otherName}</a>
          <Badge tone="plain">{mine === 'player' ? RELATION_LABEL[r.relation] ?? r.relation : `${RELATION_LABEL[r.relation] ?? r.relation} of`}</Badge>
          <Badge tone={r.ended_on ? 'plain' : 'ok'}>{r.ended_on ? 'Ended' : 'Current'}</Badge>
        </div>
        <div className="flex items-center gap-2"><IdChip id={r.id} label="Relationship ID" />{!r.ended_on && onEnd && <button type="button" className={secondary} onClick={onEnd}>End</button>}</div>
      </div>
      <p className={`text-sm ${muted}`}>From {r.started_on}{r.ended_on ? ` to ${r.ended_on}${r.end_reason ? ` (${r.end_reason.replace(/_/g, ' ')})` : ''}` : ''}. Set by {r.set_by ?? 'unknown'} on {when(r.set_at)}{r.ended_by ? `, ended by ${r.ended_by}` : ''}. Source: {r.source}.</p>
    </li>
  );
}

export function RelationshipsTab({ person, api, onChanged }: TabProps) {
  const { as_player, as_contact } = person.relationships;
  const names = useNames(api, [...as_player.map((r) => r.contact_id), ...as_contact.map((r) => r.player_id)]);
  const [ending, setEnding] = useState<Relationship | null>(null);
  const [reason, setReason] = useState(END_REASONS[0][0]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [relation, setRelation] = useState('parent');
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const askRef = useRef<HTMLDivElement>(null);
  useReveal(askRef, ending?.id);
  // A player gets adults added ("who is their parent"); an adult gets players ("whose parent they are").
  const addAsPlayer = person.is_player;
  async function end() {
    if (!ending) return;
    setBusy(true); setErr(null);
    try { await api.endRelationship(ending.id, reason); setEnding(null); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not end this link.')); } finally { setBusy(false); }
  }
  async function add() {
    if (!picked) return;
    setBusy(true); setErr(null);
    try {
      await api.createRelationship(addAsPlayer ? { player_id: person.id, contact_id: picked.id, relation } : { player_id: picked.id, contact_id: person.id, relation });
      setPicked(null); onChanged(); pushToast({ text: 'Relationship added. Its mail links were made from the adult\'s current addresses.' });
    } catch (e) { setErr(msg(e, 'Could not add this relationship.')); } finally { setBusy(false); }
  }
  const timeline = [...as_player.map((r) => ({ r, mine: 'player' as const, other: r.contact_id })), ...as_contact.map((r) => ({ r, mine: 'contact' as const, other: r.player_id }))]
    .sort((a, b) => (a.r.started_on < b.r.started_on ? 1 : -1));
  return (
    <Section title="Relationships">
      {timeline.length === 0 ? <p className={muted}>No relationships yet.</p> : (
        <ul className="grid gap-2">{timeline.map(({ r, mine, other }) => <RelationshipRow key={r.id} r={r} mine={mine} otherId={other} otherName={names[other] ?? 'Loading…'} onEnd={() => setEnding(r)} />)}</ul>
      )}
      {ending && (
        <div ref={askRef} role="alertdialog" aria-label="End relationship" className="grid gap-3 rounded-md bg-red-50 p-3 text-red-900 dark:bg-red-950 dark:text-red-100">
          <p className="font-semibold">End this link? Its mail links end today. Nothing is deleted.</p>
          <Labeled label="Why"><select className={field} value={reason} onChange={(e) => setReason(e.target.value)}>{END_REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
          <div className="flex flex-wrap gap-2"><BusyButton variant="danger" busy={busy} busyLabel="Ending…" onClick={end}>Yes, end it</BusyButton><button type="button" className={secondary} onClick={() => setEnding(null)}>Cancel</button></div>
        </div>
      )}
      <div className="grid gap-3 rounded-md bg-neutral-50 p-3 dark:bg-neutral-900">
        <h3 className="font-semibold">{addAsPlayer ? 'Add a parent, guardian or relative' : 'Link this person to a player'}</h3>
        {picked ? (
          <div className="flex flex-wrap items-center gap-2"><span>{picked.name}</span><button type="button" className={secondary} onClick={() => setPicked(null)}>Change</button></div>
        ) : (
          <PersonPicker label={addAsPlayer ? 'Find the adult' : 'Find the player'} playersOnly={!addAsPlayer} onPick={(p) => setPicked({ id: p.id, name: fullName(p) })} exclude={[person.id]} />
        )}
        <Labeled label="Relation"><select className={field} value={relation} onChange={(e) => setRelation(e.target.value)}>{Object.entries(RELATION_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Labeled>
        <BusyButton busy={busy} busyLabel="Adding…" disabled={!picked} onClick={add} className="justify-self-start">Add relationship</BusyButton>
      </div>
      {err && <Alert>{err}</Alert>}
    </Section>
  );
}

// ---------------- Mail links (per player) ----------------
export function LinksTab({ person, api, onChanged }: TabProps) {
  const links = useLoad(() => (person.is_player ? api.playerRecipients(person.id) : Promise.resolve({ data: [] })), [api, person.id, person.is_player]);
  const rows = links.data?.data ?? [];
  const names = useNames(api, rows.map((r) => r.owner_id));
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  // Addresses the player could be mailed at: their own and their current contacts'.
  const contactIds = person.relationships.as_player.filter((r) => !r.ended_on).map((r) => r.contact_id);
  const contacts = useLoad(async () => Promise.all([...new Set(contactIds)].map((id) => api.person(id).then((r) => r.data))), [api, contactIds.join(',')]);
  const options = useMemo(() => {
    const open = new Set(rows.map((r) => r.person_contact_point_id));
    const own = person.addresses.map((a) => ({ a, owner: fullName(person) + ' (own address)', relId: undefined as string | undefined }));
    const theirs = (contacts.data ?? []).flatMap((c) => c.addresses.map((a) => ({ a, owner: fullName(c), relId: person.relationships.as_player.find((r) => r.contact_id === c.id && !r.ended_on)?.id })));
    return [...own, ...theirs].filter((o) => !open.has(o.a.id) && !o.a.removed_at);
  }, [rows, contacts.data, person]);
  if (!person.is_player) return <Section title="Who gets email"><p className={muted}>This list belongs to players. Open a player to see where their mail goes. For an adult, see the Relationships tab.</p></Section>;
  async function end(id: string) {
    setBusy(id); setErr(null);
    try { await api.endRecipient(id); links.reload(); onChanged(); } catch (e) { setErr(msg(e, 'Could not end this link.')); } finally { setBusy(null); }
  }
  async function add() {
    const o = options.find((x) => x.a.id === pick);
    if (!o) return;
    setBusy('add'); setErr(null);
    try { await api.addRecipient({ player_id: person.id, person_contact_point_id: o.a.id, ...(o.relId ? { relationship_id: o.relId } : {}) }); setPick(''); links.reload(); onChanged(); }
    catch (e) { setErr(msg(e, 'Could not link this address.')); } finally { setBusy(null); }
  }
  return (
    <Section title="Who gets email">
      <p className={`text-sm ${muted}`}>Mail about {person.first_name} goes to these addresses. A shared address gets one email.</p>
      <LoadState busy={links.busy} error={links.error} onRetry={links.reload} message="Loading mail links" />
      {!links.busy && !links.error && (rows.length === 0 ? <p className={muted}>No open mail link. {person.first_name} gets no mail until one is added.</p> : (
        <ul className="grid gap-2">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <div className="grid min-w-0 gap-1"><span className="break-all font-medium">{r.address}</span><span className={`text-sm ${muted}`}>{r.owner_id === person.id ? 'Own address' : `${names[r.owner_id] ?? 'Loading…'}${r.relation ? `, ${RELATION_LABEL[r.relation] ?? r.relation}` : ''}`}. Since {r.started_on}.</span></div>
              <div className="flex flex-wrap items-center gap-2"><IdChip id={r.id} label="Mail link ID" /><BusyButton variant="secondary" busy={busy === r.id} busyLabel="Ending…" onClick={() => end(r.id)}>End link</BusyButton></div>
            </li>
          ))}
        </ul>
      ))}
      {options.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Labeled label="Add a mail link"><select className={field} value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose an address</option>{options.map((o) => <option key={o.a.id} value={o.a.id}>{o.a.address} ({o.owner})</option>)}</select></Labeled>
          <BusyButton busy={busy === 'add'} busyLabel="Linking…" disabled={!pick} onClick={add}>Link address</BusyButton>
        </div>
      )}
      {err && <Alert>{err}</Alert>}
    </Section>
  );
}

// ---------------- Roster history ----------------
export function RosterList({ rows }: { rows: RosterRow[] }) {
  if (!rows.length) return <p className={muted}>Not on any team yet.</p>;
  return (
    <ul className="grid gap-2">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="grid gap-1">
            <a href={teamHref(r.team_id)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">{r.team_name ?? 'Team'}{r.age_group ? ` (${r.age_group})` : ''}</a>
            <span className={`text-sm ${muted}`}>{r.season_name} · {ROLE_LABEL[r.role] ?? r.role} · {r.started_on} to {r.ended_on ?? 'now'}{r.note ? ` · ${r.note}` : ''}</span>
          </div>
          <IdChip id={r.id} label="Roster row ID" />
        </li>
      ))}
    </ul>
  );
}
export function RosterTab({ person, api }: TabProps) {
  const l = useLoad(() => api.personRoster(person.id), [api, person.id]);
  return (
    <Section title="Roster history">
      <LoadState busy={l.busy} error={l.error} onRetry={l.reload} message="Loading roster history" />
      {!l.busy && !l.error && <RosterList rows={l.data?.data ?? []} />}
    </Section>
  );
}

// ---------------- Audit ----------------
export function AuditTab({ person, api }: TabProps) {
  const [offset, setOffset] = useState(0);
  const l = useLoad(() => api.audit(person.id, offset), [api, person.id, offset]);
  const rows = l.data?.data ?? [];
  return (
    <Section title="Audit">
      <LoadState busy={l.busy} error={l.error} onRetry={l.reload} message="Loading the history" />
      {!l.busy && !l.error && (rows.length === 0 ? <p className={muted}>Nothing recorded yet.</p> : (
        <ul className="grid gap-2">
          {rows.map((a) => (
            <li key={a.id} className="grid gap-1 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{a.entity.replace(/_/g, ' ')} {a.action}</span><IdChip id={a.id} label="Audit ID" /></div>
              <span className={`text-sm ${muted}`}>{when(a.at)} by {a.actor ?? 'unknown'}</span>
              <code className="overflow-x-auto whitespace-pre-wrap text-xs">{JSON.stringify(a.changes)}</code>
            </li>
          ))}
        </ul>
      ))}
      <div className="flex gap-2">
        <button type="button" className={secondary} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Newer</button>
        <button type="button" className={secondary} disabled={rows.length < 50} onClick={() => setOffset(offset + 50)}>Older</button>
      </div>
    </Section>
  );
}
