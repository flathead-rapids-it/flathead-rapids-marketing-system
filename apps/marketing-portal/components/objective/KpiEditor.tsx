'use client';

import { useEffect, useMemo, useState } from 'react';
import { Alert, input, primary, secondary } from '../ui';
import { objErrorText, parseTarget, valueText, type Kpi, type Objective } from '../../lib/objectives';
import { useObjApi } from './useObjApi';
import { InfoIcon, MetricLabel } from '../InfoIcon';
import TargetHelp from './TargetHelp';

const METRICS: [string, string][] = [
  ['reach', 'Reach'], ['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares'], ['saves', 'Saves'], ['link_clicks', 'Link clicks'], ['signups', 'Signups'],
];
const PERIOD_LABEL = { objective: 'Whole objective', week: 'Per week (last 7 days)', month: 'Per month (last 30 days)' } as const;

/** The KPIs ("what we measure") of an objective: add, set or clear a target, choose the main one, remove. */
export default function KpiEditor({ objective, editable, onChanged }: { objective: Objective; editable: boolean; onChanged: () => void }) {
  const api = useObjApi();
  const kpis = objective.kpis ?? [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [metric, setMetric] = useState('');
  const [target, setTarget] = useState('');
  const [by, setBy] = useState('');
  const [period, setPeriod] = useState<Kpi['period']>('objective');
  const [editing, setEditing] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState('');
  const [planned, setPlanned] = useState<{ kind: 'image' | 'reel'; channels: ('facebook' | 'instagram')[] }[]>([]);
  useEffect(() => {
    let live = true;
    api.items(objective.id).then((r) => live && setPlanned(r.data.filter((i) => i.state !== 'rejected').map((i) => ({ kind: i.kind, channels: i.channels })))).catch(() => undefined);
    return () => { live = false; };
  }, [api, objective.id]);
  const plan = useMemo(() => ({ start_date: objective.start_date, end_date: objective.end_date, items: planned }), [objective.start_date, objective.end_date, planned]);
  const free = METRICS.filter(([m]) => !kpis.some((k) => k.metric === m));

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setAdding(false);
      setEditing(null);
      onChanged();
    } catch (e) {
      setError(objErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  function add(e: React.FormEvent) {
    e.preventDefault();
    const t = parseTarget(target);
    if (!metric) return setError('Pick what to measure.');
    if (t === undefined) return setError('The target must be a number, or empty.');
    const label = METRICS.find(([m]) => m === metric)![1];
    void run(() => api.addKpi(objective.id, { metric, label, target_value: t, target_by: by || null, period, is_primary: kpis.length === 0 }));
  }

  function saveTarget(k: Kpi) {
    const t = parseTarget(editTarget);
    if (t === undefined) return setError('The target must be a number, or empty.');
    void run(() => api.updateKpi(objective.id, k.id, { target_value: t }));
  }

  return (
    <section aria-label="KPIs" className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h3 className="font-semibold">KPIs <span className="text-sm font-normal text-neutral-600 dark:text-neutral-400">what we measure</span></h3>
      {kpis.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No KPIs yet. Add one to see progress on the Results tab.</p>}
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {kpis.map((k) => (
          <li key={k.id} className="grid gap-2 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-words font-medium"><MetricLabel metric={k.metric} label={k.label} /></span>
              {k.is_primary && <span className="rounded bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-900 dark:bg-sky-900 dark:text-sky-100">Main KPI</span>}
            </div>
            <p className="break-words text-neutral-600 dark:text-neutral-400">
              {k.target_value === null ? 'No target (just track it)' : `Target ${valueText(k.target_value)}${k.target_by ? ` by ${k.target_by}` : ''}`} · {PERIOD_LABEL[k.period]}
            </p>
            {editable && editing !== k.id && (
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => { setEditing(k.id); setEditTarget(k.target_value === null ? '' : String(k.target_value)); }} className={secondary}>Set target</button>
                {!k.is_primary && <button type="button" disabled={busy} onClick={() => void run(() => api.updateKpi(objective.id, k.id, { is_primary: true }))} className={secondary}>Make main KPI</button>}
                <button type="button" disabled={busy} onClick={() => void run(() => api.removeKpi(objective.id, k.id))} className="min-h-11 px-3 font-medium underline">Remove</button>
              </div>
            )}
            {editing === k.id && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1">Target (empty = no target)<input inputMode="decimal" value={editTarget} onChange={(e) => setEditTarget(e.target.value)} className={`${input} w-40`} autoFocus /></label>
                <button type="button" disabled={busy} onClick={() => saveTarget(k)} className={primary}>Save</button>
                <button type="button" onClick={() => setEditing(null)} className="min-h-11 px-3 font-medium underline">Cancel</button>
                <div className="basis-full"><TargetHelp metric={k.metric} period={k.period} plan={plan} onUse={(n) => setEditTarget(String(n))} /></div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {editable && !adding && free.length > 0 && <button type="button" onClick={() => setAdding(true)} className={`${secondary} self-start`}>Add a KPI</button>}
      {adding && (
        <form onSubmit={add} aria-label="Add a KPI" className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
          <span className="flex items-center gap-1">What to measure{metric && <InfoIcon metric={metric} label={METRICS.find(([m]) => m === metric)![1]} />}</span>
          <label className="grid gap-1"><span className="sr-only">What to measure</span>
            <select value={metric} onChange={(e) => setMetric(e.target.value)} className={`${input} w-full`} required>
              <option value="">Choose…</option>
              {free.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
            </select>
          </label>
          <label className="grid gap-1">Target (optional)<input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} className={`${input} w-full`} /></label>
          {metric && <TargetHelp metric={metric} period={period} plan={plan} onUse={(n) => setTarget(String(n))} />}
          <label className="grid gap-1">By (optional)<input type="date" value={by} onChange={(e) => setBy(e.target.value)} className={`${input} w-full`} /></label>
          <label className="grid gap-1">Counted over
            <select value={period} onChange={(e) => setPeriod(e.target.value as Kpi['period'])} className={`${input} w-full`}>
              {(Object.keys(PERIOD_LABEL) as Kpi['period'][]).map((p) => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}
            </select>
          </label>
          <div className="flex gap-2"><button type="submit" disabled={busy} className={primary}>{busy ? 'Adding…' : 'Add KPI'}</button><button type="button" onClick={() => setAdding(false)} className="min-h-11 px-3 font-medium underline">Cancel</button></div>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
    </section>
  );
}
