'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../Shell';
import { displayName, facesApi, type PersonCount } from '../../lib/faces-api';
import { usePeopleNames } from './usePeopleNames';

const input = 'min-h-11 min-w-0 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';

/** The most people the list shows at once; typing narrows it. */
export const PERSON_LIST_MAX = 8;

/** Pure: who to offer. Name or ID start matches, people already picked left out, most photos first (the server sends them that way). */
export function personChoices(all: PersonCount[], names: ReadonlyMap<string, { first_name: string; last_name: string }>, typed: string, picked: string[]): PersonCount[] {
  const t = typed.trim().toLowerCase();
  return all
    .filter((p) => !picked.includes(p.person_id))
    .filter((p) => {
      if (!t) return true;
      const n = names.get(p.person_id);
      return (n ? `${n.first_name} ${n.last_name}`.toLowerCase().includes(t) : false) || p.person_id.startsWith(t);
    })
    .slice(0, PERSON_LIST_MAX);
}

/**
 * "Person" filter for the Library: pick people who have a face attached (Faces page). Staff only.
 * If the list cannot load (not allowed, or Studio is down) nothing is shown, and the rest of the filters work as before.
 */
export default function PersonFilter({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const shared = useApi();
  const api = useMemo(() => facesApi(shared), [shared]);
  const [all, setAll] = useState<PersonCount[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    let live = true;
    api.people().then((r) => live && setAll(r.data)).catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [api]);
  const { names } = usePeopleNames(api, [...value, ...(all ?? []).map((p) => p.person_id)]);
  if (failed || (all && all.length === 0 && value.length === 0)) return null;
  const shown = personChoices(all ?? [], names, typed, value);
  return (
    <fieldset className="grid gap-1 text-sm">
      <legend className="mb-1">Person</legend>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1" aria-label="People in this filter">
          {value.map((id) => (
            <li key={id}>
              <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} aria-label={`Remove ${displayName(id, names)}`} className="min-h-11 rounded-full border border-brand px-3 text-sm font-medium">
                {displayName(id, names)} <span aria-hidden>×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Find a person" aria-label="Find a person" className={input} autoComplete="off" />
      {!all && <p className="text-neutral-600 dark:text-neutral-400">Loading people…</p>}
      {all && shown.length === 0 && <p className="text-neutral-600 dark:text-neutral-400">{typed ? 'Nobody matches.' : 'Everyone is picked.'}</p>}
      <ul className="grid gap-1">
        {shown.map((p) => (
          <li key={p.person_id}>
            <button type="button" onClick={() => { onChange([...value, p.person_id]); setTyped(''); }} className="min-h-11 w-full rounded-md border border-neutral-300 px-3 text-left dark:border-neutral-700">
              {displayName(p.person_id, names)} <span className="text-neutral-600 dark:text-neutral-400">({p.photos} photo{p.photos === 1 ? '' : 's'})</span>
            </button>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
