'use client';

import { useEffect, useState } from 'react';
import IdChip from '../IdChip';
import LoadingImage from '../LoadingImage';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { useRef } from 'react';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { ApiError } from '../../lib/api';
import { setParams } from '../../lib/deeplink';
import { GROUP_PAGE, GROUP_SORTS, REFUSAL, countsLine, displayName, facesApi, mergePlan, parseSort, type GroupList, type GroupRow, type PersonName } from '../../lib/faces-api';
import { field, muted } from '../people/parts';
import NameSheet from './NameSheet';
import { usePeopleNames } from './usePeopleNames';

/** Unnamed face groups: a grid of crops with search, sort and paging in the address bar. Pick one to open it, tick two or more to merge, or name it from the tile. */
export default function ToNameTab({ api, onOpen }: { api: ReturnType<typeof facesApi>; onOpen: (id: string) => void }) {
  const [sortQ] = useQueryParam('sort');
  const [qQ] = useQueryParam('q');
  const [pageQ, , ready] = useQueryParam('page');
  const sort = parseSort(sortQ);
  const q = qQ ?? '';
  const page = Math.max(0, Number.parseInt(pageQ ?? '0', 10) || 0);
  const [text, setText] = useState('');
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (!ready || text.trim() === q) return;
    const t = setTimeout(() => setParams({ q: text.trim() || null, page: null }), 300);
    return () => clearTimeout(t);
  }, [text, q, ready]);

  const [list, setList] = useState<GroupList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setBusy(true);
    setError(null);
    api
      .groups({ state: 'unnamed', sort, q, offset: page * GROUP_PAGE })
      .then((r) => live && setList(r))
      .catch((e) => live && setError(msg(e, 'Could not load the faces.')))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [api, ready, sort, q, page, tries]);

  const rows = list?.data ?? [];
  const { names, put } = usePeopleNames(api, rows.map((r) => r.suggestion?.person_id));
  const [ticked, setTicked] = useState<string[]>([]);
  const [naming, setNaming] = useState<GroupRow | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  useReveal(noteRef, notice);

  const toggle = (id: string) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));
  const refresh = () => { setTicked([]); setTries((n) => n + 1); };

  async function act(job: () => Promise<string>, fail: string) {
    if (working) return;
    setWorking(true);
    setProblem(null);
    try {
      setNotice(await job());
      refresh();
    } catch (e) {
      setProblem(e instanceof ApiError && e.code && REFUSAL[e.code] ? REFUSAL[e.code] : msg(e, fail));
    } finally {
      setWorking(false);
    }
  }
  const plan = mergePlan(ticked);
  const mergeTicked = () =>
    plan &&
    act(async () => {
      let moved = 0;
      for (const from of plan.from) moved += (await api.merge(plan.keep, from)).data.moved;
      return `Merged ${plan.from.length + 1} faces into one. ${moved} photo${moved === 1 ? '' : 's'} moved. You can undo this under Recent changes.`;
    }, 'Could not merge these faces.');

  const total = list?.total ?? 0;
  const first = total === 0 ? 0 : page * GROUP_PAGE + 1;
  const last = Math.min(total, page * GROUP_PAGE + rows.length);
  const go = (p: number) => setParams({ page: p ? String(p) : null });

  return (
    <section className="grid gap-3" aria-label="Faces to name">
      <p className={`text-sm ${muted}`}>Faces nobody has named yet. Open one to see its photos, or tick two or more that are the same person and merge them.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm font-medium">
          Find a face by the start of its ID
          <input type="search" className={field} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example 7a2b8c1e" autoComplete="off" />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Sort
          <select className={field} value={sort} onChange={(e) => setParams({ sort: e.target.value === 'photos' ? null : e.target.value, page: null })}>
            {GROUP_SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      </div>
      {notice && <div ref={noteRef} role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-100">{notice}</div>}
      {(error || problem) && <Alert>{error ?? problem}</Alert>}
      {error && <button type="button" onClick={() => setTries((n) => n + 1)} className={`${secondary} justify-self-start`}>Try again</button>}
      {ticked.length > 0 && (
        <div role="group" aria-label="Selected faces" className="sticky bottom-16 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-neutral-300 bg-white p-2 shadow dark:border-neutral-700 dark:bg-neutral-900 md:bottom-2">
          <span className="text-sm font-medium">{ticked.length} selected</span>
          <BusyButton busy={working} busyLabel="Merging…" disabled={!plan} onClick={() => void mergeTicked()}>Merge selected</BusyButton>
          <button type="button" onClick={() => setTicked([])} className={secondary}>Clear</button>
        </div>
      )}
      <p className={`text-sm ${muted}`} aria-live="polite">{busy && !list ? 'Loading…' : `Rows ${first} to ${last} of ${total}`}</p>
      {!busy && list && rows.length === 0 && <p role="status">{q ? 'No face ID starts with that.' : 'Nothing to name. New faces appear here after photos are scanned.'}</p>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
        {rows.map((g) => (
          <li key={g.face_id} className={`grid content-start justify-items-start gap-1 rounded-lg border p-2 ${ticked.includes(g.face_id) ? 'border-brand ring-2 ring-brand' : 'border-neutral-300 dark:border-neutral-700'}`}>
            <button type="button" onClick={() => onOpen(g.face_id)} aria-label={`Open face ${g.face_id}`} className="rounded-md">
              {g.thumb_url ? <LoadingImage src={g.thumb_url} alt="A face" className="size-24 rounded-md" /> : <div aria-hidden className="size-24 rounded-md bg-neutral-200 dark:bg-neutral-800" />}
            </button>
            <IdChip id={g.face_id} label="Face ID" />
            <span className={`text-sm ${muted}`}>{countsLine(g.photo_count, g.video_count)}</span>
            {g.suggestion && (
              <div className="grid gap-1 rounded-md bg-neutral-100 p-1 text-sm dark:bg-neutral-800">
                <span>Looks like {displayName(g.suggestion.person_id, names)} ({Math.round(g.suggestion.score)})</span>
                <div className="flex flex-wrap gap-1">
                  <button type="button" disabled={working} onClick={() => void act(async () => { await api.attach(g.face_id, g.suggestion!.person_id, g.suggestion!.id); return `Named this face ${displayName(g.suggestion!.person_id, names)}. You can undo this under Recent changes.`; }, 'Could not attach this person.')} className={secondary}>Accept</button>
                  <button type="button" disabled={working} onClick={() => void act(async () => { await api.rejectSuggestion(g.face_id, g.suggestion!.id); return 'Suggestion removed.'; }, 'Could not remove the suggestion.')} className={secondary}>Not them</button>
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-1">
              <label className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={ticked.includes(g.face_id)} onChange={() => toggle(g.face_id)} />Select</label>
              <button type="button" onClick={() => setNaming(g)} className="min-h-11 px-2 text-sm font-medium underline">Name</button>
            </div>
          </li>
        ))}
      </ul>
      {total > GROUP_PAGE && (
        <div className="flex items-center gap-2">
          <button type="button" disabled={page === 0} onClick={() => go(page - 1)} className={secondary}>Previous</button>
          <button type="button" disabled={last >= total} onClick={() => go(page + 1)} className={secondary}>Next</button>
        </div>
      )}
      {naming && (
        <NameSheet
          api={api}
          faceId={naming.face_id}
          photos={naming.photo_count}
          suggestion={naming.suggestion}
          names={names}
          onPicked={(p: PersonName) => put(p)}
          onClose={() => setNaming(null)}
          onDone={(n) => { setNaming(null); setNotice(`Named this face ${n}. You can undo this under Recent changes.`); refresh(); }}
        />
      )}
    </section>
  );
}
