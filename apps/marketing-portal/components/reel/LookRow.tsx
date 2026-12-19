'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { decodePhoto, type Source } from '../../lib/preview/draw';
import { setParams } from '../../lib/deeplink';
import { LOOK_FILTER_ID, LOOK_LABELS, LOOK_NAMES, applyLookToData, lookParam, lookSvg, type LookName } from '../../lib/reel-look';
import type { Photo } from '../../lib/reels';

/** The look of a video Reel, for the two video previews (they cannot take it as a prop: one sits in another component's portal). */
const LookCtx = createContext<LookName>('none');
export const useLook = () => useContext(LookCtx);

/** SVG filters, one per look, for a <video> shown as it is (the picture stage paints looks on its pixels instead). Render once, near the video. */
export function LookDefs() {
  return (
    <svg aria-hidden width="0" height="0" className="absolute size-0">
      <defs>
        {LOOK_NAMES.filter((n) => n !== 'none').map((n) => {
          const f = lookSvg(n)!;
          return (
            <filter key={n} id={LOOK_FILTER_ID(n)} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
              <feColorMatrix type="matrix" values={f.matrix} />
              <feComponentTransfer>
                <feFuncR type="linear" slope={f.slope[0]} intercept={f.intercept[0]} />
                <feFuncG type="linear" slope={f.slope[1]} intercept={f.intercept[1]} />
                <feFuncB type="linear" slope={f.slope[2]} intercept={f.intercept[2]} />
              </feComponentTransfer>
            </filter>
          );
        })}
      </defs>
    </svg>
  );
}

/** Keeps `?look=` equal to the look, also when a draft or a re-opened Reel put it there (the row's own click writes it too). */
export function useLookInUrl(look: LookName, on = true) {
  useEffect(() => { if (on) setParams({ look: lookParam(look) }); }, [look, on]);
}

export function LookProvider({ look, children }: { look: LookName; children: ReactNode }) {
  return (
    <LookCtx.Provider value={look}>
      <LookDefs />
      {children}
    </LookCtx.Provider>
  );
}

const SW_W = 48;
const SW_H = 85;

/** Colour bars and a grey ramp, for when a photo is not there (a video Reel, or a photo that did not load). */
function drawSample(ctx: CanvasRenderingContext2D) {
  const bars = ['#d94a3a', '#e8a33d', '#e9d84a', '#4aa361', '#3a8fd9', '#7a4ad9'];
  bars.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(0, (i * SW_H * 0.7) / bars.length, SW_W, (SW_H * 0.7) / bars.length + 1); });
  const g = ctx.createLinearGradient(0, 0, SW_W, 0);
  g.addColorStop(0, '#000');
  g.addColorStop(1, '#fff');
  ctx.fillStyle = g;
  ctx.fillRect(0, SW_H * 0.7, SW_W, SW_H * 0.3);
}

/** A small picture of the current photo with one look painted on it. Needs no network when `bitmap` is given. */
function Swatch({ name, bitmap }: { name: LookName; bitmap: Source | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.clearRect(0, 0, SW_W, SW_H);
    if (bitmap) ctx.drawImage(bitmap, 0, 0, SW_W, SW_H);
    else drawSample(ctx);
    try {
      const px = ctx.getImageData(0, 0, SW_W, SW_H);
      applyLookToData(name, px.data);
      ctx.putImageData(px, 0, 0);
    } catch { /* a photo the browser will not let us read stays plain */ }
  }, [name, bitmap]);
  return <canvas ref={ref} width={SW_W} height={SW_H} aria-hidden className="h-[4.25rem] w-10 rounded bg-neutral-200 dark:bg-neutral-800" />;
}

/**
 * The "Look" row of the Motion sheet: six looks as small swatches of the current photo, and (for photo Reels) a choice for the selected photo.
 * The Reel look is also kept in the address (?look=), so a reload or a shared link opens the same look.
 */
export default function LookRow({ look, onLook, photo, photoLabel, photoLook, onPhotoLook, busy = false }: {
  look: LookName;
  onLook: (n: LookName) => void;
  /** The photo the swatches are painted on (the one under the playhead or the selected one). Without it colour bars are used. */
  photo?: Photo | null;
  /** Names that photo in the choice, e.g. "photo 3". */
  photoLabel?: string;
  /** The selected photo's own look; undefined means "same as the Reel". Omit onPhotoLook for a video Reel. */
  photoLook?: LookName;
  onPhotoLook?: (n: LookName | undefined) => void;
  /** A look is being painted on the photos of the preview. */
  busy?: boolean;
}) {
  const [bitmap, setBitmap] = useState<Source | null>(null);
  const url = photo?.thumbUrl ?? null;
  useEffect(() => {
    setBitmap(null);
    if (!url) return;
    let live = true;
    decodePhoto(url, null, 96).then((b) => { if (live) setBitmap(b); }).catch(() => undefined);
    return () => { live = false; };
  }, [url]);
  const pick = (n: LookName) => { onLook(n); setParams({ look: lookParam(n) }); };
  return (
    <div role="group" aria-label="Look" data-testid="look-row" className="grid min-w-0 gap-2 text-sm">
      <p className="flex items-center gap-2 font-medium">
        Look
        {busy && <span role="status" className="flex items-center gap-1 text-xs font-normal text-neutral-600 dark:text-neutral-400"><span aria-hidden className="size-3 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />Applying the look</span>}
      </p>
      <div data-testid="look-chips" className="flex flex-wrap gap-2 pb-1">
        {LOOK_NAMES.map((n) => (
          <button key={n} type="button" aria-pressed={look === n} onClick={() => pick(n)} className={`grid min-h-11 min-w-16 shrink-0 justify-items-center gap-1 rounded-lg border-2 p-1 text-xs font-medium ${look === n ? 'border-brand' : 'border-transparent'}`}>
            <Swatch name={n} bitmap={bitmap} />
            {LOOK_LABELS[n]}
          </button>
        ))}
      </div>
      {onPhotoLook && (
        <label className="grid max-w-xs gap-1">
          <span>Different on this photo{photoLabel ? ` (${photoLabel})` : ''}</span>
          <select value={photoLook ?? ''} onChange={(e) => onPhotoLook(e.target.value ? (e.target.value as LookName) : undefined)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
            <option value="">Same as the Reel ({LOOK_LABELS[look]})</option>
            {LOOK_NAMES.map((n) => <option key={n} value={n}>{LOOK_LABELS[n]}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}
