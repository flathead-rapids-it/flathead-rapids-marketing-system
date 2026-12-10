'use client';

/* eslint-disable @next/next/no-img-element -- data: thumbnails */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import { cachedThumb, loadThumb, type ThumbReply } from '../lib/thumbs';
import { ApiError } from '../lib/api';

/** Queue thumbnail: a small picture made by the server, fetched when it scrolls near. Spinner while it loads, Retry on failure. */
export default function ModThumb({ id, mime, className = 'size-12' }: { id: string; mime: string | null; className?: string }) {
  const api = useApi();
  const isImage = !mime || mime.startsWith('image/');
  const [src, setSrc] = useState<string | undefined>(() => cachedThumb(id));
  const [state, setState] = useState<'idle' | 'loading' | 'none' | 'error'>('idle');
  const box = useRef<HTMLDivElement>(null);

  const start = useCallback(() => {
    setState('loading');
    loadThumb((i) => api.request<ThumbReply>('GET', `/guard/v1/moderation/queue/${encodeURIComponent(i)}/thumb`), id).then(
      (s) => {
        setSrc(s);
        setState('idle');
      },
      (e) => setState(e instanceof ApiError && e.status === 415 ? 'none' : 'error')
    );
  }, [api, id]);

  useEffect(() => {
    setSrc(cachedThumb(id));
  }, [id]);

  // Start when the box is near the screen. 200 px early, so most are ready before they are seen.
  useEffect(() => {
    if (!isImage || src || state !== 'idle') return;
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return start();
    const io = new IntersectionObserver(
      (e) => {
        if (e.some((x) => x.isIntersecting)) {
          io.disconnect();
          start();
        }
      },
      { rootMargin: '200px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [isImage, src, state, start]);

  return (
    <div ref={box} className={`relative shrink-0 overflow-hidden rounded bg-neutral-100 dark:bg-neutral-900 ${className}`}>
      {src && <img src={src} alt="" className="size-full object-cover" />}
      {!src && (state === 'loading' || (state === 'idle' && isImage)) && (
        <div role="status" aria-label="Loading thumbnail" className="grid size-full place-items-center">
          <span aria-hidden className="size-5 rounded-full border-2 border-neutral-300 border-t-brand motion-safe:animate-spin dark:border-neutral-600 dark:border-t-brand" />
        </div>
      )}
      {!src && (state === 'none' || !isImage) && (
        <div className="grid size-full place-items-center text-xs font-semibold text-neutral-600 dark:text-neutral-400">
          {mime?.startsWith('video/') ? '▶' : (mime?.split('/')[1] ?? 'FILE').toUpperCase().slice(0, 4)}
        </div>
      )}
      {!src && state === 'error' && (
        <button type="button" onClick={start} aria-label="Retry loading thumbnail" className="grid size-full place-items-center text-xs font-medium underline">
          Retry
        </button>
      )}
    </div>
  );
}
