'use client';

import { useEffect, useState } from 'react';
import IdChip from './IdChip';
import LoadingImage from './LoadingImage';
import { Alert, msg, primary, secondary } from './ui';
import { shortId } from '../lib/deeplink';
import type { FaceSummary, createApi } from '../lib/api';

type Api = ReturnType<typeof createApi>;

/**
 * "Merge faces": pick another face (by its picture) and fold it into this one. All its photos get this ID.
 * Two steps (pick, then confirm). After a merge the page shows Undo for the last merge (see FaceUndo).
 */
export default function FaceMerge({ api, id, photoCount, onMerged }: { api: Api; id: string; photoCount: number; onMerged: (moved: number) => void }) {
  const [open, setOpen] = useState(false);
  const [faces, setFaces] = useState<FaceSummary[] | null>(null);
  const [picked, setPicked] = useState<FaceSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    api
      .faces()
      .then((r) => live && setFaces(r.data.filter((f) => f.face_id !== id)))
      .catch((e) => live && setError(msg(e, 'Could not load the other faces.')));
    return () => {
      live = false;
    };
  }, [api, id, open]);

  async function merge() {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.mergeFace(id, picked.face_id);
      setOpen(false);
      setPicked(null);
      onMerged(r.data.moved);
    } catch (e) {
      setError(msg(e, 'Could not merge these faces.'));
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className={`${secondary} justify-self-start`}>
        Merge another face into this one
      </button>
    );

  return (
    <section aria-label="Merge faces" className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Which face is the same person?</h2>
        <button type="button" onClick={() => (setOpen(false), setPicked(null))} className="min-h-11 px-3 font-medium underline">
          Cancel
        </button>
      </div>
      {error && <Alert>{error}</Alert>}
      {!faces && !error && <p>Loading faces…</p>}
      {faces && faces.length === 0 && <p>There is no other face to merge.</p>}
      {faces && faces.length > 0 && (
        <ul className="grid max-h-[50dvh] grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2 overflow-y-auto overscroll-contain">
          {faces.map((f) => (
            <li key={f.face_id}>
              <button
                type="button"
                onClick={() => setPicked(f)}
                aria-pressed={picked?.face_id === f.face_id}
                aria-label={`Pick face ${f.face_id}`}
                className={`grid w-full justify-items-center gap-1 rounded-md border p-1 ${picked?.face_id === f.face_id ? 'border-brand ring-2 ring-brand' : 'border-neutral-300 dark:border-neutral-700'}`}
              >
                {f.thumb_url ? <LoadingImage src={f.thumb_url} alt="" className="size-20 rounded" compact /> : <div aria-hidden className="size-20 rounded bg-neutral-200 dark:bg-neutral-800" />}
                <code className="font-mono text-xs">{shortId(f.face_id)}</code>
                <span className="text-xs text-neutral-600 dark:text-neutral-400">
                  {f.photo_count} photo{f.photo_count === 1 ? '' : 's'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {picked && (
        <div role="alertdialog" aria-label="Confirm merge" className="grid gap-2 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <p>
            Merge face <code className="font-mono">{shortId(picked.face_id)}</code> ({picked.photo_count} photo{picked.photo_count === 1 ? '' : 's'}) into this face ({photoCount} photo{photoCount === 1 ? '' : 's'})? Its photos will show under this ID. You can undo the last merge.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <IdChip id={picked.face_id} label="Face ID" />
            <button type="button" disabled={busy} onClick={() => void merge()} className={primary}>
              {busy ? 'Merging…' : 'Yes, merge'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
