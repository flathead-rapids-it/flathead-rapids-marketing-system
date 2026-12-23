'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import LoadingImage from '../LoadingImage';
import { useQueryParam } from '../useQueryParam';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { setParams } from '../../lib/deeplink';
import { PERSON_PHOTO_PAGE, clock, facesHref, facesApi, libraryHref, pageParam, type PersonPhotos } from '../../lib/faces-api';
import { useApi } from '../Shell';
import { muted } from './parts';

/**
 * Photos of one person: only faces staff NAMED and confirmed (Faces page), people merged into this one included.
 * 60 a page; the page is in the address (?page=). Staff only (the tab is hidden for others and the API checks again).
 */
export function PersonPhotosPanel({ personId }: { personId: string }) {
  const shared = useApi();
  const api = useMemo(() => facesApi(shared), [shared]);
  const [pageQ, , ready] = useQueryParam('page');
  const page = pageParam(pageQ);
  const [data, setData] = useState<PersonPhotos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [tries, setTries] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    setBusy(true);
    setError(null);
    api
      .personPhotos(personId, page * PERSON_PHOTO_PAGE)
      .then((r) => {
        if (!live) return;
        setData(r.data);
        // A page change moves the grid: bring it into view (not on the first load).
        if (!first.current) top.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
        first.current = false;
      })
      .catch((e) => live && setError(msg(e, 'Could not load photos.')))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [api, personId, page, ready, tries]);

  const total = data?.total ?? 0;
  const from = total === 0 ? 0 : page * PERSON_PHOTO_PAGE + 1;
  const to = Math.min(total, page * PERSON_PHOTO_PAGE + (data?.photos.length ?? 0));
  const go = (p: number) => setParams({ page: p ? String(p) : null }, 'push');

  return (
    <section ref={top} aria-label="Photos" className="grid scroll-mt-16 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Photos</h2>
        <a href={facesHref(personId)} className={`${secondary} inline-flex items-center`}>Open in Faces</a>
      </div>
      {error && (
        <div className="grid gap-2"><Alert>{error}</Alert><div><BusyButton variant="secondary" busy={busy} busyLabel="Loading…" onClick={() => setTries((n) => n + 1)}>Try again</BusyButton></div></div>
      )}
      {!data && !error && <p role="status" className={muted}>Loading photos…</p>}
      {data && (
        <p role="status" aria-live="polite" className={`text-sm ${muted}`}>
          {total === 0 ? '' : `Photos ${from} to ${to} of ${total}${data.videos ? ` (${data.videos} video${data.videos === 1 ? '' : 's'})` : ''}. Named faces only.`}
        </p>
      )}
      {data && total === 0 && (
        <p role="status">
          No photos linked yet. <a href="/faces/" className="font-medium underline">Name faces</a> to link photos to this person.
        </p>
      )}
      {data && total > 0 && (
        <ul className={`grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3 ${busy ? 'opacity-60' : ''}`} aria-busy={busy}>
          {data.photos.map((p) => (
            <li key={p.asset_id} className="min-w-0">
              <a href={libraryHref(p)} className="grid gap-1" aria-label={`${p.media_type === 'video' ? 'Video' : 'Photo'} ${p.name}`}>
                <span className="relative block">
                  {p.thumb_url ? <LoadingImage src={p.thumb_url} alt="" className="aspect-square w-full rounded-md" /> : <span aria-hidden className="block aspect-square w-full rounded-md bg-neutral-200 dark:bg-neutral-800" />}
                  {p.video && (
                    <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 text-xs font-medium text-white">
                      ▶ {(p.video.frame_ms ?? p.video.first_ms) !== null ? clock(p.video.frame_ms ?? p.video.first_ms ?? 0) : 'Video'}
                    </span>
                  )}
                </span>
                <span className="truncate text-sm">{p.name}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {data && total > PERSON_PHOTO_PAGE && (
        <div className="flex flex-wrap items-center gap-2">
          <BusyButton variant="secondary" busy={busy && page > 0} busyLabel="Loading…" disabled={page === 0 || busy} onClick={() => go(page - 1)}>Previous</BusyButton>
          <BusyButton variant="secondary" busy={busy && to < total} busyLabel="Loading…" disabled={to >= total || busy} onClick={() => go(page + 1)}>Next</BusyButton>
        </div>
      )}
    </section>
  );
}
