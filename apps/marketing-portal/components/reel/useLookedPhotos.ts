'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Source } from '../../lib/preview/draw';
import { applyLookToData, lookOf, type LookName, type PhotoLooks } from '../../lib/reel-look';

/**
 * Widest picture a look is painted on. A 1080 wide photo has 2 million pixels and a phone needs seconds for it, so the looked copy is 720 wide
 * (the stage canvas is 540). shortcut: a 3x zoom on a looked photo is a little softer than the render; raise it if that shows.
 */
export const LOOK_MAX_W = 720;

/** One photo with a look painted on, in a new canvas. The original is not touched. */
export function lookedCanvas(src: Source, name: LookName, maxW = LOOK_MAX_W): HTMLCanvasElement | null {
  const w = Math.min(src.width, maxW);
  const h = Math.max(1, Math.round((src.height * w) / src.width));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(src, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h);
    applyLookToData(name, px.data);
    ctx.putImageData(px, 0, 0);
  } catch {
    return null; // a picture the browser will not let us read: the photo is shown without the look
  }
  return c;
}

type Done = Record<string, { name: LookName; source: Source; canvas: HTMLCanvasElement }>;

/**
 * The stage photos with the Reel's look (and each photo's own look) painted on, once per photo and look, a photo at a time so the page stays usable.
 * `busy` is true while that runs: show a spinner. Until a photo is ready it shows its last version, so a change of look never flashes the plain photo.
 */
export function useLookedPhotos(sources: Record<string, Source | undefined>, look: LookName, looks: PhotoLooks | undefined): { photos: Record<string, Source | undefined>; busy: boolean } {
  const [done, setDone] = useState<Done>({});
  const [busy, setBusy] = useState(false);
  const live = useRef(0);
  const key = JSON.stringify(looks ?? {});

  useEffect(() => {
    const run = ++live.current;
    const want = Object.entries(sources).filter((e): e is [string, Source] => !!e[1] && lookOf(look, looks, e[0]) !== 'none');
    const todo = want.filter(([id, s]) => done[id]?.name !== lookOf(look, looks, id) || done[id]?.source !== s);
    if (!todo.length) { setBusy(false); return; }
    setBusy(true);
    void (async () => {
      const next: Done = {};
      for (const [id, s] of todo) {
        await new Promise((r) => setTimeout(r, 0)); // let the page draw between photos
        if (live.current !== run) return;
        const name = lookOf(look, looks, id);
        const canvas = lookedCanvas(s, name);
        if (canvas) next[id] = { name, source: s, canvas };
        setDone((d) => ({ ...d, ...next }));
      }
      if (live.current === run) setBusy(false);
    })();
    return () => { live.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `done` is read as a cache, not a trigger
  }, [sources, look, key]);

  // One object until something changes: the stage redraws when `photos` changes.
  const photos = useMemo(() => {
    const out: Record<string, Source | undefined> = { ...sources };
    for (const [id, s] of Object.entries(sources)) {
      if (!s || lookOf(look, looks, id) === 'none') continue;
      const d = done[id];
      if (d) out[id] = d.canvas as unknown as Source;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `looks` is tracked by `key`
  }, [sources, done, look, key]);
  return { photos, busy };
}
