'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import CopyLink from '../CopyLink';
import IdChip from '../IdChip';
import NotFound from '../NotFound';
import Wait from '../Wait';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { Alert, BusyButton, link } from '../ui';
import { setParams } from '../../lib/deeplink';
import { loadErrorKind } from '../../lib/campaigns';
import { exactTime, objErrorText, rangeText, statusActions, type Objective, type ObjectiveStatus } from '../../lib/objectives';
import { defaultTab, listStage, type Stage } from '../../lib/objectiveFlow';
import Skeleton from '../Skeleton';
import AdsPlans from './AdsPlans';
import HistoryList from './HistoryList';
import ItemsTab from './ItemsTab';
import KpiEditor from './KpiEditor';
import ResultsTab from './ResultsTab';
import StageBar from './StageBar';
import SignupsTab from './SignupsTab';
import { StatusChip } from './Objectives';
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

export default function ObjectiveDetail({ id, onChanged, onDeleted, onStage }: { id: string; onChanged: () => void; onDeleted: () => void; onStage?: (s: Stage) => void }) {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [o, setO] = useState<Objective | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<'not_found' | 'forbidden' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ObjectiveStatus | null>(null);
  const [tabParam] = useQueryParam('tab');
  const [itemParam] = useQueryParam('item');
  const [stage, setStageState] = useState<Stage | null>(null);
  const setStage = useCallback((s: Stage) => { setStageState(s); onStage?.(s); }, [onStage]);
  const [rev, setRev] = useState(0);
  const tab: TabKey = (TABS.find((t) => t.key === tabParam)?.key ?? defaultTab(stage)) as TabKey;
  const [key, setKey] = useState(0);
  const [moving, setMoving] = useState<ObjectiveStatus | 'delete' | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useReveal(confirmRef, confirm);
  useReveal(errorRef, actionError);

  const load = useCallback(async () => {
    try {
      setO(await api.get(id));
      setError(null);
    } catch (e) {
      setKind(loadErrorKind(e));
      setError(objErrorText(e, 'We could not load this objective. Check your connection and try again.'));
    }
  }, [api, id]);
  useEffect(() => void load(), [load, key]);

  if (!o) {
    const retry = () => { setError(null); setKind(null); setKey((k) => k + 1); };
    if (kind) return <NotFound what="objective" id={id} kind={kind} backHref="/objectives/" backLabel="Back to Objectives" onRetry={retry} />;
    if (error) return <Wait active={false} message="" error={error} onRetry={retry} scroll={false} />;
    return <Skeleton label="Loading the objective" rows={5} />;
  }

  // One post open on the posts tab: on a phone the header shrinks to one line so the post is on the first screen.
  const onPost = tab === 'posts' && !!itemParam;
  const closed = o.status === 'ended' || o.status === 'archived';
  const refresh = () => { setRev((r) => r + 1); void load(); onChanged(); };

  async function move(to: ObjectiveStatus) {
    setBusy(true);
    setMoving(to);
    setActionError(null);
    try {
      setO(await api.update(id, { status: to }));
      setConfirm(null);
      onChanged();
    } catch (e) {
      setActionError(objErrorText(e));
    } finally {
      setBusy(false);
      setMoving(null);
    }
  }

  async function remove() {
    setBusy(true);
    setMoving('delete');
    setActionError(null);
    try {
      await api.remove(id);
      onDeleted();
    } catch (e) {
      setActionError(objErrorText(e));
      setBusy(false);
      setMoving(null);
    }
  }

  return (
    <article className={`grid grid-cols-[minmax(0,1fr)] ${onPost ? 'gap-2 md:gap-4' : 'gap-4'}`}>
      <header className={`grid grid-cols-[minmax(0,1fr)] gap-2 ${onPost ? 'max-md:gap-0' : ''}`}>
        <div className={`flex flex-wrap items-center gap-2 ${onPost ? 'max-md:flex-nowrap' : ''}`}>
          <h2 className={`min-w-0 break-words text-lg font-semibold ${onPost ? 'max-md:flex-1 max-md:truncate' : ''}`}>{o.name}</h2>
          <StatusChip status={o.status} stage={stage ?? listStage(o)} />
          {!canWrite && <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium dark:bg-neutral-800">View only</span>}
        </div>
        <p className={`break-words text-sm ${onPost ? 'max-md:hidden' : ''}`}>{o.goal_statement}</p>
        <p className={`text-sm text-neutral-600 dark:text-neutral-400 ${onPost ? 'max-md:hidden' : ''}`}><time dateTime={o.start_date} tabIndex={0} title={`Created ${exactTime(o.created_at)}`} className="rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">{rangeText(o.start_date, o.end_date)}</time></p>
        <div className={`flex flex-wrap items-center gap-2 ${onPost ? 'max-md:hidden' : ''}`}>
          <IdChip id={o.id} label="Objective ID" showLabel />
          <CopyLink params={{ id: o.id, tab }} label="Copy link" />
        </div>
      </header>

      <div className={onPost ? 'max-md:hidden' : ''}><StageBar objective={o} rev={rev} onStage={setStage} /></div>

      <div role="tablist" aria-label="Objective" className="flex gap-1 overflow-x-auto border-b border-neutral-200 dark:border-neutral-800">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setParams({ tab: t.key, item: null, add: null }, 'push')}
            className={`min-h-11 shrink-0 border-b-2 px-4 font-medium ${tab === t.key ? 'border-brand text-brand dark:text-sky-400' : 'border-transparent'}`}>{t.label}</button>
        ))}
      </div>

      {tab === 'goals' && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <KpiEditor objective={o} editable={canWrite && !closed} onChanged={refresh} />
          <AdsPlans objectiveId={o.id} />
          {canWrite && (
            <div className="flex flex-wrap gap-2">
              {statusActions(o.status).map((a) => (
                <BusyButton key={a.to} variant={a.to === 'active' ? 'primary' : 'secondary'} busy={moving === a.to && !confirm} busyLabel="Saving…" disabled={busy} onClick={() => (a.to === 'ended' || a.to === 'archived' ? setConfirm(a.to) : void move(a.to))}>{a.label}</BusyButton>
              ))}
            </div>
          )}
          {confirm && (
            <div ref={confirmRef} role="alertdialog" aria-label={`Confirm: ${confirm}`} className={`${REVEAL_MARGIN} grid gap-2 rounded-md border border-amber-300 p-3 text-sm dark:border-amber-700`}>
              <p>{confirm === 'ended' ? 'End this objective? It cannot get new posts and every post that has not gone out is cancelled. Numbers keep being measured.' : 'Archive this objective? You can still read it.'}</p>
              <div className="flex gap-2">
                <BusyButton busy={moving === confirm} busyLabel={confirm === 'ended' ? 'Ending…' : 'Archiving…'} onClick={() => void move(confirm)}>{confirm === 'ended' ? 'Yes, end it' : 'Yes, archive it'}</BusyButton>
                <button type="button" onClick={() => setConfirm(null)} className={link}>Keep it</button>
              </div>
            </div>
          )}
          {canWrite && o.status === 'draft' && (
            <BusyButton variant="secondary" busy={moving === 'delete'} busyLabel="Deleting…" disabled={busy} onClick={() => void remove()} className="self-start text-red-700 dark:text-red-400">Delete this draft</BusyButton>
          )}
        </div>
      )}
      {tab === 'posts' && <ItemsTab objective={o} onChanged={refresh} />}
      {tab === 'results' && <ResultsTab objective={o} />}
      {tab === 'signups' && <SignupsTab objective={o} />}
      {tab === 'history' && <HistoryList id={o.id} refresh={o.status} />}
      {actionError && <div ref={errorRef} className={REVEAL_MARGIN}><Alert>{actionError}</Alert></div>}
    </article>
  );
}
