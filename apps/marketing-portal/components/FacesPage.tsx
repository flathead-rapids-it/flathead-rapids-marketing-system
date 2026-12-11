'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from './Shell';
import { PAGE_SHELL } from './PageShell';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import LoadingImage from './LoadingImage';
import NotFound from './NotFound';
import FaceMerge from './FaceMerge';
import PageLoading from './PageLoading';
import { useQueryParam } from './useQueryParam';
import { Alert, msg, secondary } from './ui';
import { ApiError, type FaceDetail, type FaceSummary } from '../lib/api';
import { shortId } from '../lib/deeplink';

/** /faces/ lists every face ID. /faces/?face=<id> shows one face and all its photos, so the address can be shared. */
export default function FacesPage() {
  const [face, setFace, ready] = useQueryParam('face');
  const go = useCallback((id: string) => setFace(id, 'replace'), [setFace]);
  if (!ready) return <PageLoading message="Loading faces" />;
  return face ? <FaceView id={face} onBack={() => setFace(null, 'push')} onGo={go} /> : <FaceList onOpen={(id) => setFace(id, 'push')} />;
}

function FaceList({ onOpen }: { onOpen: (id: string) => void }) {
  const api = useApi();
  const [faces, setFaces] = useState<FaceSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    api
      .faces()
      .then((r) => live && setFaces(r.data))
      .catch((e) => live && setError(msg(e, 'Could not load the faces.')));
    return () => {
      live = false;
    };
  }, [api, tries]);

  return (
    <main className={`${PAGE_SHELL}`}>
      <h1 className="text-xl font-semibold">Faces</h1>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">Each face gets an ID. There are no names. Open a face to see every photo it is in.</p>
      {error && (
        <>
          <Alert>{error}</Alert>
          <button type="button" onClick={() => setTries((n) => n + 1)} className={`${secondary} justify-self-start`}>
            Try again
          </button>
        </>
      )}
      {!error && !faces && <p>Loading faces…</p>}
      {faces && faces.length === 0 && <p>No faces yet. Faces appear after photos are scanned.</p>}
      {faces && faces.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
          {faces.map((f) => (
            <li key={f.face_id} className="grid justify-items-start gap-1 rounded-lg border border-neutral-300 p-2 dark:border-neutral-700">
              <button type="button" onClick={() => onOpen(f.face_id)} aria-label={`Open face ${f.face_id}`} className="rounded-md">
                {f.thumb_url ? <LoadingImage src={f.thumb_url} alt="A face" className="size-24 rounded-md" /> : <div aria-hidden className="size-24 rounded-md bg-neutral-200 dark:bg-neutral-800" />}
              </button>
              <IdChip id={f.face_id} label="Face ID" />
              <span className="text-sm text-neutral-600 dark:text-neutral-400">
                {f.photo_count} photo{f.photo_count === 1 ? '' : 's'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function FaceView({ id, onBack, onGo }: { id: string; onBack: () => void; onGo: (id: string) => void }) {
  const api = useApi();
  const [detail, setDetail] = useState<FaceDetail | null>(null);
  const [error, setError] = useState<{ status: number; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [tries, setTries] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [splitting, setSplitting] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let live = true;
    setError(null);
    setDetail(null);
    api
      .face(id)
      .then((r) => {
        if (!live) return;
        // An ID that was merged into another face opens that face.
        if (r.data.merged_into) onGo(r.data.merged_into);
        else setDetail(r.data);
      })
      .catch((e) => live && setError({ status: e instanceof ApiError ? e.status : 0, text: msg(e, 'Could not load this face.') }));
    return () => {
      live = false;
    };
  }, [api, id, tries, onGo]);

  /** Runs a merge, undo or split, then reloads the face. */
  async function act(job: () => Promise<string | void>, fail: string) {
    if (working) return;
    setWorking(true);
    setError(null);
    try {
      setNotice((await job()) || null);
      setTries((n) => n + 1);
    } catch (e) {
      setError({ status: e instanceof ApiError ? e.status : 0, text: msg(e, fail) });
    } finally {
      setWorking(false);
      setSplitting(null);
    }
  }

  const remove = useCallback(async () => {
    setBusy(true);
    try {
      await api.deleteFace(id);
      setDeleted(true);
    } catch (e) {
      setError({ status: e instanceof ApiError ? e.status : 0, text: msg(e, 'Could not delete this face.') });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }, [api, id]);

  if (deleted)
    return (
      <main className={PAGE_SHELL}>
        <p role="status">Face deleted. It is gone from the face index, the database and the picture store.</p>
        <button type="button" onClick={onBack} className={`${secondary} justify-self-start`}>
          Back to all faces
        </button>
      </main>
    );
  if (error?.status === 404) return <main className={PAGE_SHELL}><NotFound what="face" id={id} backHref="/faces/" backLabel="Back to all faces" /></main>;
  if (error && !detail)
    return (
      <main className={PAGE_SHELL}>
        <Alert>{error.text}</Alert>
        <button type="button" onClick={() => setTries((n) => n + 1)} className={`${secondary} justify-self-start`}>
          Try again
        </button>
      </main>
    );
  if (!detail) return <PageLoading message="Loading this face" />;

  return (
    <main className={PAGE_SHELL}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Face</h1>
        <button type="button" onClick={onBack} className="min-h-11 px-3 font-medium underline">
          All faces
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {detail.thumb_url && <LoadingImage src={detail.thumb_url} alt="This face" className="size-24 rounded-md" />}
        <div className="flex flex-wrap items-center gap-2">
          <IdChip id={detail.face_id} label="Face ID" showLabel />
          <CopyLink params={{ face: detail.face_id }} />
        </div>
      </div>
      {notice && <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-100">{notice}</p>}
      {error && <Alert>{error.text}</Alert>}
      <FaceMerge api={api} id={id} photoCount={detail.photos.length} onMerged={(n) => (setNotice(`Merged. ${n} photo${n === 1 ? '' : 's'} moved to this face.`), setTries((t) => t + 1))} />
      {detail.last_merge && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-neutral-300 p-3 text-sm dark:border-neutral-700">
          <span>
            Last merge: face <code className="font-mono">{shortId(detail.last_merge.merged_from)}</code> was merged in{detail.last_merge.merged_by_name ? ` by ${detail.last_merge.merged_by_name}` : ''} on {new Date(detail.last_merge.merged_at).toLocaleString('en-US')}.
          </span>
          <button type="button" disabled={working} onClick={() => void act(async () => { const r = await api.undoFaceMerge(id); return `Merge undone. ${r.data.moved} photo${r.data.moved === 1 ? '' : 's'} went back to face ${shortId(detail.last_merge!.merged_from)}.`; }, 'Could not undo the merge.')} className={secondary}>
            Undo merge
          </button>
        </div>
      )}
      <h2 className="text-lg font-semibold">
        {detail.photos.length} photo{detail.photos.length === 1 ? '' : 's'}
      </h2>
      {detail.photos.length === 0 && <p>No visible photos have this face.</p>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
        {detail.photos.map((p) => (
          <li key={p.asset_id}>
            <Link href={`/library/?asset=${encodeURIComponent(p.asset_id)}`} className="grid gap-1">
              {p.thumb_url ? <LoadingImage src={p.thumb_url} alt={p.name} className="aspect-square w-full rounded-md" /> : <div aria-hidden className="aspect-square w-full rounded-md bg-neutral-200 dark:bg-neutral-800" />}
              <span className="truncate text-sm">{p.name}</span>
            </Link>
            {detail.photos.length > 1 &&
              (splitting === p.asset_id ? (
                <div role="alertdialog" aria-label="Not the same person" className="mt-1 grid gap-1 rounded-md border border-neutral-300 p-2 text-sm dark:border-neutral-700">
                  <span>Give this photo a new face ID?</span>
                  <div className="flex flex-wrap gap-1">
                    <button type="button" disabled={working} onClick={() => void act(async () => { const r = await api.splitFace(id, p.asset_id); return `Done. That photo now has its own face ID ${shortId(r.data.face_id)}.`; }, 'Could not split this photo off.')} className={secondary}>
                      Yes, split
                    </button>
                    <button type="button" onClick={() => setSplitting(null)} className={secondary}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => setSplitting(p.asset_id)} className="min-h-11 text-sm font-medium underline">
                  Not the same person
                </button>
              ))}
          </li>
        ))}
      </ul>
      <div className="mt-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
        {confirming ? (
          <div role="alertdialog" aria-label="Delete this face" className="grid gap-2 rounded-lg border border-red-700 p-3 dark:border-red-300">
            <p>Delete this face for good? It is removed from the face index, the database and the picture store. The photos stay. This cannot be undone.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void remove()} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">
                {busy ? 'Deleting…' : 'Yes, delete this face'}
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={secondary}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} className="min-h-11 rounded-lg border border-red-700 px-4 font-semibold text-red-700 dark:border-red-300 dark:text-red-300">
            Delete this face
          </button>
        )}
      </div>
    </main>
  );
}
