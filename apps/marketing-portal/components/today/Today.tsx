'use client';

import { useCallback, useEffect, useState } from 'react';
import PageLoading from '../PageLoading';
import CopyLink from '../CopyLink';
import IdChip from '../IdChip';
import NotFound from '../NotFound';
import PageShell from '../PageShell';
import Wait from '../Wait';
import { useQueryParam } from '../useQueryParam';
import ModeChip from '../objective/ModeChip';
import { useObjApi } from '../objective/useObjApi';
import { statusOf, WAIT_NOTICE_MS } from '../../lib/pageError';
import { settleAt, useLivePoll, wantsFast } from '../../lib/livePoll';
import { setParams } from '../../lib/deeplink';
import { STATUS_LABEL, type Objective, type TodayView } from '../../lib/objectives';
import { bandOf, objectiveIdOf, objectivesInView, staleText } from '../../lib/today';
import JustPosted from './JustPosted';
import NeedsYou from './NeedsYou';
import NextUp from './NextUp';
import Results from './Results';
import { ObjectiveControls } from './QuickActions';

const WATCH_STATES = ['active', 'paused'];

/** The local clock, redrawn every 15 s so countdowns move without a fetch. */
function useNow(ms = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * The Today control room, read only: what is next, what needs a person, what just went out, how it is doing.
 * State lives in the address: ?objective=<id> limits it to one objective, so a link can be shared and reloaded.
 */
export default function Today() {
  const [param, , ready] = useQueryParam('objective');
  if (!ready) return <PageLoading message="Loading Today" />;
  const id = objectiveIdOf(param);
  if (param && !id) return <PageShell><NotFound what="objective" id={param} backHref="/today/" backLabel="Back to Today" /></PageShell>;
  return <TodayBody key={id ?? 'all'} objectiveId={id} />;
}

function TodayBody({ objectiveId }: { objectiveId: string | null }) {
  const api = useObjApi();
  const now = useNow();
  const [objectives, setObjectives] = useState<Objective[]>([]);
  const [missing, setMissing] = useState<'not_found' | 'forbidden' | null>(null);
  const [listRev, setListRev] = useState(0);

  // The filter list, and a check that a linked objective exists.
  useEffect(() => {
    let live = true;
    api.list('limit=50').then((r) => live && setObjectives(r.data.filter((o) => WATCH_STATES.includes(o.status)))).catch(() => undefined);
    if (objectiveId) {
      api.get(objectiveId).catch((e) => {
        const s = statusOf(e);
        if (live && (s === 404 || s === 403)) setMissing(s === 403 ? 'forbidden' : 'not_found');
      });
    }
    return () => { live = false; };
  }, [api, objectiveId, listRev]);

  const fetcher = useCallback(() => api.today(objectiveId), [api, objectiveId]);
  const [pace, setPace] = useState<{ fast: boolean; extraAt: number | null }>({ fast: false, extraAt: null });
  const poll = useLivePoll<TodayView>(fetcher, pace);
  const view = poll.data;
  /** After an action: reload the objective list and the screen. */
  const changed = useCallback(() => { setListRev((n) => n + 1); poll.refresh(); }, [poll]);

  // Poll fast when a post is due soon or firing; one extra fetch just after the next post's time.
  useEffect(() => {
    if (!view) return;
    const rows = [...view.next_up, ...view.needs_you];
    const t = Date.now();
    setPace((p) => {
      const next = { fast: wantsFast(rows, t), extraAt: settleAt(rows, t) };
      return p.fast === next.fast && p.extraAt === next.extraAt ? p : next;
    });
  }, [view, poll.lastOkAt]);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!poll.loading) return setSlow(false);
    const t = setTimeout(() => setSlow(true), WAIT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [poll.loading]);

  if (missing && objectiveId) {
    return <PageShell><NotFound what="objective" id={objectiveId} kind={missing} backHref="/today/" backLabel="Back to Today" /></PageShell>;
  }

  const band = view ? bandOf(view) : null;
  const inView = view ? (objectiveId ? [{ id: objectiveId, name: objectives.find((o) => o.id === objectiveId)?.name ?? 'This objective' }] : objectivesInView(view)) : [];

  return (
    <PageShell>
      {poll.lost && (
        <div role="alert" className="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-md bg-amber-300 p-3 text-sm font-semibold text-neutral-900">
          <span className="min-w-0 flex-1">{staleText(poll.lastOkAt)}</span>
          <button type="button" onClick={poll.refresh} className="min-h-11 rounded-lg border border-neutral-900 px-4">Try again</button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Today</h1>
        <CopyLink params={{ objective: objectiveId }} label="Copy link to this view" />
      </div>

      {band && (
        <div className="grid gap-1">
          <ModeChip mode={band.mode} band />
          {band.text && <p className="text-sm font-medium">{band.text}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Objective
          <select
            value={objectiveId ?? ''}
            onChange={(e) => setParams({ objective: e.target.value || null }, 'replace')}
            className="min-h-11 max-w-full rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900"
          >
            <option value="">All live objectives</option>
            {objectiveId && !objectives.some((o) => o.id === objectiveId) && <option value={objectiveId}>{`Objective ${objectiveId.slice(-8).toUpperCase()}`}</option>}
            {objectives.map((o) => <option key={o.id} value={o.id}>{o.name} ({STATUS_LABEL[o.status]})</option>)}
          </select>
        </label>
        {objectiveId && <IdChip id={objectiveId} label="Objective ID" />}
      </div>

      {!view && poll.error && <Wait active={false} message="" error={poll.error} onRetry={poll.refresh} scroll={false} />}
      {!view && !poll.error && (
        <>
          <p role="status" aria-busy="true" className="text-sm">Loading today…</p>
          <Wait active={slow} message="Loading today" usually="This is taking longer than usual." scroll={false} />
        </>
      )}

      {view && (
        <>
          {view.truncated && <p className="text-sm text-amber-900 dark:text-amber-100">There are more posts than this screen can list. Pick one objective to see them all.</p>}
          <NeedsYou view={view} now={now} objectiveId={objectiveId} showObjective={!objectiveId} onChanged={changed} />
          <ObjectiveControls objectives={objectives} view={view} objectiveId={objectiveId} onChanged={changed} />
          <NextUp view={view} now={now} showObjective={!objectiveId} />
          <JustPosted view={view} now={now} showObjective={!objectiveId} />
          <section aria-labelledby="results" className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <h2 id="results" className="text-lg font-semibold">Results so far</h2>
            {inView.length === 0 ? (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">Results show here once a post is scheduled or posted.</p>
            ) : (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2 2xl:grid-cols-3">
                {inView.map((o) => <Results key={o.id} objectiveId={o.id} name={o.name} />)}
              </div>
            )}
          </section>
        </>
      )}
    </PageShell>
  );
}
