'use client';

import { useEffect, useRef } from 'react';
import { drawOverlays, type OverlayArt } from '../../lib/preview/overlays';
import type { Overlay } from '../../lib/reel-overlays';

/**
 * A see-through canvas laid over a plain <video> preview (the trim player, which has no ReelStage of its own). It draws the overlays at Reel time `ms`
 * with the same code as the stage. Taps pass through to the player.
 */
export default function OverlayCanvas({ overlays, art, ms }: { overlays: Overlay[]; art: OverlayArt; ms: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current?.getContext('2d');
    if (!c || !ref.current) return;
    c.clearRect(0, 0, ref.current.width, ref.current.height);
    drawOverlays(c, overlays, ms, ref.current.width, ref.current.height, art);
  }, [overlays, art, ms]);
  return <canvas ref={ref} width={540} height={960} aria-hidden className="pointer-events-none absolute inset-0 size-full" />;
}
