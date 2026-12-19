'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, BusyButton, input, primary, secondary } from '../ui';
import Wait from '../Wait';
import { useReveal } from '../useReveal';
import { useApi } from '../Shell';
import { attachProblem, focusCaptionSoon, objectiveMatches, objectiveReelPath, returnHref } from '../../lib/reel-draft';
import { objErrorText, todayISO, type Objective, type Template } from '../../lib/objectives';
import { useObjApi } from './useObjApi';

const PAGE = 50;

/** "Post this Reel" with no objective chosen yet: pick one (or make one), and this makes a Reel post in it with this Reel attached, then opens it with the caption ready. */
export default function ReelToObjective({ reelId, onClose, onDone }: { reelId: string; onClose: () => void; onDone: (href: string) => void }) {
  const api = useObjApi();
  const shared = useApi();
  const [list, setList] = useState<Objective[] | null>(null);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useReveal(errorRef, error);
  useReveal(formRef, making, { focus: true });

  // Open objectives only. The server pages by 50; "Show more" asks for the next page.
  const offset = useRef(0);
  const load = async (first: boolean) => {
    try {
      const r = await api.list(`limit=${PAGE}&offset=${first ? 0 : offset.current}`);
      offset.current = (first ? 0 : offset.current) + r.data.length;
      setTotal(r.total);
      const open = r.data.filter((o) => o.status === 'draft' || o.status === 'active' || o.status === 'paused');
      setList((cur) => (first || !cur ? open : [...cur, ...open]));
    } catch (e) {
      setList((cur) => cur ?? []);
      setError(objErrorText(e, 'Could not load the objectives.'));
    }
  };
  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  const shown = useMemo(() => list?.filter((o) => objectiveMatches(o, q)) ?? [], [list, q]);
  const hasMore = offset.current < total;

  /** Makes the Reel post in objective `id`, attaches the Reel, and opens it. */
  async function addTo(id: string) {
    // The caption and channels are filled in on the post's own screen.
    const item = await api.createItem(id, { kind: 'reel', channels: ['facebook', 'instagram'], caption: '' });
    try {
      // confirm=1: the person is looking at this Reel (the page says if it is hidden), and a new post cannot hold it twice.
      await shared.request('PUT', objectiveReelPath(id, item.id, true), { render_id: reelId });
    } catch (e) {
      // Do not leave an empty post behind in the objective. Best effort: if this fails too, the first error still shows.
      await api.deleteItem(id, item.id).catch(() => undefined);
      throw e;
    }
    onDone(returnHref({ campaign: id, post: item.id, objective: true }));
    focusCaptionSoon(document, window.location, item.id);
  }

  async function pick(o: Objective) {
    setBusy(o.id);
    setError(null);
    try {
      await addTo(o.id);
    } catch (e) {
      setError(attachProblem(e).text);
      setBusy(null);
    }
  }

  return (
    <section aria-label="Choose an objective" className="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Which objective is this Reel for?</h3>
      <Wait active={!list} message="Loading your objectives" scroll={false} />
      {list && list.length > 0 && (
        <input type="search" aria-label="Search objectives" placeholder="Search name, goal or ID" value={q} onChange={(e) => setQ(e.target.value)} className={`${input} w-full`} />
      )}
      {list?.length === 0 && !error && <p className="text-sm text-neutral-600 dark:text-neutral-400">There is no open objective yet. Make one below.</p>}
      {list && list.length > 0 && shown.length === 0 && <p className="text-sm">No objective matches{hasMore ? ' in the ones loaded. Show more, or make a new one.' : '.'}</p>}
      <ul className="grid max-h-[50vh] gap-2 overflow-y-auto">
        {shown.map((o) => (
          <li key={o.id}>
            <BusyButton variant="secondary" busy={busy === o.id} busyLabel="Adding…" disabled={busy !== null} onClick={() => void pick(o)} className="w-full justify-start text-left">{o.name}</BusyButton>
          </li>
        ))}
      </ul>
      {hasMore && <BusyButton variant="secondary" busy={busy === 'more'} busyLabel="Loading…" disabled={busy !== null} onClick={() => { setBusy('more'); void load(false).finally(() => setBusy(null)); }}>Show more objectives</BusyButton>}
      {error && <div ref={errorRef}><Alert>{error}</Alert></div>}
      {making ? (
        <NewObjectiveForm
          formRef={formRef}
          disabled={busy !== null}
          onCancel={() => setMaking(false)}
          onMake={async (body) => {
            setBusy('new');
            setError(null);
            let made: Objective | null = null;
            try {
              made = await api.create(body);
              await addTo(made.id);
            } catch (e) {
              setError(made ? `The objective "${made.name}" was made, but the Reel could not be added: ${objErrorText(e, 'try again from its list above.')}` : objErrorText(e, 'Could not make the objective.'));
              if (made) { setList((cur) => [made as Objective, ...(cur ?? [])]); setMaking(false); }
              setBusy(null);
            }
          }}
          busy={busy === 'new'}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy !== null} onClick={() => setMaking(true)} className={primary}>New objective</button>
          <button type="button" onClick={onClose} disabled={busy !== null} className={secondary}>Cancel</button>
        </div>
      )}
    </section>
  );
}

/** Name, goal and kind: enough to make an objective. Dates and targets are set later on the Objectives page. */
function NewObjectiveForm({ formRef, busy, disabled, onMake, onCancel }: { formRef: React.RefObject<HTMLFormElement | null>; busy: boolean; disabled: boolean; onMake: (body: object) => void | Promise<void>; onCancel: () => void }) {
  const api = useObjApi();
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    // Only the kinds with no end date: this form does not ask for one.
    api.templates().then((r) => { if (!live) return; const t = r.data.filter((x) => x.ongoing); setTemplates(t); setKey(t[0]?.key ?? ''); }).catch(() => live && setTemplates([]));
    return () => { live = false; };
  }, [api]);
  const tpl = templates?.find((t) => t.key === key);
  return (
    <form
      ref={formRef}
      tabIndex={-1}
      className="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return setProblem('Give the objective a name.');
        if (!goal.trim()) return setProblem('Say what you want to reach.');
        if (!tpl) return setProblem('Pick what kind of objective this is.');
        setProblem('');
        void onMake({ name: name.trim(), objective_type: tpl.objective_type, template: tpl.key, goal_statement: goal.trim(), start_date: todayISO(), end_date: null });
      }}
    >
      <h4 className="font-medium">New objective</h4>
      <label className="grid gap-1 text-sm">Name<input className={`${input} w-full`} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">What do you want to reach?<input className={`${input} w-full`} value={goal} maxLength={300} onChange={(e) => setGoal(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">Kind
        <select className={`${input} w-full`} value={key} onChange={(e) => setKey(e.target.value)} disabled={!templates}>
          {templates?.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
      </label>
      {problem && <Alert>{problem}</Alert>}
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={busy} busyLabel="Making…" disabled={disabled || !templates}>Make it and add the Reel</BusyButton>
        <button type="button" onClick={onCancel} disabled={disabled} className={secondary}>Cancel</button>
      </div>
    </form>
  );
}
