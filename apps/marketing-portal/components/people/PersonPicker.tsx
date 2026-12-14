'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../Shell';
import { field, muted, Labeled } from './parts';
import { fullName, peopleApi, type Person } from '../../lib/people-api';

/** Find a person by name and pick them. `onPick` gets the whole row. `playersOnly` hides adults. */
export default function PersonPicker({ label, onPick, playersOnly = false, exclude = [] }: { label: string; onPick: (p: Person) => void; playersOnly?: boolean; exclude?: string[] }) {
  const shared = useApi();
  const api = useMemo(() => peopleApi(shared), [shared]);
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Person[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) { setRows(null); setFailed(null); return; }
    let live = true;
    const t = setTimeout(() => {
      setBusy(true);
      api.people({ q, limit: 8, is_player: playersOnly ? 'true' : undefined }).then(
        (r) => { if (live) { setRows(r.data); setFailed(null); } },
        (e) => { if (live) setFailed((e as Error).message); },
      ).finally(() => { if (live) setBusy(false); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [text, api, playersOnly]);
  const shown = (rows ?? []).filter((p) => !exclude.includes(p.id));
  return (
    <div className="grid gap-2">
      <Labeled label={label}><input type="search" className={field} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type at least 2 letters" /></Labeled>
      {busy && <p role="status" className={`flex items-center gap-2 text-sm ${muted}`}><span aria-hidden className="size-4 rounded-full border-2 border-neutral-300 border-t-brand motion-safe:animate-spin" />Searching…</p>}
      {failed && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{failed}</p>}
      {rows && !busy && !shown.length && <p className={`text-sm ${muted}`}>Nobody found.</p>}
      {shown.length > 0 && (
        <ul className="grid gap-1">
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => { onPick(p); setText(''); setRows(null); }} className="min-h-11 w-full rounded-md border border-neutral-300 px-3 text-left dark:border-neutral-700">
                {fullName(p)}{p.birth_year ? ` (born ${p.birth_year})` : ''}{p.is_player ? ', player' : ''}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
