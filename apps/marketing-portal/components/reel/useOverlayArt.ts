'use client';

import { useEffect, useMemo, useState } from 'react';
import type { TextFont } from '@frys/reel-plan';
import { useApi } from '../Shell';
import { ensureFonts, frameUrl, stampUrl, type OverlayArt } from '../../lib/preview/overlays';
import type { Overlay } from '../../lib/reel-overlays';

const images = new Map<string, HTMLImageElement>();
const waiting = new Set<string>();

/** One picture, loaded once for the whole page. `onLoad` runs when it is ready. Returns it only when it is ready to draw. */
function picture(url: string, onLoad: () => void): HTMLImageElement | null {
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.src = url;
    images.set(url, img);
  }
  if (img.complete && img.naturalWidth > 0) return img;
  if (!waiting.has(url)) {
    waiting.add(url);
    img.addEventListener('load', () => { waiting.delete(url); onLoad(); }, { once: true });
    img.addEventListener('error', () => waiting.delete(url), { once: true });
  }
  return null;
}

/**
 * The pictures the overlays need (stamps, frames, logos) and the fonts of the text ones. Returns an `art` that is a new object each time
 * something finishes loading, so the stage draws again. Logo links come from the Library (signed links, fetched once per logo).
 */
export function useOverlayArt(overlays: Overlay[]): { art: OverlayArt; loading: boolean } {
  const api = useApi();
  const [tick, setTick] = useState(0);
  const [logos, setLogos] = useState<Record<string, string | null>>({});
  const bump = () => setTick((t) => t + 1);

  const logoIds = useMemo(() => [...new Set(overlays.filter((o) => o.kind === 'logo' && o.asset_id).map((o) => o.asset_id as string))].sort().join(','), [overlays]);
  useEffect(() => {
    let live = true;
    for (const id of logoIds ? logoIds.split(',') : []) {
      if (id in logos) continue;
      setLogos((l) => ({ ...l, [id]: null }));
      api.asset(id).then((a) => { if (live) setLogos((l) => ({ ...l, [id]: a.view_url ?? a.thumb_url ?? null })); }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [logoIds]); // eslint-disable-line react-hooks/exhaustive-deps -- `logos` only says what is already asked for

  const fonts = useMemo(() => [...new Set(overlays.filter((o) => o.kind === 'text' && o.style).map((o) => o.style!.font))].sort().join(','), [overlays]);
  const [fontsReady, setFontsReady] = useState('');
  useEffect(() => {
    if (!fonts || fontsReady === fonts) return;
    let live = true;
    void ensureFonts(fonts.split(',') as TextFont[]).then(() => { if (live) { setFontsReady(fonts); bump(); } });
    return () => { live = false; };
  }, [fonts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Rebuilt when a picture arrives (tick) or the logo links arrive. `art` is read while drawing, so it asks for pictures lazily.
  const art = useMemo<OverlayArt>(() => ({
    stamp: (n) => picture(stampUrl(n), bump),
    frame: (n) => picture(frameUrl(n), bump),
    logo: (id) => (logos[id] ? picture(logos[id] as string, bump) : null),
  }), [tick, logos]); // eslint-disable-line react-hooks/exhaustive-deps
  return { art, loading: !!fonts && fontsReady !== fonts };
}
