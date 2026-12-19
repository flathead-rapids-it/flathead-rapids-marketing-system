'use client';

import { useCallback } from 'react';
import { MetricLabel } from '../InfoIcon';
import IdChip from '../IdChip';
import { useObjApi } from '../objective/useObjApi';
import { useLivePoll } from '../../lib/livePoll';
import { cardsOf, kpiErrorText } from '../../lib/today';
import { KIND_LABEL, kpiLine, valueText, type ItemNumbers, type Scorecard } from '../../lib/objectives';

const SHOWN: [string, string][] = [['views', 'Views'], ['reach', 'Reach'], ['interactions_std', 'Interactions'], ['link_clicks', 'Link clicks']];
const RESULTS_MS = 60_000;

type Loaded = { card: Scorecard; items: ItemNumbers[] | null };

/** The main KPI and the numbers of the 3 latest posted posts of one objective. Refreshes every 60 s while the page is open. */
export default function Results({ objectiveId, name }: { objectiveId: string; name: string }) {
  const api = useObjApi();
  const fetcher = useCallback(async (): Promise<Loaded> => {
    const card = await api.scorecard(objectiveId);
    const items = await api.itemNumbers(objectiveId).then((r) => r.data).catch(() => null); // the scorecard may still show
    return { card, items };
  }, [api, objectiveId]);
  const { data, error, refresh } = useLivePoll(fetcher, { slowMs: RESULTS_MS });

  const cards = cardsOf(data?.card);
  const kpi = cards.find((c) => c.is_primary) ?? cards[0];
  const posted = (data?.items ?? []).filter((i) => i.state === 'posted').slice(-3).reverse();

  return (
    <article aria-label={`Results: ${name}`} className="grid grid-cols-[minmax(0,1fr)] gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="break-words font-semibold">{name}</h3>
      {!data && !error && <p role="status" className="text-sm">Loading the results…</p>}
      {!data && error && <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-800 dark:text-red-200">Could not load the results. {error}<button type="button" onClick={refresh} className="min-h-11 rounded-md border border-neutral-300 px-3 font-medium dark:border-neutral-700">Try again</button></p>}
      {data && !data.card.analytics_ok && <p className="text-sm text-amber-900 dark:text-amber-100">The numbers could not be loaded right now.</p>}
      {data && !kpi && <p className="text-sm text-neutral-600 dark:text-neutral-400">No KPI yet. Add one on the objective&apos;s Goals tab.</p>}
      {kpi && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
          <p className="text-sm text-neutral-600 dark:text-neutral-400"><MetricLabel metric={kpi.metric} label={kpi.label} /></p>
          <p className="text-3xl font-semibold tabular-nums">{kpi.error ? '—' : valueText(kpi.value)}</p>
          {kpi.error ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-800 dark:text-red-200">{kpiErrorText(kpi.error)}<button type="button" onClick={refresh} className="min-h-11 rounded-md border border-neutral-300 px-3 font-medium dark:border-neutral-700">Try again</button></p>
          ) : (
            <p className="break-words text-sm">{kpiLine(kpi)}</p>
          )}
          {kpi.status === 'pending' && <p className="text-xs text-neutral-600 dark:text-neutral-400">Meta numbers take a few days to settle.</p>}
        </div>
      )}
      {data && posted.length > 0 && (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2" aria-label="Latest posts">
          {posted.map((i) => (
            <li key={i.item_id} className="grid grid-cols-[minmax(0,1fr)] gap-1 border-t border-neutral-200 pt-2 dark:border-neutral-800">
              <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm"><span className="font-medium">{KIND_LABEL[i.kind]}</span><span className="min-w-0 max-w-full truncate text-neutral-600 dark:text-neutral-400">{i.caption || 'No caption'}</span><IdChip id={i.item_id} label="Post ID" /></p>
              {i.n_objects === 0 ? (
                <p className="text-sm text-neutral-500">Numbers appear about an hour after it goes live.</p>
              ) : (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-4">
                  {SHOWN.map(([m, l]) => (<div key={m}><dt className="text-xs text-neutral-500"><MetricLabel metric={m} label={l} /></dt><dd className="tabular-nums">{valueText(i.metrics[m]?.value ?? null)}</dd></div>))}
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}
      <a href={`/measure/campaign/?id=${encodeURIComponent(objectiveId)}`} className="inline-flex min-h-11 items-center self-start font-medium text-brand underline dark:text-sky-400">More numbers in Measure</a>
    </article>
  );
}
