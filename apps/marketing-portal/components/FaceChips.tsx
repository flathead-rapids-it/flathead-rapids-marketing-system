'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import IdChip from './IdChip';
import LoadingImage from './LoadingImage';
import { msg } from './ui';
import type { PhotoFace, createApi } from '../lib/api';

type Api = ReturnType<typeof createApi>;

/** The faces found in one photo: a small picture, the short face ID with a copy button, and a link to every photo with that face. */
export default function FaceChips({ assetId, api }: { assetId: string; api: Api }) {
  const [state, setState] = useState<{ faces: PhotoFace[]; scanned: boolean } | 'loading' | string>('loading');
  useEffect(() => {
    let live = true;
    setState('loading');
    api
      .assetFaces(assetId)
      .then((r) => live && setState({ faces: r.data, scanned: r.scanned }))
      .catch((e) => live && setState(msg(e, 'Could not load the faces.')));
    return () => {
      live = false;
    };
  }, [api, assetId]);

  return (
    <section aria-label="Faces" className="grid gap-2">
      <h3 className="text-sm font-semibold">Faces</h3>
      {state === 'loading' && <p className="text-sm text-neutral-600 dark:text-neutral-400">Looking for faces…</p>}
      {typeof state === 'string' && state !== 'loading' && <p role="alert" className="text-sm text-red-800 dark:text-red-200">{state}</p>}
      {typeof state === 'object' && !state.scanned && <p className="text-sm text-neutral-600 dark:text-neutral-400">Not checked for faces yet.</p>}
      {typeof state === 'object' && state.scanned && state.faces.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No faces found.</p>}
      {typeof state === 'object' && state.faces.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
          {state.faces.map((f) => (
            <li key={f.face_id} className="grid justify-items-start gap-1 rounded-lg border border-neutral-300 p-2 dark:border-neutral-700">
              {f.thumb_url ? <LoadingImage src={f.thumb_url} alt="A face found in this photo" className="size-16 rounded-md" compact /> : <div aria-hidden className="size-16 rounded-md bg-neutral-200 dark:bg-neutral-800" />}
              <IdChip id={f.face_id} label="Face ID" />
              <Link href={`/faces/?face=${encodeURIComponent(f.face_id)}`} className="inline-flex min-h-11 items-center text-sm font-medium underline">
                All photos with this face
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
