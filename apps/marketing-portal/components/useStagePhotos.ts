'use client';

import { useEffect, useRef, useState } from 'react';
import { STAGE_W, decodePhoto, releasePhotos, type Source } from '../lib/preview/draw';
import type { Crop, Photo } from '../lib/reels';

/** What to decode for a photo: the original with its crop, or (no original link) the small picture as it is. */
export function photoKey(p: Pick<Photo, 'variantId' | 'originalUrl' | 'thumbUrl' | 'storyCrop'>, crops: Record<string, Crop>): { key: string; url: string | null; crop: Crop | null } {
  const url = p.originalUrl ?? p.thumbUrl ?? null;
  const crop = p.originalUrl ? crops[p.variantId] ?? p.storyCrop ?? null : null;
  return { key: `${p.variantId}|${url}|${crop ? `${crop.x},${crop.y},${crop.w},${crop.h}` : '-'}`, url, crop };
}

/** What to tell the person while the preview prepares, or null when it is ready. Photos first (nothing to draw), then the song. */
export function previewWaitText(loadingPhotos: number, totalPhotos: number, anyReady: boolean, songState: 'none' | 'loading' | 'ready' | 'fallback'): string | null {
  if (loadingPhotos > 0 && !anyReady) return `Loading photos ${totalPhotos - loadingPhotos} of ${totalPhotos}`;
  if (songState === 'loading') return 'Loading the song';
  return null;
}

/**
 * Decoded, cropped photos for the stage, by variant id. Decodes each photo once per crop; a changed crop decodes that photo again.
 * Superseded bitmaps are closed a second later (the stage may still be drawing one). Everything is closed on unmount.
 * `failed` lists the photos that could not be loaded. `loading` counts the photos still being decoded.
 */
export function useStagePhotos(photos: Photo[], crops: Record<string, Crop>, width: number = STAGE_W.low) {
  const [map, setMap] = useState<Record<string, Source | undefined>>({});
  const [failed, setFailed] = useState<string[]>([]);
  const [loading, setLoading] = useState(0);
  const cache = useRef(new Map<string, Source>());
  const pending = useRef(new Set<string>());
  const latest = useRef<() => void>(() => undefined);

  useEffect(() => {
    const wanted = photos.map((p) => ({ p, ...photoKey(p, crops) }));
    const publish = () => {
      const next: Record<string, Source | undefined> = {};
      for (const w of wanted) next[w.p.variantId] = cache.current.get(w.key);
      setMap(next);
      setLoading(wanted.filter((w) => pending.current.has(w.key)).length);
      const keep = new Set(wanted.map((w) => w.key));
      const stale = [...cache.current.entries()].filter(([k]) => !keep.has(k));
      if (stale.length) {
        for (const [k] of stale) cache.current.delete(k);
        setTimeout(() => releasePhotos(Object.fromEntries(stale.map(([k, s]) => [k, s]))), 1000);
      }
    };
    latest.current = publish;
    publish();
    for (const w of wanted) {
      if (!w.url || cache.current.has(w.key) || pending.current.has(w.key)) continue;
      pending.current.add(w.key);
      decodePhoto(w.url, w.crop, width)
        .then((s) => {
          cache.current.set(w.key, s);
          setFailed((f) => f.filter((id) => id !== w.p.variantId));
        })
        .catch(() => setFailed((f) => (f.includes(w.p.variantId) ? f : [...f, w.p.variantId])))
        .finally(() => {
          pending.current.delete(w.key);
          latest.current();
        });
    }
    latest.current();
  }, [photos, crops, width]);

  useEffect(() => {
    const c = cache.current;
    return () => {
      releasePhotos(Object.fromEntries([...c.entries()]));
      c.clear();
    };
  }, []);

  return { photos: map, failed, loading };
}
