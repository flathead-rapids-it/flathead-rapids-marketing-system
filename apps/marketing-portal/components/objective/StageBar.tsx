'use client';

import { useEffect, useState } from 'react';
import { currentLink, setParams } from '../../lib/deeplink';
import { nextStep, stageOf, stepBarMode, stepParams, type Stage } from '../../lib/objectiveFlow';
import { useQueryParam } from '../useQueryParam';
import { fillPct, type Item, type Objective, type ScheduleRow } from '../../lib/objectives';
import { Alert, primary, secondary } from '../ui';
import Skeleton from '../Skeleton';
import { useCopied } from '../useCopied';
import { useObjApi, useRoles } from './useObjApi';

/** Schedules are one call per post. shortcut: only for up to this many approved posts, upgrade with the Today route (P-3). */
const MAX_SCHEDULE_CALLS = 12;

/**
 * Stage label, progress line and the one sentence + one button for what to do next.
 * Loads the posts itself; `rev` changes when something was edited so the bar reloads.
 */
export default function StageBar({ objective: o, rev, onStage }: { objective: Objective; rev: number; onStage?: (s: Stage) => void }) {
  const api = useObjApi();
  const { isAdmin } = useRoles();
  const [items, setItems] = useState<Item[] | null>(null);
  const [rows, setRows] = useState<ScheduleRow[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [copied, copy] = useCopied();
  const [addParam] = useQueryParam('add');
  const [itemParam] = useQueryParam('item');
  const mode = stepBarMode(addParam, itemParam);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const list = (await api.items(o.id)).data;
        if (!live) return;
        setItems(list);
        setFailed(false);
        const approved = list.filter((i) => i.state === 'approved');
        if (!approved.length || approved.length > MAX_SCHEDULE_CALLS || (o.status !== 'active' && o.status !== 'draft')) return setRows(undefined);
        const got = await Promise.all(approved.map((i) => api.schedule(o.id, i.id).then((r) => r.data).catch(() => null)));
        if (live) setRows(got.some((g) => g === null) ? undefined : got.flat() as ScheduleRow[]);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => { live = false; };
  }, [api, o.id, o.status, rev, tries]);

  const stage = items ? stageOf(o, items, undefined, rows) : null;
  useEffect(() => { if (stage) onStage?.(stage); }, [stage, onStage]);

  // The box stays mounted (it reports the stage) but draws nothing on a post screen.
  if (mode === 'hidden') return null;
  const box = 'grid min-h-24 gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800';
  if (failed) {
    return (
      <section aria-label="Next step" className={box}>
        <Alert>We could not load what to do next. Try again.</Alert>
        <button type="button" onClick={() => { setFailed(false); setTries((n) => n + 1); }} className={`${secondary} justify-self-start`}>Try again</button>
      </section>
    );
  }
  if (!items || !stage) {
    return (
      <section aria-label="Next step" aria-busy="true" className={box}>
        <Skeleton label="Loading what to do next" rows={3} className="min-h-0" />
      </section>
    );
  }
  const step = nextStep(stage, items, { isAdmin, schedules: rows });
  const ready = items.filter((i) => i.state === 'approved' || i.state === 'posted' || i.state === 'pending_approval').length;
  const b = step.button;

  function go() {
    if (!b) return;
    if (b.copy) return void copy(currentLink({}));
    setParams(stepParams(b), 'push');
  }

  return (
    <section aria-label="Next step" className={box}>
      {items.length > 0 && (
        <>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">{ready} of {items.length} posts submitted or approved</p>
          <div role="progressbar" aria-label="Posts submitted or approved" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={ready} aria-valuetext={`${ready} of ${items.length}`}
            className="h-2 w-full overflow-hidden rounded-full border border-neutral-300 bg-neutral-100 dark:border-neutral-600 dark:bg-neutral-800">
            <div className="h-full rounded-full bg-brand" style={{ width: `${fillPct(ready, items.length)}%` }} />
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words font-medium">{step.text}</p>
        {b && mode === 'full' && <button type="button" onClick={go} className={primary}>{b.copy && copied === 'copied' ? 'Link copied' : b.label}</button>}
      </div>
    </section>
  );
}
