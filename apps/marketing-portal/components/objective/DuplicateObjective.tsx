'use client';

import { useState } from 'react';
import { Alert, input, primary, secondary } from '../ui';
import { objErrorText, todayISO, type Objective } from '../../lib/objectives';
import { duplicateProblem, planDuplicate } from '../../lib/duplicateObjective';
import { useObjApi } from './useObjApi';

/** Copy an objective to a new start date. Posts come over as drafts; nothing is approved or scheduled. */
export default function DuplicateObjective({ source, onCreated, onCancel }: { source: Objective; onCreated: (o: Objective) => void; onCancel: () => void }) {
  const api = useObjApi();
  const [start, setStart] = useState(todayISO());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function copy(e: React.FormEvent) {
    e.preventDefault();
    const problem = duplicateProblem(start);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    let made: Objective | null = null;
    try {
      const [full, items] = await Promise.all([api.get(source.id), api.items(source.id)]);
      const plan = planDuplicate(full, full.kpis ?? [], items.data, start);
      made = await api.create(plan.objective);
      for (const [n, it] of plan.items.entries()) {
        setProgress(`Copying post ${n + 1} of ${plan.items.length}…`);
        const added = await api.createItem(made.id, it.body);
        for (const v of it.photos) await api.addPhoto(made.id, added.id, v);
        if (it.reelRenderId) await api.setReel(made.id, added.id, it.reelRenderId);
      }
      onCreated(made);
    } catch (err) {
      const where = made ? ' The copy was started: open it from the list to see what came over.' : '';
      setError(`${objErrorText(err, 'Could not copy the objective.')}${where}`);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={copy} aria-label="Duplicate objective" className="grid max-w-xl grid-cols-[minmax(0,1fr)] gap-3">
      <h2 className="text-lg font-semibold">Duplicate “{source.name}”</h2>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        The copy is a draft in practice mode. Every post comes over as a draft with the same text, with photos and Reels linked.
        Nothing is approved or scheduled.
      </p>
      <label className="grid gap-1 text-sm font-medium">New start date
        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={`${input} max-w-xs`} required />
      </label>
      <p className="text-xs text-neutral-500">The end date and KPI dates move by the same number of days.</p>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy} className={primary}>{busy ? 'Copying…' : 'Make the copy'}</button>
        <button type="button" disabled={busy} onClick={onCancel} className={secondary}>Cancel</button>
        <span aria-live="polite" className="text-sm text-neutral-600 dark:text-neutral-400">{progress}</span>
      </div>
    </form>
  );
}
