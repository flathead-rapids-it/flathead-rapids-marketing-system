'use client';

import { useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { pushToast } from '../../lib/toast';
import { Badge, LoadState, Labeled, NotFoundPanel, PeoplePage, card, field, muted, useLoad } from './parts';
import { peopleApi, type Season } from '../../lib/people-api';

const todayIso = () => new Date().toISOString().slice(0, 10);

export function SeasonRow({ s, today, onEdit }: { s: Season; today: string; onEdit: () => void }) {
  const now = s.starts_on <= today && today <= s.ends_on;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2"><span className="text-lg font-medium">{s.name}</span>{now && <Badge tone="ok">Now</Badge>}</div>
        <span className={`text-sm ${muted}`}>{s.starts_on} to {s.ends_on}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={s.id} label="Season ID" />
        <a href={`/people/teams/?season=${encodeURIComponent(s.id)}`} className={`${secondary} inline-flex items-center`}>Teams</a>
        <button type="button" className={secondary} onClick={onEdit}>Edit</button>
      </div>
    </li>
  );
}

export function SeasonForm({ initial, busy, error, onSave, onCancel }: { initial?: Season; busy: boolean; error: string | null; onSave: (b: { name: string; starts_on: string; ends_on: string }) => void; onCancel?: () => void }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [from, setFrom] = useState(initial?.starts_on ?? '');
  const [to, setTo] = useState(initial?.ends_on ?? '');
  const bad = !name.trim() || !from || !to || to < from;
  return (
    <form className={card} aria-label={initial ? 'Edit season' : 'Add a season'} onSubmit={(e) => { e.preventDefault(); if (!bad) onSave({ name: name.trim(), starts_on: from, ends_on: to }); }}>
      <h2 className="text-lg font-semibold">{initial ? `Edit ${initial.name}` : 'Add a season'}</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <Labeled label="Name"><input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Spring 2027" /></Labeled>
        <Labeled label="First day"><input type="date" className={field} value={from} onChange={(e) => setFrom(e.target.value)} /></Labeled>
        <Labeled label="Last day"><input type="date" className={field} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Labeled>
      </div>
      {to && from && to < from && <p role="alert" className="text-sm text-red-700 dark:text-red-300">The last day cannot be before the first day.</p>}
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={bad}>{initial ? 'Save season' : 'Add season'}</BusyButton>
        {onCancel && <button type="button" className={secondary} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

export default function SeasonsPage() {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [editId, setEdit] = useQueryParam('edit');
  const list = useLoad(() => api.seasons(), [api]);
  const rows = list.data?.data ?? [];
  const editing = editId ? rows.find((s) => s.id === editId) ?? null : null;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  useReveal(formRef, editId);

  async function save(b: { name: string; starts_on: string; ends_on: string }) {
    setBusy(true); setErr(null);
    try {
      if (editing) await api.updateSeason(editing.id, b); else await api.createSeason(b);
      pushToast({ text: editing ? 'Season saved.' : 'Season added.' });
      setEdit(null); list.reload();
    } catch (e) { setErr(msg(e, 'Could not save this season.')); } finally { setBusy(false); }
  }
  const today = todayIso();
  return (
    <PeoplePage title="Seasons" linkParams={{ edit: editId }} actions={<a href="/people/" className={`${secondary} inline-flex items-center`}>All people</a>}>
      <p className={muted}>A season is a stretch of dates. Seasons can overlap, for example spring and futsal. Teams belong to one season.</p>
      <LoadState busy={list.busy} error={list.error} onRetry={list.reload} message="Loading seasons" />
      {editId && !list.busy && !list.error && !editing && <NotFoundPanel what="season" id={editId} backHref="/people/seasons/" backLabel="Back to Seasons" />}
      {!list.busy && !list.error && (rows.length === 0 ? <p className={`${card} ${muted}`}>No seasons yet. Add the first one below.</p> : (
        <ul className="grid gap-2">{rows.map((s) => <SeasonRow key={s.id} s={s} today={today} onEdit={() => { setErr(null); setEdit(s.id, 'push'); }} />)}</ul>
      ))}
      <div ref={formRef} className="grid"><SeasonForm key={editing?.id ?? 'new'} initial={editing ?? undefined} busy={busy} error={err} onSave={save} onCancel={editing ? () => setEdit(null) : undefined} /></div>
    </PeoplePage>
  );
}
