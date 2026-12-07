/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clampRect, nudge, sameRect, type Rect } from '../lib/crop';
import { STORY_AR, cropAtZoom, cropImageBox, dragCrop, pinchCrop, wheelFactor, zoomOf } from '../lib/preview/draw';

const MAX_ZOOM = 4;

/**
 * Move the picture under a fixed 9:16 window. Drag moves, wheel / pinch / slider zoom, arrow keys nudge (+ and - zoom).
 * Crop is in pixels of the upright original (the same space as the Library crop). Prop-driven: it does no network calls.
 * On a phone it fills the screen (above the tab bar): Done and Cancel in a top bar that never moves, and buttons for every drag
 * (arrows move, - and + zoom), so nothing needs a drag (WCAG 2.5.7). From `md` up it sits in the page.
 */
export default function ReelCropEditor({
  imageUrl,
  crop,
  storyCrop,
  onChange,
  onDone,
  onCancel,
}: {
  imageUrl: string;
  /** The crop to start from, in photo pixels. */
  crop: Rect | null;
  /** The Story variant's crop, for "Reset to Story crop". */
  storyCrop: Rect;
  /** Called while dragging so the stage behind can follow. */
  onChange?: (r: Rect) => void;
  onDone: (r: Rect) => void;
  onCancel?: () => void;
}) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [rect, setRect] = useState<Rect>(crop ?? storyCrop);
  const win = useRef<HTMLDivElement>(null);
  const [winW, setWinW] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ start: Rect; x: number; y: number; dist: number } | null>(null);

  const set = (r: Rect) => {
    setRect(r);
    onChange?.(r);
  };

  // The window's width in CSS px sets the scale of the picture under it.
  useLayoutEffect(() => {
    const el = win.current;
    if (!el) return;
    const read = () => setWinW(el.getBoundingClientRect().width);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Once the real size is known, make the starting crop valid for it.
  useEffect(() => {
    if (natural) setRect((r) => clampRect(r, natural.w, natural.h, STORY_AR));
  }, [natural]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const box = natural && winW > 0 ? cropImageBox(rect, natural, winW) : null;
  const distance = () => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };

  function down(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gesture.current = { start: rect, x: e.clientX, y: e.clientY, dist: distance() };
  }
  function move(e: React.PointerEvent) {
    const g = gesture.current;
    if (!g || !natural || !box || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size >= 2 && g.dist > 0) set(pinchCrop(g.start, distance() / g.dist, natural));
    else if (pointers.current.size === 1) set(dragCrop(g.start, e.clientX - g.x, e.clientY - g.y, box.k, natural));
  }
  function up(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    // A finger left: carry on from the current crop with the finger that is still down.
    const left = [...pointers.current.values()][0];
    gesture.current = left ? { start: rect, x: left.x, y: left.y, dist: 0 } : null;
  }
  function wheel(e: React.WheelEvent) {
    if (natural) set(pinchCrop(rect, wheelFactor(e.deltaY), natural));
  }
  function key(e: React.KeyboardEvent) {
    if (!natural) return;
    const next = nudge(rect, e.key, e.shiftKey, natural.w, natural.h, STORY_AR);
    if (next) {
      e.preventDefault();
      // nudge's + and - change the width by 1% of the photo; the arrows move by the same step.
      set(next);
    }
  }
  // The same steps as the keys, for the on-screen buttons.
  function step(k: string) {
    const next = natural ? nudge(rect, k, false, natural.w, natural.h, STORY_AR) : null;
    if (next) set(next);
  }

  const zoom = natural ? zoomOf(rect, natural) : 1;
  const changed = !sameRect(rect, crop ?? storyCrop);

  return (
    <div role="dialog" aria-modal="true" aria-label="Crop this photo for the Reel" className="fixed inset-0 z-[60] flex flex-col overflow-y-auto bg-white md:static md:z-auto md:grid md:gap-3 md:overflow-visible md:rounded-xl md:border md:border-neutral-300 md:p-4 dark:bg-neutral-950 dark:md:border-neutral-700">
      {/* Top bar: always in view, above the tab bar, so a crop can always be confirmed or dropped. */}
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-neutral-200 bg-white px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:static md:border-0 md:p-0 dark:border-neutral-800 dark:bg-neutral-950">
        {onCancel ? (
          <button type="button" onClick={onCancel} className="min-h-11 min-w-11 rounded-lg px-3 font-medium underline">
            Cancel
          </button>
        ) : (
          <span />
        )}
        <h3 className="min-w-0 flex-1 truncate text-center font-semibold">Crop for the Reel</h3>
        <button type="button" onClick={() => onDone(rect)} className="min-h-11 min-w-11 rounded-lg bg-brand px-4 font-semibold text-white">
          Done
        </button>
      </div>

      <div className="grid gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:p-0">
        {/* The window is fixed (9:16). The photo is the part that moves; everything outside the window is dimmed. */}
        <div className="relative mx-auto h-[min(46dvh,520px)] w-full max-w-xl select-none overflow-hidden rounded-lg bg-neutral-900 md:h-[min(52dvh,520px)]" style={{ touchAction: 'none' }} onWheel={wheel}>
          <div
            ref={win}
            tabIndex={0}
            role="group"
            aria-label={`Crop window, ${rect.w} by ${rect.h} pixels at ${rect.x}, ${rect.y}. Arrow keys move the picture. Plus and minus zoom. Shift for bigger steps.`}
            onKeyDown={key}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            className="absolute left-1/2 top-1/2 aspect-[9/16] h-full -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none overflow-visible outline-2 outline-brand focus-visible:outline-4"
          >
            <img
              src={imageUrl}
              alt="Original photo"
              draggable={false}
              onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              className="pointer-events-none absolute max-w-none"
              style={box ? { left: box.left, top: box.top, width: box.width, height: box.height } : { visibility: 'hidden' }}
            />
            {/* A sibling drawn after the photo: a shadow on the window itself would sit under the photo, not over it. */}
            <div aria-hidden className="pointer-events-none absolute inset-0 border-2 border-white" style={{ boxShadow: '0 0 0 9999px rgba(0,0,0,0.6)' }} />
          </div>
        </div>

        <label className="flex items-center gap-3 text-sm">
          <span className="w-12">Zoom</span>
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={Math.min(MAX_ZOOM, zoom)}
            disabled={!natural}
            onChange={(e) => natural && set(cropAtZoom(rect, Number(e.target.value), natural))}
            className="h-11 min-w-0 flex-1"
            aria-label="Zoom"
          />
          <span className="w-12 text-right tabular-nums">{zoom.toFixed(2)}×</span>
        </label>

        {/* One tap, one step: the same as the arrow keys and + and -. */}
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2" role="group" aria-label="Move and zoom with buttons">
          <div className="flex gap-2">
            {STEP_BUTTONS.map((b) => (
              <button key={b.key} type="button" disabled={!natural} onClick={() => step(b.key)} aria-label={b.label} className={STEP_BTN}>
                <span aria-hidden>{b.icon}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            {ZOOM_BUTTONS.map((b) => (
              <button key={b.key} type="button" disabled={!natural} onClick={() => step(b.key)} aria-label={b.label} className={STEP_BTN}>
                <span aria-hidden>{b.icon}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => set(natural ? clampRect(storyCrop, natural.w, natural.h, STORY_AR) : storyCrop)} disabled={sameRect(rect, storyCrop)} className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-50 dark:border-neutral-700">
          Reset to Story crop
        </button>
          {changed && <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100">Custom crop</span>}
        </div>
      </div>
    </div>
  );
}

const STEP_BTN = 'flex size-11 items-center justify-center rounded-lg border border-neutral-300 text-lg disabled:opacity-50 dark:border-neutral-700';
const STEP_BUTTONS = [
  { key: 'ArrowLeft', icon: '←', label: 'Move crop left' },
  { key: 'ArrowUp', icon: '↑', label: 'Move crop up' },
  { key: 'ArrowDown', icon: '↓', label: 'Move crop down' },
  { key: 'ArrowRight', icon: '→', label: 'Move crop right' },
];
const ZOOM_BUTTONS = [
  // A wider crop shows more of the photo, so the key '+' (grow the crop) is zoom out and '-' is zoom in.
  { key: '+', icon: '−', label: 'Zoom out' },
  { key: '-', icon: '+', label: 'Zoom in' },
];
