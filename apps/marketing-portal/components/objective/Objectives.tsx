'use client';

import { useCallback, useEffect, useState } from 'react';
import Wait from '../Wait';
import { useQueryParam } from '../useQueryParam';
import { primary } from '../ui';
import { setParams } from '../../lib/deeplink';
import { WAIT_NOTICE_MS } from '../../lib/pageError';
import { formatWhen } from '../../lib/library';
import { STATUS_LABEL, objErrorText, type Objective, type ObjectiveStatus } from '../../lib/objectives';
import { STAGE_LABEL, listStage, needsWorkLine } from '../../lib/objectiveFlow';
import DuplicateObjective from './DuplicateObjective';
import NewObjective from './NewObjective';
import ObjectiveDetail from './ObjectiveDetail';
import { useObjApi, useRoles } from './useObjApi';

export const statusTone = (s: ObjectiveStatus) =>
  s === 'active' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
  : s === 'paused' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
  : 'bg-neutral-100 dark:bg-neutral-900';

export function StatusPill({ status }: { status: ObjectiveStatus }) {
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${statusTone(status)}`}>{STATUS_LABEL[status] ?? status}</span>;
}

/** The stage on a list card (from list counts only), tinted like the status. */
export function StagePill({ objective: o }: { objective: Objective }) {
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${statusTone(o.status)}`}>{STAGE_LABEL[listStage(o)]}</span>;
}

const FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'draft', label: 'Drafts' }, { value: 'ended', label: 'Ended' },
];

/**
 * The Objectives page. State lives in the address so a link can be shared and reloaded:
 *   ?id=<objective> opens one, ?new=1 the new form, ?status=<filter> filters the list. Detail adds ?tab= and ?item=.
 */
export default function Objectives() {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [selected] = useQueryParam('id');
  const [newParam] = useQueryParam('new');
  const [status] = useQueryParam('status');
  const [list, setList] = useState<Objective[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [dupParam] = useQueryParam('dup');
  const creating = newParam === '1' && canWrite && !selected;
  const source = list.find((o) => o.id === selected);
  const duplicating = dupParam === '1' && canWrite;
  const showRight = creating || !!selected;
  const open = () => setParams({ id: null, new: null, dup: null, tab: null, item: null }, 'push');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setList((await api.list(`limit=50${status ? `&status=${encodeURIComponent(status)}` : ''}`)).data);
    } catch (e) {
      setError(objErrorText(e, 'Could not load objectives.'));
    } finally {
      setLoading(false);
    }
  }, [api, status]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (!loading) return setSlow(false);
    const t = setTimeout(() => setSlow(true), WAIT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [loading]);

  return (
    <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section aria-label="Objectives" className={`shrink-0 border-neutral-200 p-4 lg:w-80 lg:border-r dark:border-neutral-800 ${showRight ? 'hidden lg:block' : ''}`}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">Objectives</h1>
          {canWrite && <button type="button" onClick={() => setParams({ new: '1', id: null, tab: null, item: null }, 'push')} className={`${primary} whitespace-nowrap`}>New objective</button>}
        </div>
        <div role="group" aria-label="Show" className="mb-3 flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" aria-pressed={(status ?? '') === f.value} onClick={() => setParams({ status: f.value || null })}
              className={`min-h-11 rounded-full border px-4 text-sm ${(status ?? '') === f.value ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}>{f.label}</button>
          ))}
        </div>
        {error ? (
          <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} className="mb-2" />
        ) : (
          <>
            <p aria-live="polite" className="mb-2 text-sm text-neutral-600 dark:text-neutral-400">{loading ? 'Loading…' : list.length === 0 ? 'No objectives yet.' : `${list.length} objective${list.length === 1 ? '' : 's'}`}</p>
            <Wait active={loading && slow} message="Loading objectives" usually="This is taking longer than usual." scroll={false} className="mb-2" />
          </>
        )}
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {list.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => setParams({ id: o.id, new: null, dup: null, tab: null, item: null }, 'push')} aria-current={selected === o.id ? 'true' : undefined}
                className={`grid min-h-14 w-full gap-1 rounded-lg border p-3 text-left ${selected === o.id ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'}`}>
                <span className="break-words font-medium">{o.name}</span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                  <StagePill objective={o} />
                  <span>{o.item_count ?? 0} posts</span>
                </span>
                {needsWorkLine(o) && <span className="text-xs font-medium text-amber-700 dark:text-amber-300">{needsWorkLine(o)}</span>}
                <span className="truncate text-xs text-neutral-500">{o.primary_kpi ? `Main KPI: ${o.primary_kpi}` : 'No KPIs yet'} · {o.end_date ? `ends ${o.end_date}` : 'no end date'} · {formatWhen(o.created_at)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {showRight && (
        <section aria-label={creating ? 'New objective' : 'Objective'} className="min-w-0 flex-1 p-4">
          <button type="button" onClick={open} className="mb-3 min-h-11 font-medium underline lg:hidden">← All objectives</button>
          {creating ? (
            <NewObjective onCancel={open} onCreated={(o) => { setParams({ id: o.id, new: null, tab: null }, 'push'); void load(); }} />
          ) : (
            duplicating && source ? (
              <DuplicateObjective source={source} onCancel={() => setParams({ dup: null })}
                onCreated={(o) => { setParams({ id: o.id, dup: null, tab: null, item: null }, 'push'); void load(); }} />
            ) : selected && <>
              {canWrite && source && <button type="button" onClick={() => setParams({ dup: '1' })} className="mb-3 min-h-11 rounded-lg border border-neutral-300 px-4 text-sm font-medium dark:border-neutral-700">Duplicate objective</button>}
              <ObjectiveDetail key={selected} id={selected} onChanged={() => void load()} onDeleted={() => { setParams({ id: null, tab: null, item: null }, 'replace'); void load(); }} />
            </>
          )}
        </section>
      )}
    </main>
  );
}
