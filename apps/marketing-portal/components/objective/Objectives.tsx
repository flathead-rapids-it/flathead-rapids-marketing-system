'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Wait from '../Wait';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { BusyButton, input, primary } from '../ui';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { setParams } from '../../lib/deeplink';
import { WAIT_NOTICE_MS } from '../../lib/pageError';
import Skeleton from '../Skeleton';
import { CHIP_CLASS, exactTime, objErrorText, objectiveTone, objectiveWord, plainDate, type Objective, type ObjectiveStatus } from '../../lib/objectives';
import { LIST_FILTERS, LIST_PAGE, STAGE_LABEL, hasMore, listCountText, listFilterOf, listStage, matchesQuery, mergePage, needsWorkLine, type Stage } from '../../lib/objectiveFlow';
import DuplicateObjective from './DuplicateObjective';
import NewObjective from './NewObjective';
import ObjectiveDetail from './ObjectiveDetail';
import { useObjApi, useRoles } from './useObjApi';

/** The one status chip: same words and colours on the list card and in the detail header. Plain grey, never a button look. */
export function StatusChip({ status, stage }: { status: ObjectiveStatus; stage: Stage }) {
  const word = objectiveWord(status, STAGE_LABEL[stage]);
  return <span data-status-chip className={`rounded px-2 py-0.5 text-xs font-medium ${CHIP_CLASS[objectiveTone(status, word)]}`}>{word}</span>;
}

/**
 * The Objectives page. State lives in the address so a link can be shared and reloaded:
 *   ?id=<objective> opens one, ?new=1 the new form, ?status=<filter> filters the list. Detail adds ?tab= and ?item=.
 */
export default function Objectives() {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [selected] = useQueryParam('id');
  const [newParam] = useQueryParam('new');
  const [statusParam] = useQueryParam('status');
  const [qParam] = useQueryParam('oq');
  const status = listFilterOf(statusParam);
  const q = qParam ?? '';
  const [list, setList] = useState<Objective[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [dupParam] = useQueryParam('dup');
  const [fetched, setFetched] = useState<Objective | null>(null);
  const rightRef = useRef<HTMLElement>(null);
  // The open objective knows its exact stage; its card shows that word too so the two never disagree.
  const [exact, setExact] = useState<{ id: string; stage: Stage } | null>(null);
  const creating = newParam === '1' && canWrite && !selected;
  const source = list.find((o) => o.id === selected) ?? (fetched?.id === selected ? fetched : undefined);
  const duplicating = dupParam === '1' && canWrite;
  const showRight = creating || !!selected;
  const open = () => setParams({ id: null, new: null, dup: null, tab: null, item: null }, 'push');
  useReveal(rightRef, showRight && (selected ?? 'new'));

  const query = (offset: number) => `limit=${LIST_PAGE}&offset=${offset}${status ? `&status=${encodeURIComponent(status)}` : ''}`;
  /** `reset` shows the first page again (new filter, Try again). Otherwise the first page is merged in so loaded rows stay. */
  const load = useCallback(async (reset = true) => {
    if (reset) { setLoading(true); setList([]); }
    setError(null);
    try {
      const r = await api.list(query(0));
      setList((l) => (reset ? r.data : mergePage(l, r.data).sort((x, y) => y.created_at.localeCompare(x.created_at))));
      setTotal(r.total);
    } catch (e) {
      setError(objErrorText(e, 'Could not load objectives.'));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, status]);
  useEffect(() => void load(), [load]);

  async function more() {
    setMoreBusy(true);
    setMoreError(null);
    try {
      const r = await api.list(query(list.length));
      setList((l) => mergePage(l, r.data));
      setTotal(r.total);
    } catch (e) {
      setMoreError(objErrorText(e, 'Could not load more objectives.'));
    } finally {
      setMoreBusy(false);
    }
  }
  useEffect(() => {
    if (!selected || !canWrite || list.some((o) => o.id === selected)) return;
    let live = true;
    api.get(selected).then((o) => live && setFetched(o)).catch(() => undefined);
    return () => { live = false; };
  }, [api, selected, canWrite, list]);
  useEffect(() => {
    if (!loading) return setSlow(false);
    const t = setTimeout(() => setSlow(true), WAIT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [loading]);

  const shown = list.filter((o) => matchesQuery(o, q));

  return (
    <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section aria-label="Objectives" className={`shrink-0 border-neutral-200 p-4 lg:w-80 lg:border-r dark:border-neutral-800 ${showRight ? 'hidden lg:block' : ''}`}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">Objectives</h1>
          {canWrite && <button type="button" onClick={() => setParams({ new: '1', id: null, tab: null, item: null }, 'push')} className={`${primary} whitespace-nowrap`}>New objective</button>}
        </div>
        <input type="search" aria-label="Search objectives" placeholder="Search name, goal or ID" value={q} onChange={(e) => setParams({ oq: e.target.value || null })} className={`${input} mb-3 w-full`} />
        <div role="group" aria-label="Show" className="mb-3 flex flex-wrap gap-2">
          {LIST_FILTERS.map((f) => (
            <button key={f.value} type="button" aria-pressed={status === f.value} onClick={() => setParams({ status: f.value || null })}
              className={`min-h-11 rounded-full border px-4 text-sm ${status === f.value ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>{f.label}</button>
          ))}
        </div>
        {error ? (
          <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} className="mb-2" />
        ) : (
          <>
            <p aria-live="polite" className="mb-2 text-sm text-neutral-600 dark:text-neutral-400">{loading ? 'Loading…' : listCountText(shown.length, list.length, total, q)}</p>
            <Wait active={loading && slow} message="Loading objectives" usually="This is taking longer than usual." scroll={false} className="mb-2" />
            {loading && !slow && <Skeleton label="Loading objectives" rows={4} card className="mb-2" />}
          </>
        )}
        {!loading && !error && shown.length === 0 && (q.trim() || status) && (
          <p className="mb-2 text-sm">No objectives match. <button type="button" onClick={() => setParams({ oq: null, status: null })} className="min-h-11 font-medium underline">Clear search and filter</button></p>
        )}
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {shown.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => setParams({ id: o.id, new: null, dup: null, tab: null, item: null }, 'push')} aria-current={selected === o.id ? 'true' : undefined}
                className={`grid min-h-14 w-full gap-1 rounded-lg border p-3 text-left ${selected === o.id ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'}`}>
                <span className="break-words font-medium">{o.name}</span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                  <StatusChip status={o.status} stage={exact?.id === o.id ? exact.stage : listStage(o)} />
                  <span>{o.item_count ?? 0} posts</span>
                </span>
                {needsWorkLine(o) && <span className="text-xs font-medium text-amber-700 dark:text-amber-300">{needsWorkLine(o)}</span>}
                <span title={`Created ${exactTime(o.created_at)}`} className="truncate text-xs text-neutral-500">{o.primary_kpi ? `Main KPI: ${o.primary_kpi}` : 'No KPIs yet'} · {o.end_date ? `ends ${plainDate(o.end_date)}` : 'no end date'}</span>
              </button>
            </li>
          ))}
        </ul>
        {!loading && !error && hasMore(list.length, total) && (
          <div className="mt-3 grid justify-items-start gap-2">
            <BusyButton variant="secondary" busy={moreBusy} busyLabel="Loading more…" onClick={() => void more()}>Show more</BusyButton>
            {q.trim() && <p className="text-xs text-neutral-600 dark:text-neutral-400">Search looks only at the {list.length} loaded. Show more to look further.</p>}
            {moreError && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{moreError}</p>}
          </div>
        )}
      </section>

      {showRight && (
        <section ref={rightRef} aria-label={creating ? 'New objective' : 'Objective'} className={`${REVEAL_MARGIN} min-w-0 flex-1 p-4 focus:outline-none`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 empty:hidden lg:justify-end">
            <button type="button" onClick={open} className="min-h-11 font-medium underline lg:hidden">← All objectives</button>
            {!creating && !duplicating && canWrite && source && <button type="button" onClick={() => setParams({ dup: '1' })} className="min-h-11 rounded-lg border border-neutral-300 px-4 text-sm font-medium dark:border-neutral-700">Duplicate objective</button>}
          </div>
          {creating ? (
            <NewObjective onCancel={open} onCreated={(o) => { setParams({ id: o.id, new: null, tab: 'posts' }, 'push'); void load(false); }} />
          ) : (
            duplicating && source ? (
              <DuplicateObjective source={source} onCancel={() => setParams({ dup: null })}
                onCreated={(o) => { setParams({ id: o.id, dup: null, tab: null, item: null }, 'push'); void load(false); }} />
            ) : selected && <>
              <ObjectiveDetail key={selected} id={selected} onStage={(stage) => setExact((x) => (x?.id === selected && x.stage === stage ? x : { id: selected, stage }))} onChanged={() => void load(false)} onDeleted={() => { setParams({ id: null, tab: null, item: null }, 'replace'); setList((l) => l.filter((x) => x.id !== selected)); void load(false); }} />
            </>
          )}
        </section>
      )}
    </main>
  );
}
