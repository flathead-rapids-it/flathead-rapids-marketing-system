'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import IdChip from './IdChip';
import LoadingImage from './LoadingImage';
import { msg } from './ui';
import { ApiError } from '../lib/api';
import type { PhotoFace, createApi } from '../lib/api';

type Api = ReturnType<typeof createApi>;
type Loaded = { faces: PhotoFace[]; scanned: boolean; status: string | null; reason: string | null };

/** Why a scan did not produce faces, in words for staff. */
const WHY: Record<string, string> = {
  monthly_cap: "This month's face scan limit is reached. The photo is waiting.",
  hidden_duplicate: 'This photo is a hidden copy of another photo. Scan the kept photo instead.',
  too_many_attempts: 'The scan failed too many times. Try again.',
  too_long: 'The scan took too long. Try again.',
};
const POLL_MS = 3000;
const POLL_MAX = 100; // about 5 minutes; the nightly sweep finishes what is still queued
const muted = 'text-sm text-neutral-600 dark:text-neutral-400';

/** The faces found in one photo: a small picture, the short face ID with a copy button, and a link to every photo with that face. Staff can queue a scan from here. */
export default function FaceChips({ assetId, api }: { assetId: string; api: Api }) {
  const [state, setState] = useState<Loaded | 'loading' | string>('loading');
  const [asking, setAsking] = useState(false); // the click is on its way to the server
  const [waiting, setWaiting] = useState(false); // a scan is queued or running
  const [problem, setProblem] = useState<string | null>(null);
  const [named, setNamed] = useState(false); // a face has a person attached: "Scan again anyway" is offered
  const section = useRef<HTMLElement>(null);
  const polls = useRef(0);

  const load = useCallback(
    () => api.assetFaces(assetId).then((r): Loaded => ({ faces: r.data, scanned: r.scanned, status: r.scan_status ?? null, reason: r.scan_reason ?? null })),
    [api, assetId]
  );
  const show = () => requestAnimationFrame(() => section.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }));
  const running = (r: Loaded) => r.status === 'queued' || r.status === 'scanning';

  useEffect(() => {
    let live = true;
    setState('loading');
    setWaiting(false);
    setProblem(null);
    setNamed(false);
    load()
      .then((r) => {
        if (!live) return;
        setState(r);
        setWaiting(running(r));
      })
      .catch((e) => live && setState(msg(e, 'Could not load the faces.')));
    return () => {
      live = false;
    };
  }, [load]);

  // While a scan is queued or running, ask every few seconds. It stops on a result, after about 5 minutes, or when the page changes.
  useEffect(() => {
    if (!waiting) return;
    polls.current = 0;
    let live = true;
    const t = setInterval(() => {
      if (++polls.current > POLL_MAX) return setWaiting(false);
      load()
        .then((r) => {
          if (!live) return;
          setState(r);
          if (!running(r)) {
            setWaiting(false);
            show();
          }
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [waiting, load]);

  const scan = async (rescan: boolean, confirm: boolean) => {
    setAsking(true);
    setProblem(null);
    setNamed(false);
    try {
      await api.scanAssetFaces(assetId, { rescan, ...(confirm ? { confirm_named: true } : {}) });
      setState(await load());
      setWaiting(true);
      show();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'HAS_NAMED') setNamed(true);
      setProblem(msg(e, 'Could not start the scan.'));
    } finally {
      setAsking(false);
    }
  };

  const ok = typeof state === 'object';
  const busy = asking || waiting;
  const clean = ok && state.scanned && (state.status === 'scanned' || state.status === null);
  const why = ok && !busy && !clean && state.status ? WHY[state.reason ?? ''] ?? (state.status === 'failed' ? 'The last scan failed. Try again.' : state.status === 'budget_paused' ? WHY.monthly_cap : null) : null;

  return (
    <section ref={section} aria-label="Faces" className="grid min-w-0 gap-2">
      <h3 className="text-sm font-semibold">Faces</h3>
      {state === 'loading' && <p className={muted}>Looking for faces…</p>}
      {typeof state === 'string' && state !== 'loading' && <p role="alert" className="text-sm text-red-800 dark:text-red-200">{state}</p>}
      {ok && busy && (
        <p role="status" className={`flex items-center gap-2 ${muted}`}>
          <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />
          {asking ? 'Starting the scan…' : state.status === 'scanning' ? 'Scanning this photo…' : 'Waiting for the scan to start…'}
        </p>
      )}
      {ok && !busy && !state.scanned && <p className={muted}>Not checked for faces yet.</p>}
      {ok && !busy && clean && state.faces.length === 0 && <p className={muted}>No faces found.</p>}
      {why && <p className={muted}>{why}</p>}
      {problem && <p role="alert" className="text-sm text-red-800 [overflow-wrap:anywhere] dark:text-red-200">{problem}</p>}
      {ok && state.faces.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(10rem,100%),1fr))] gap-3">
          {state.faces.map((f) => (
            <li key={f.face_id} className="grid min-w-0 justify-items-start gap-1 rounded-lg border border-neutral-300 p-2 dark:border-neutral-700">
              {f.thumb_url ? <LoadingImage src={f.thumb_url} alt="A face found in this photo" className="size-16 rounded-md" compact /> : <div aria-hidden className="size-16 rounded-md bg-neutral-200 dark:bg-neutral-800" />}
              <IdChip id={f.face_id} label="Face ID" />
              <Link href={`/faces/?face=${encodeURIComponent(f.face_id)}`} className="inline-flex min-h-11 items-center text-sm font-medium underline">
                All photos with this face
              </Link>
            </li>
          ))}
        </ul>
      )}
      {ok && !busy && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => scan(clean, false)} className="min-h-11 rounded-lg border border-neutral-300 px-4 text-sm font-medium dark:border-neutral-700">
            {clean ? 'Scan again' : 'Scan this photo'}
          </button>
          {named && (
            <button type="button" onClick={() => scan(true, true)} className="min-h-11 rounded-lg border border-red-700 px-4 text-sm font-semibold text-red-700 dark:border-red-300 dark:text-red-300">
              Scan again anyway
            </button>
          )}
        </div>
      )}
    </section>
  );
}
