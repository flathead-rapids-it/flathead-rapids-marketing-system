'use client';

import { useEffect, useRef, useState } from 'react';
import Wait from '../Wait';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { Alert, BusyButton, input } from '../ui';
import { newObjectiveProblem, objErrorText, parseTarget, todayISO, type Objective, type Template } from '../../lib/objectives';
import { useObjApi } from './useObjApi';
import { MetricLabel } from '../InfoIcon';
import TargetHelp from './TargetHelp';

type Row = { metric: string; label: string; target: string };

/** Pick a template, say what you want to reach, set the dates, and edit the KPIs ("what we measure"). Saves a draft. */
export default function NewObjective({ onCreated, onCancel }: { onCreated: (o: Objective) => void; onCancel: () => void }) {
  const api = useObjApi();
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [tpl, setTpl] = useState<Template | null>(null);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [start, setStart] = useState(todayISO());
  const [end, setEnd] = useState('');
  const [ongoing, setOngoing] = useState(true);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useReveal(errorRef, error);

  useEffect(() => {
    let live = true;
    api.templates().then((r) => live && setTemplates(r.data)).catch((e) => live && (setTemplates([]), setError(objErrorText(e, 'Could not load the templates.'))));
    return () => { live = false; };
  }, [api]);

  function pick(t: Template) {
    setTpl(t);
    setOngoing(t.ongoing);
    setRows(t.kpis.map((k) => ({ metric: k.metric, label: k.label, target: '' })));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!tpl) return setError('Pick what kind of objective this is.');
    const problem = newObjectiveProblem({ name, goal, start, end, ongoing });
    if (problem) return setError(problem);
    const kpis = [];
    for (const [i, r] of rows.entries()) {
      const target = parseTarget(r.target);
      if (target === undefined) return setError(`The target for ${r.label} must be a number, or empty.`);
      // An objective with no end date never finishes, so a target there is per week (last 7 days).
      kpis.push({ metric: r.metric, label: r.label, target_value: target, is_primary: i === 0, ...(ongoing && target !== null ? { period: 'week' } : {}) });
    }
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.create({ name: name.trim(), objective_type: tpl.objective_type, goal_statement: goal.trim(), start_date: start, end_date: ongoing ? null : end, kpis }));
    } catch (err) {
      setError(objErrorText(err, 'Could not create the objective.'));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} aria-label="New objective" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <h2 className="text-lg font-semibold">New objective</h2>
      <fieldset className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <legend className="mb-1 text-sm">What do you want to do?</legend>
        {templates === null && <Wait active message="Loading the templates" scroll={false} />}
        <ul className="grid gap-2 sm:grid-cols-2">
          {templates?.map((t) => (
            <li key={t.key}>
              <button
                type="button"
                onClick={() => pick(t)}
                aria-pressed={tpl?.key === t.key}
                className={`grid min-h-14 w-full gap-1 rounded-lg border p-3 text-left ${tpl?.key === t.key ? 'border-brand ring-2 ring-brand' : 'border-neutral-200 dark:border-neutral-800'}`}
              >
                <span className="font-medium">{t.label}</span>
                <span className="break-words text-xs text-neutral-600 dark:text-neutral-400">{t.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      </fieldset>

      {tpl && (
        <>
          <label className="grid gap-1 text-sm">
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} className={`${input} w-full`} maxLength={200} required />
          </label>
          <label className="grid gap-1 text-sm">
            What do you want to reach?
            <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={2} maxLength={500} placeholder={tpl.hint} className={`${input} w-full py-2`} required />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">
              Starts
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={`${input} w-full`} required />
            </label>
            <label className="grid gap-1 text-sm">
              Ends
              <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} disabled={ongoing} className={`${input} w-full`} />
            </label>
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={ongoing} onChange={(e) => setOngoing(e.target.checked)} className="size-5" />
            No end date (keeps going)
          </label>

          <fieldset className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <legend className="mb-1 text-sm">KPIs: what we measure. A target is optional.{ongoing ? ' With no end date, a target counts per week (last 7 days).' : ''}</legend>
            {rows.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No KPIs yet. You can add them after you save.</p>}
            {rows.map((r, i) => (
              <div key={r.metric} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                <label className="grid gap-1 text-sm">
                  <span className="inline-flex items-center gap-1 break-words"><MetricLabel metric={r.metric} label={r.label} />{i === 0 ? ' (main KPI)' : ''}</span>
                  <input inputMode="decimal" value={r.target} onChange={(e) => setRows((l) => l.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))} placeholder="Target (optional)" className={`${input} w-full`} />
                </label>
                <button type="button" onClick={() => setRows((l) => l.filter((_, j) => j !== i))} className="min-h-11 px-3 font-medium underline" aria-label={`Remove ${r.label}`}>Remove</button>
                <div className="col-span-2"><TargetHelp metric={r.metric} period={ongoing ? 'week' : 'objective'} templateKey={tpl?.key} plan={{ start_date: start, end_date: ongoing || !end ? null : end, items: [] }} onUse={(n) => setRows((l) => l.map((x, j) => (j === i ? { ...x, target: String(n) } : x)))} /></div>
              </div>
            ))}
          </fieldset>
        </>
      )}

      {error && <div ref={errorRef} className={REVEAL_MARGIN}><Alert>{error}</Alert></div>}
      <div className="sticky bottom-[var(--tabbar-h)] z-10 -mx-4 flex gap-2 border-t border-neutral-200 bg-white/95 px-4 py-2 md:static md:mx-0 md:border-0 md:bg-transparent md:p-0 dark:border-neutral-800 dark:bg-neutral-950/95 md:dark:bg-transparent">
        <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!tpl} aria-describedby={tpl ? undefined : 'new-obj-why'}>Save draft</BusyButton>
        {!tpl && <p id="new-obj-why" className="text-sm text-neutral-600 dark:text-neutral-400">Pick a template to save.</p>}
        <button type="button" onClick={onCancel} className="min-h-11 px-3 font-medium underline">Cancel</button>
      </div>
    </form>
  );
}
