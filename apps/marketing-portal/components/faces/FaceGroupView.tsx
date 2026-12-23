'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { PAGE_SHELL } from '../PageShell';
import IdChip from '../IdChip';
import CopyLink from '../CopyLink';
import LoadingImage from '../LoadingImage';
import NotFound from '../NotFound';
import FaceMerge from '../FaceMerge';
import PageLoading from '../PageLoading';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { ApiError } from '../../lib/api';
import { shortId } from '../../lib/deeplink';
import { REFUSAL, displayName, facesApi, videoNote, type GroupDetail } from '../../lib/faces-api';
import { personHref } from '../../lib/people-api';
import { muted } from '../people/parts';
import NameSheet from './NameSheet';
import { usePeopleNames } from './usePeopleNames';

/** One face group: its photos, who it is attached to, the faces waiting for a check, and merge, split, name and delete. */
export default function FaceGroupView({ id, onBack, onGo }: { id: string; onBack: () => void; onGo: (id: string) => void }) {
  const shared = useApi();
  const api = useMemo(() => facesApi(shared), [shared]);
  const [detail, setDetail] = useState<GroupDetail | null>(null);
  const [more, setMore] = useState<GroupDetail['photos']>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ status: number; text: string } | null>(null);
  const [tries, setTries] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  const [naming, setNaming] = useState(false);
  const [confirming, setConfirming] = useState<'delete' | 'detach' | null>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  useReveal(noteRef, notice);
  const { names, put } = usePeopleNames(api, [detail?.person?.person_id, ...(detail?.suggestions ?? []).map((s) => s.person_id)]);

  useEffect(() => {
    let live = true;
    setError(null);
    setDetail(null);
    setMore([]);
    setTicked([]);
    api
      .group(id)
      .then((r) => {
        if (!live) return;
        if (r.data.merged_into) onGo(r.data.merged_into); // an ID that was merged into another face opens that face
        else setDetail(r.data);
      })
      .catch((e) => live && setError({ status: e instanceof ApiError ? e.status : 0, text: msg(e, 'Could not load this face.') }));
    return () => {
      live = false;
    };
  }, [api, id, tries, onGo]);

  const act = useCallback(
    async (job: () => Promise<string | void>, fail: string) => {
      if (working) return;
      setWorking(true);
      setError(null);
      try {
        setNotice((await job()) || null);
        setTries((n) => n + 1);
      } catch (e) {
        setError({ status: e instanceof ApiError ? e.status : 0, text: e instanceof ApiError && e.code && REFUSAL[e.code] ? REFUSAL[e.code] : msg(e, fail) });
      } finally {
        setWorking(false);
        setConfirming(null);
      }
    },
    [working]
  );

  if (error?.status === 404) return <main className={PAGE_SHELL}><NotFound what="face" id={id} backHref="/faces/" backLabel="Back to all faces" /></main>;
  if (error && !detail)
    return (
      <main className={PAGE_SHELL}>
        <Alert>{error.text}</Alert>
        <button type="button" onClick={() => setTries((n) => n + 1)} className={`${secondary} justify-self-start`}>Try again</button>
      </main>
    );
  if (!detail) return <PageLoading message="Loading this face" />;

  const named = detail.person;
  const all = [...detail.photos, ...more];
  const pending = all.filter((p) => p.review_state === 'pending');
  const sure = all.filter((p) => p.review_state !== 'pending');
  const total = detail.photo_total;
  async function showMore() {
    setLoadingMore(true);
    try {
      const r = await api.group(id, all.length);
      const have = new Set(all.map((p) => p.detection_id));
      setMore((m) => [...m, ...r.data.photos.filter((p) => !have.has(p.detection_id))]);
    } catch (e) {
      setError({ status: e instanceof ApiError ? e.status : 0, text: msg(e, 'Could not load more photos.') });
    } finally {
      setLoadingMore(false);
    }
  }
  const toggle = (d: string) => setTicked((t) => (t.includes(d) ? t.filter((x) => x !== d) : [...t, d]));
  const canSplit = ticked.length > 0 && ticked.length < total;

  const tile = (p: GroupDetail['photos'][number], extra?: React.ReactNode) => (
    <li key={p.detection_id} className={`rounded-md ${ticked.includes(p.detection_id) ? 'ring-2 ring-brand' : ''}`}>
      <Link href={`/library/?asset=${encodeURIComponent(p.asset_id)}${p.video && (p.video.frame_ms ?? p.video.first_ms) !== null ? `&t=${Math.floor((p.video.frame_ms ?? p.video.first_ms ?? 0) / 1000)}` : ''}`} className="grid gap-1">
        {p.thumb_url ? <LoadingImage src={p.thumb_url} alt={p.name} className="aspect-square w-full rounded-md" /> : <div aria-hidden className="aspect-square w-full rounded-md bg-neutral-200 dark:bg-neutral-800" />}
        <span className="truncate text-sm">{p.video && <b className="mr-1 rounded bg-neutral-200 px-1 text-xs dark:bg-neutral-800">Video</b>}{p.name}</span>
        {p.video && <span className={`text-sm ${muted}`}>{videoNote(p.video)}</span>}
      </Link>
      <label className="inline-flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" checked={ticked.includes(p.detection_id)} onChange={() => toggle(p.detection_id)} />
        Select
      </label>
      {extra}
    </li>
  );

  return (
    <main className={PAGE_SHELL}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Face</h1>
        <button type="button" onClick={onBack} className="min-h-11 px-3 font-medium underline">All faces</button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {detail.thumb_url && <LoadingImage src={detail.thumb_url} alt="This face" className="size-24 rounded-md" />}
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <IdChip id={detail.face_id} label="Face ID" showLabel />
            <CopyLink params={{ face: detail.face_id }} />
          </div>
          <p>
            {named ? (
              <>
                Attached to <Link href={personHref(named.person_id)} className="font-semibold underline">{displayName(named.person_id, names)}</Link>
                <span className={muted}> since {new Date(named.linked_at).toLocaleDateString('en-US')}{named.linked_by_name ? ` by ${named.linked_by_name}` : ''}</span>
              </>
            ) : (
              <span className={muted}>Not named</span>
            )}
          </p>
        </div>
      </div>
      {notice && <div ref={noteRef} role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-100">{notice} You can undo this under Recent changes.</div>}
      {error && <Alert>{error.text}</Alert>}

      <div className="flex flex-wrap gap-2">
        {!named && <button type="button" onClick={() => setNaming(true)} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white">Name this group</button>}
        {named && confirming !== 'detach' && <button type="button" onClick={() => setConfirming('detach')} className={secondary}>Take the name off</button>}
      </div>
      {confirming === 'detach' && (
        <div role="alertdialog" aria-label="Take the name off" className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <p>Take {displayName(named?.person_id, names)} off this face? The photos stay. It goes back to the faces to name.</p>
          <div className="flex flex-wrap gap-2">
            <BusyButton busy={working} busyLabel="Working…" onClick={() => void act(async () => { await api.detach(id); return 'The name is off this face.'; }, 'Could not take the name off.')}>Yes, take it off</BusyButton>
            <button type="button" disabled={working} onClick={() => setConfirming(null)} className={secondary}>Cancel</button>
          </div>
        </div>
      )}
      {!named && detail.suggestions.length > 0 && (
        <ul className="grid gap-2" aria-label="Suggestions">
          {detail.suggestions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 rounded-md border border-neutral-300 p-2 text-sm dark:border-neutral-700">
              <span>Looks like <b>{displayName(s.person_id, names)}</b> ({Math.round(s.score)})</span>
              <button type="button" disabled={working} onClick={() => void act(async () => { await api.attach(id, s.person_id, s.id); return `Named this face ${displayName(s.person_id, names)}.`; }, 'Could not attach this person.')} className={secondary}>Accept</button>
              <button type="button" disabled={working} onClick={() => void act(async () => { await api.rejectSuggestion(id, s.id); return 'Suggestion removed.'; }, 'Could not remove the suggestion.')} className={secondary}>Not them</button>
            </li>
          ))}
        </ul>
      )}

      {pending.length > 0 && (
        <section aria-label="New faces to check" className="grid gap-2 rounded-lg border border-amber-500 p-3">
          <h2 className="text-lg font-semibold">{pending.length} new face{pending.length === 1 ? '' : 's'} to check</h2>
          <p className={`text-sm ${muted}`}>{named ? `These looked like ${displayName(named.person_id, names)}.` : 'These joined this face after it was named.'} They do not count under the person until you confirm them.</p>
          <BusyButton busy={working} busyLabel="Confirming…" className="justify-self-start" onClick={() => void act(async () => { const r = await api.confirm(id); return `Confirmed ${r.data.confirmed}.`; }, 'Could not confirm.')}>Confirm all</BusyButton>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
            {pending.map((p) =>
              tile(p, (
                <button type="button" disabled={working || total < 2} onClick={() => void act(async () => { const r = await api.splitOut(id, [p.detection_id]); return `Moved to a new face ${shortId(r.data.face_id)}.`; }, 'Could not move this photo.')} className="min-h-11 text-sm font-medium underline">
                  Not this person
                </button>
              ))
            )}
          </ul>
        </section>
      )}

      <FaceMerge api={shared} id={id} photoCount={total} onMerged={(n) => (setNotice(`Merged. ${n} photo${n === 1 ? '' : 's'} moved to this face.`), setTries((t) => t + 1))} />
      {detail.last_merge && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-neutral-300 p-3 text-sm dark:border-neutral-700">
          <span>
            Last merge: face <code className="font-mono">{shortId(detail.last_merge.merged_from)}</code> was merged in{detail.last_merge.merged_by_name ? ` by ${detail.last_merge.merged_by_name}` : ''} on {new Date(detail.last_merge.merged_at).toLocaleString('en-US')}.
          </span>
          <button type="button" disabled={working} onClick={() => void act(async () => { const r = await shared.undoFaceMerge(id); return `Merge undone. ${r.data.moved} photo${r.data.moved === 1 ? '' : 's'} went back to face ${shortId(detail.last_merge!.merged_from)}.`; }, 'Could not undo the merge.')} className={secondary}>Undo merge</button>
        </div>
      )}

      <h2 className="text-lg font-semibold">{total - detail.pending_count} photo{total - detail.pending_count === 1 ? '' : 's'} and videos</h2>
      {total === 0 && <p>No visible photos have this face.</p>}
      {total > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className={`text-sm ${muted}`}>{ticked.length} selected</span>
          <BusyButton busy={working} busyLabel="Splitting…" disabled={!canSplit} onClick={() => void act(async () => { const r = await api.splitOut(id, ticked); return `Moved ${r.data.moved} photo${r.data.moved === 1 ? '' : 's'} to a new face ${shortId(r.data.face_id)}.`; }, 'Could not split these photos off.')}>Split out selected</BusyButton>
          {ticked.length > 0 && <button type="button" onClick={() => setTicked([])} className={secondary}>Clear</button>}
        </div>
      )}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">{sure.map((p) => tile(p))}</ul>
      {all.length < total && (
        <BusyButton variant="secondary" busy={loadingMore} busyLabel="Loading…" className="justify-self-start" onClick={() => void showMore()}>
          Show more photos ({total - all.length} left)
        </BusyButton>
      )}

      <div className="mt-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        {confirming === 'delete' ? (
          <div role="alertdialog" aria-label="Delete this face" className="grid gap-2 rounded-lg border border-red-700 p-3 dark:border-red-300">
            <p>
              Delete this face for good? It is removed from the face index, the database and the picture store. The photos stay. This cannot be undone.
              {named && <> It is attached to <b>{displayName(named.person_id, names)}</b>: that link ends too.</>}
            </p>
            <div className="flex flex-wrap gap-2">
              <BusyButton variant="danger" busy={working} busyLabel="Deleting…" onClick={() => void act(async () => { await api.deleteGroup(id); onBack(); return 'Face deleted.'; }, 'Could not delete this face.')}>{named ? 'Yes, delete this named face' : 'Yes, delete this face'}</BusyButton>
              <button type="button" disabled={working} onClick={() => setConfirming(null)} className={secondary}>Cancel</button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirming('delete')} className="min-h-11 rounded-lg border border-red-700 px-4 font-semibold text-red-700 dark:border-red-300 dark:text-red-300">Delete this face</button>
        )}
      </div>

      {naming && (
        <NameSheet
          api={api}
          faceId={id}
          photos={total}
          suggestion={detail.suggestions[0] ?? null}
          names={names}
          onPicked={put}
          onClose={() => setNaming(false)}
          onDone={(n) => { setNaming(false); setNotice(`Named this face ${n}.`); setTries((t) => t + 1); }}
        />
      )}
    </main>
  );
}
