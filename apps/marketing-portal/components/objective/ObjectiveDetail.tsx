'use client';

import { useCallback, useEffect, useState } from 'react';
import CopyLink from '../CopyLink';
import IdChip from '../IdChip';
import NotFound from '../NotFound';
import Wait from '../Wait';
import { useQueryParam } from '../useQueryParam';
import { Alert, BusyButton, primary, secondary } from '../ui';
import { setParams } from '../../lib/deeplink';
import { loadErrorKind } from '../../lib/campaigns';
import { objErrorText, statusActions, type Objective, type ObjectiveStatus } from '../../lib/objectives';
import { defaultTab, type Stage } from '../../lib/objectiveFlow';
import HistoryList from './HistoryList';
import ItemsTab from './ItemsTab';
import KpiEditor from './KpiEditor';
import ResultsTab from './ResultsTab';
import StageBar from './StageBar';
import SignupsTab from './SignupsTab';
import { StatusPill } from './Objectives';
import { useObjApi, useRoles } from './useObjApi';

/** The tabs of one objective, in the order shown. ?tab= keeps the choice in the address. */
export const TABS = [
  { key: 'goals', label: 'Goals' },
  { key: 'posts', label: 'Posts' },
  { key: 'results', label: 'Results' },
  { key: 'signups', label: 'Signups' },
  { key: 'history', label: 'History' },
] as const;
export type TabKey = (typeof TABS)[number]['key'];

export default function ObjectiveDetail({ id, onChanged, onDeleted }: { id: string; onChanged: () => void; onDeleted: () => void }) {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [o, setO] = useState<Objective | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<'not_found' | 'forbidden' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ObjectiveStatus | null>(null);
  const [tabParam] = useQueryParam('tab');
  const [stage, setStage] = useState<Stage | null>(null);
  const [rev, setRev] = useState(0);
  const tab: TabKey = (TABS.find((t) => t.key === tabParam)?.key ?? defaultTab(stage)) as TabKey;
  const [key, setKey] = useState(0);

  const load = useCallback(async () => {
    try {
      setO(await api.get(id));
      setError(null);
    } catch (e) {
      setKind(loadErrorKind(e));
      setError(objErrorText(e, 'Could not load the objective.'));
    }
  }, [api, id]);
  useEffect(() => void load(), [load, key]);

  if (!o) {
    if (kind) return <NotFound what="objective" id={id} kind={kind} backHref="/objectives/" backLabel="Back to Objectives" />;
    if (error) return <Wait active={false} message="" error={error} onRetry={() => { setError(null); setKey((k) => k + 1); }} scroll={false} />;
    return <p role="status" aria-busy="true" className="text-sm">Loading the objective…</p>;
  }

  const closed = o.status === 'ended' || o.status === 'archived';
  const refresh = () => { setRev((r) => r + 1); void load(); onChanged(); };

  async function move(to: ObjectiveStatus) {
    setBusy(true);
    setActionError(null);
    try {
      setO(await api.update(id, { status: to }));
      setConfirm(null);
      onChanged();
    } catch (e) {
      setActionError(objErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api.remove(id);
      onDeleted();
    } catch (e) {
      setActionError(objErrorText(e));
      setBusy(false);
    }
  }

  return (
    <article className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-4">
      <header className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 break-words text-lg font-semibold">{o.name}</h2>
          <StatusPill status={o.status} />
        </div>
        <p className="break-words text-sm">{o.goal_statement}</p>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">{o.start_date} to {o.end_date ?? 'no end date'}</p>
        <div className="flex flex-wrap items-center gap-2">
          <IdChip id={o.id} label="Objective ID" showLabel />
          <CopyLink params={{ id: o.id, tab }} label="Copy link" />
        </div>
      </header>

      <StageBar objective={o} rev={rev} onStage={setStage} />

      <div role="tablist" aria-label="Objective" className="flex gap-1 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setParams({ tab: t.key, item: null, add: null }, 'push')}
            className={`min-h-11 shrink-0 border-b-2 px-4 font-medium ${tab === t.key ? 'border-brand text-brand dark:text-sky-400' : 'border-transparent'}`}>{t.label}</button>
        ))}
      </div>

      {tab === 'goals' && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <KpiEditor objective={o} editable={canWrite && !closed} onChanged={refresh} />
          {canWrite && (
            <div className="flex flex-wrap gap-2">
              {statusActions(o.status).map((a) => (
                <button key={a.to} type="button" disabled={busy} onClick={() => (a.to === 'ended' || a.to === 'archived' ? setConfirm(a.to) : void move(a.to))} className={a.to === 'active' ? primary : secondary}>{a.label}</button>
              ))}
            </div>
          )}
          {confirm && (
            <div role="alertdialog" aria-label={`Confirm: ${confirm}`} className="grid gap-2 rounded-md border border-amber-300 p-3 text-sm dark:border-amber-700">
              <p>{confirm === 'ended' ? 'End this objective? It cannot get new posts and every post that has not gone out is cancelled. Numbers keep being measured.' : 'Archive this objective? You can still read it.'}</p>
              <div className="flex gap-2">
                <BusyButton busy={busy} busyLabel={confirm === 'ended' ? 'Ending…' : 'Archiving…'} onClick={() => void move(confirm)}>{confirm === 'ended' ? 'Yes, end it' : 'Yes, archive it'}</BusyButton>
                <button type="button" onClick={() => setConfirm(null)} className="min-h-11 px-3 font-medium underline">Keep it</button>
              </div>
            </div>
          )}
          {canWrite && o.status === 'draft' && (
            <button type="button" disabled={busy} onClick={() => void remove()} className="min-h-11 self-start px-1 font-medium text-red-700 underline dark:text-red-400">Delete this draft</button>
          )}
        </div>
      )}
      {tab === 'posts' && <ItemsTab objective={o} onChanged={refresh} />}
      {tab === 'results' && <ResultsTab objective={o} />}
      {tab === 'signups' && <SignupsTab objective={o} />}
      {tab === 'history' && <HistoryList id={o.id} refresh={o.status} />}
      {actionError && <Alert>{actionError}</Alert>}
    </article>
  );
}
