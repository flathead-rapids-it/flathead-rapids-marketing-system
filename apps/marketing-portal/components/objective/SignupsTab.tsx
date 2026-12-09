'use client';

import { useCallback, useEffect, useState } from 'react';
import Wait from '../Wait';
import { Alert, input, primary } from '../ui';
import { KIND_LABEL, objErrorText, todayISO, valueText, type Item, type Objective, type SignupsView } from '../../lib/objectives';
import { signupProblem } from '../../lib/signups';
import { useObjApi, useRoles } from './useObjApi';
import { MetricLabel } from '../InfoIcon';

/** Signups as counts only: type how many signed up on a day, optionally for one post. No names, emails or ages. */
export default function SignupsTab({ objective, onChanged }: { objective: Objective; onChanged?: () => void }) {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [view, setView] = useState<SignupsView | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [qty, setQty] = useState('');
  const [day, setDay] = useState(todayISO());
  const [itemId, setItemId] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try {
      setView(await api.signups(objective.id));
    } catch (e) {
      setError(objErrorText(e, 'Could not load the signups.'));
    }
    try {
      setItems((await api.items(objective.id)).data);
    } catch {
      setItems([]); // the form still works without the post list
    }
  }, [api, objective.id]);
  useEffect(() => void load(), [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const p = signupProblem(qty, day);
    if (p.error) return setFormError(p.error);
    setBusy(true);
    setFormError(null);
    try {
      await api.addSignups(objective.id, { quantity: p.quantity, occurred_on: day, ...(itemId ? { item_id: itemId } : {}) });
      setSaved(`Added ${valueText(p.quantity)} for ${day}.`);
      setQty('');
      await load();
      onChanged?.();
    } catch (err) {
      setFormError(objErrorText(err, 'Could not save.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setFormError(null);
    try {
      await api.removeSignup(objective.id, id);
      setSaved('Entry removed.');
      await load();
    } catch (err) {
      setFormError(objErrorText(err, 'Could not remove it.'));
    } finally {
      setBusy(false);
    }
  }

  const itemLabel = (i: Item, n: number) => `${KIND_LABEL[i.kind]} ${n + 1}: ${(i.caption || 'No caption').slice(0, 40)}`;

  return (
    <section aria-label="Signups" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {error && <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} />}
      {!view && !error && <p aria-busy="true" role="status" className="text-sm">Loading…</p>}
      {view && (
        <div className="grid gap-1 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
          <p className="text-sm text-neutral-600 dark:text-neutral-400"><MetricLabel metric="signups" label="Signups" /> from {view.range.from} to {view.range.to}</p>
          <p className="text-3xl font-semibold tabular-nums">{valueText(view.total)}</p>
          {Object.keys(view.by_source).length > 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">{Object.entries(view.by_source).map(([s, n]) => `${valueText(n)} ${s}`).join(', ')}</p>}
        </div>
      )}

      {canWrite && (
        <form onSubmit={add} aria-label="Add signups" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
          <h3 className="font-semibold">Add signups</h3>
          <p className="text-neutral-600 dark:text-neutral-400">Type how many people signed up. Do not type names, emails or ages. Those stay in the registration system.</p>
          <label className="grid gap-1">How many<input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} className={`${input} w-full`} required /></label>
          <label className="grid gap-1">On which day<input type="date" value={day} max={todayISO()} onChange={(e) => setDay(e.target.value)} className={`${input} w-full`} required /></label>
          <label className="grid gap-1">Which post brought them (optional)
            <select value={itemId} onChange={(e) => setItemId(e.target.value)} className={`${input} w-full`}>
              <option value="">Not known</option>
              {items.map((i, n) => <option key={i.id} value={i.id}>{itemLabel(i, n)}</option>)}
            </select>
          </label>
          {formError && <Alert>{formError}</Alert>}
          {saved && !formError && <p role="status" className="text-green-800 dark:text-green-300">{saved}</p>}
          <button type="submit" disabled={busy} className={`${primary} self-start`}>{busy ? 'Saving…' : 'Add'}</button>
        </form>
      )}

      {view && view.recent.length > 0 && (
        <section aria-label="Recent entries" className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <h3 className="font-semibold">Recent entries</h3>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
            {view.recent.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-neutral-200 p-3 text-sm dark:border-neutral-800">
                <span><strong className="tabular-nums">{valueText(r.quantity)}</strong> on {r.occurred_on} · {r.source}</span>
                {canWrite && r.source === 'manual' && <button type="button" disabled={busy} onClick={() => void remove(r.id)} className="min-h-11 px-3 font-medium underline" aria-label={`Remove ${r.quantity} signups on ${r.occurred_on}`}>Remove</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="text-xs text-neutral-600 dark:text-neutral-400">Signups are typed in by hand for now. A connection to the registration system can fill this in later.</p>
    </section>
  );
}
