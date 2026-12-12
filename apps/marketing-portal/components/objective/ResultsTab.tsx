'use client';

import { useCallback, useEffect, useState } from 'react';
import { InfoIcon, MetricLabel } from '../InfoIcon';
import Wait from '../Wait';
import { setParams } from '../../lib/deeplink';
import {
  KIND_LABEL, KPI_STATUS_LABEL, barPct, kpiLine, objErrorText, targetText, valueText,
  type ItemNumbers, type Objective, type ScoreCard, type Scorecard,
} from '../../lib/objectives';
import { StatePill } from './ItemView';
import { useObjApi } from './useObjApi';

const statusTone = (s: ScoreCard['status']) =>
  s === 'met' || s === 'on_track' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
  : s === 'behind' ? 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
  : s === 'pending' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
  : 'bg-neutral-100 dark:bg-neutral-900';

function Card({ c }: { c: ScoreCard }) {
  const bar = barPct(c);
  return (
    <li className="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <p className="flex items-start justify-between gap-2 text-sm text-neutral-600 dark:text-neutral-400">
        <span className="min-w-0 break-words">{c.label}{c.is_primary ? ' (main KPI)' : ''}</span>
        <InfoIcon metric={c.metric} label={c.label} />
      </p>
      <p className="text-3xl font-semibold tabular-nums" aria-label={`${c.label}: ${valueText(c.value)}`}>{c.error ? 'Could not load' : valueText(c.value)}</p>
      {bar !== null && (
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={bar} aria-label={`${c.label} progress`} className="h-2 w-full overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
          <div className="h-full bg-brand" style={{ width: `${bar}%` }} />
        </div>
      )}
      <p className="flex flex-wrap items-center gap-2 text-sm">
        {c.status === 'unavailable' && !c.error ? (
          <span className="break-words text-neutral-600 dark:text-neutral-400">{kpiLine(c)}</span>
        ) : (
          <>
            <span className={`rounded px-2 py-0.5 text-xs font-medium ${statusTone(c.status)}`}>{KPI_STATUS_LABEL[c.status]}</span>
            <span className="break-words text-neutral-600 dark:text-neutral-400">{targetText(c)}</span>
          </>
        )}
      </p>
      {c.note && <p className="break-words text-xs text-neutral-600 dark:text-neutral-400">{c.note}</p>}
      {c.by_source && Object.keys(c.by_source).length > 0 && (
        <p className="text-xs text-neutral-600 dark:text-neutral-400">{Object.entries(c.by_source).map(([s, n]) => `${valueText(n)} ${s}`).join(', ')}</p>
      )}
      {c.as_of && <p className="text-xs text-neutral-500">As of {c.as_of}</p>}
      {c.status === 'pending' && <p className="text-xs text-neutral-600 dark:text-neutral-400">Meta numbers take a few days to settle.</p>}
    </li>
  );
}

const SHOWN: [string, string][] = [['views', 'Views'], ['reach', 'Reach'], ['interactions_std', 'Interactions'], ['link_clicks', 'Link clicks']];

/** How the objective is doing: each KPI against its target, then the numbers of each post. */
export default function ResultsTab({ objective }: { objective: Objective }) {
  const api = useObjApi();
  const [card, setCard] = useState<Scorecard | null>(null);
  const [items, setItems] = useState<ItemNumbers[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [itemsError, setItemsError] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setCard(await api.scorecard(objective.id));
    } catch (e) {
      setError(objErrorText(e, 'Could not load the results.'));
    }
    try {
      setItems((await api.itemNumbers(objective.id)).data);
      setItemsError(false);
    } catch {
      setItems([]);
      setItemsError(true); // the scorecard may still show
    }
  }, [api, objective.id]);
  useEffect(() => void load(), [load]);

  return (
    <section aria-label="Results" className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {error && <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} />}
      {!card && !error && <p aria-busy="true" role="status" className="text-sm">Loading the results…</p>}
      {card && !card.analytics_ok && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">The numbers could not be loaded right now. Everything else on this objective still works.</p>}
      {card && card.data.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">Add a KPI on the Goals tab to see progress here.</p>}
      {card && card.data.length > 0 && <ul className="grid gap-3 sm:grid-cols-2" aria-label="KPIs">{card.data.map((c) => <Card key={c.kpi_id} c={c} />)}</ul>}

      <section aria-label="Posts" className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <h3 className="font-semibold">Each post</h3>
        {!items && <Wait active message="Loading the results" scroll={false} />}
        {itemsError && <p className="text-sm text-neutral-600 dark:text-neutral-400">The numbers of each post could not be loaded.</p>}
        {items?.length === 0 && !itemsError && <p className="text-sm text-neutral-600 dark:text-neutral-400">No posts yet.</p>}
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {items?.map((i) => (
            <li key={i.item_id}>
              <button type="button" onClick={() => setParams({ tab: 'posts', item: i.item_id }, 'push')} className="grid min-h-14 w-full gap-2 rounded-lg border border-neutral-200 p-3 text-left dark:border-neutral-800">
                <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{KIND_LABEL[i.kind]}</span><StatePill state={i.state} /><span className="min-w-0 truncate text-sm text-neutral-600 dark:text-neutral-400">{i.caption || 'No caption'}</span></span>
                {i.n_objects === 0 ? (
                  <span className="text-sm text-neutral-500">{i.state === 'posted' ? 'Numbers appear about an hour after it goes live.' : 'Not posted yet.'}</span>
                ) : (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-4">
                    {SHOWN.map(([m, l]) => (<div key={m}><dt className="text-xs text-neutral-500"><MetricLabel metric={m} label={l} /></dt><dd className="tabular-nums">{valueText(i.metrics[m]?.value ?? null)}</dd></div>))}
                  </dl>
                )}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <p className="text-xs text-neutral-600 dark:text-neutral-400">Numbers from Meta keep changing for a few days after a post goes out and are final after 90 days. Reach adds up each post&apos;s own reach, so a person who saw two posts counts twice.</p>
      <a href={`/measure/campaign/?id=${encodeURIComponent(objective.id)}`} className="inline-flex min-h-11 items-center self-start font-medium text-brand underline dark:text-sky-400">More numbers in Measure</a>
    </section>
  );
}
