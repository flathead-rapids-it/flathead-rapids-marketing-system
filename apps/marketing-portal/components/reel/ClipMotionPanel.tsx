/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useRef, useState } from 'react';
import type { Focus } from '@frys/reel-plan';
import type { PhotoFace } from '../../lib/api';
import type { Crop, Photo } from '../../lib/reels';
import { decodePhoto } from '../../lib/preview/draw';
import { photoKey } from '../useStagePhotos';
import {
  DEFAULT_EASE, EASES, MAX_ZOOM, PRESETS, SOFT_ZOOM, STRENGTHS, boxOf, clampFraming, faceGuard, focusFromFaces, isStill, moveFraming, presetMove, presetOf, swapMove, zoomFraming,
  type FramesMove, type Preset, type Strength,
} from '../../lib/reel-frames';
import { revealSection, REVEAL_MARGIN } from '../../lib/scroll';
import { useApi } from '../Shell';
import IdChip from '../IdChip';
import Wait from '../Wait';

type End = 'from' | 'to';
const chip = 'min-h-11 rounded-full border px-3 text-sm font-medium';
const on = 'border-brand bg-brand text-white';
const off = 'border-neutral-300 dark:border-neutral-700';
const small = 'min-h-11 min-w-11 rounded-lg border border-neutral-300 px-2 text-sm font-medium dark:border-neutral-700';

/**
 * Zoom, pan and ease for one photo. Presets set both ends; the two boxes (Start green, End orange) are the same 9:16 window at the
 * start and the end of the photo. Every drag has a button or key as well. The move is a prop, so the preview behind follows each change.
 * `reveal`: scroll into view on open (a tap opened it, not a page load).
 */
export default function ClipMotionPanel({
  photo, crop = null, index, count, move, base, onChange, onApplyAll, onReset, onClose, reveal = false,
}: {
  photo: Photo;
  /** The person's custom crop of this photo, if any. The stage shows the same picture the Reel uses: this crop, else the Story crop. */
  crop?: Crop | null;
  index: number;
  count: number;
  /** This photo's own move, or null while it follows the Reel-wide motion. */
  move: FramesMove | null;
  /** What the photo does now without its own move (the Reel-wide motion as a move). */
  base: FramesMove;
  onChange: (m: FramesMove) => void;
  onApplyAll: (m: FramesMove) => void;
  onReset: () => void;
  onClose: () => void;
  reveal?: boolean;
}) {
  const api = useApi();
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<End>('from');
  const [strength, setStrength] = useState<Strength>('normal');
  const cur = move ?? base;
  const { preset, strength: found } = presetOf(cur);
  const shownPreset: Preset = move ? preset : 'custom';
  const drag = useRef<{ end: End; mode: 'move' | 'size'; x: number; y: number; start: FramesMove; w: number } | null>(null);

  useEffect(() => {
    // In a phone sheet the sheet itself scrolls: start at its top so the presets show. On the page, bring the panel into view.
    const sheet = root.current?.closest<HTMLElement>('[role="dialog"]');
    if (sheet) sheet.scrollTop = 0;
    else if (reveal) revealSection(root.current, { focus: false, block: 'start' });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when opened by a tap

  // The picture under the boxes: what the render uses (original with its crop), drawn on a canvas. The small picture is the fallback.
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const pic = photoKey(photo, crop ? { [photo.variantId]: crop } : {});
  useEffect(() => {
    let live = true;
    setDrawn(false);
    if (!pic.url || !photo.originalUrl) return;
    decodePhoto(pic.url, pic.crop, 360).then((src) => {
      const c = canvas.current;
      const ctx = c?.getContext('2d');
      if (!live || !c || !ctx) return;
      c.width = 360;
      c.height = 640;
      ctx.drawImage(src, 0, 0, 360, 640);
      (src as { close?: () => void }).close?.();
      setDrawn(true);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [pic.key]); // eslint-disable-line react-hooks/exhaustive-deps -- pic.key covers the url and crop

  // Undo for this photo's motion edits (Ctrl+Z, or the button). One step per drag or key press group; Apply to all starts over.
  const [undoStack, setUndoStack] = useState<(FramesMove | null)[]>([]);
  const record = () => setUndoStack((u) => [...u.slice(-49), move]);
  const undoMotion = () => {
    const prev = undoStack[undoStack.length - 1];
    if (prev === undefined) return;
    setUndoStack((u) => u.slice(0, -1));
    if (prev) onChange(prev); else onReset();
  };

  // Faces: one box in the Reel picture, from the face scan and the photo's real size. 'undefined' = not known yet or not possible.
  const [focus, setFocus] = useState<Focus | null | undefined>(undefined);
  const [faceBusy, setFaceBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setFocus(undefined);
    if (!photo.originalUrl || !photo.storyCrop) return;
    setFaceBusy(true);
    const img = new Image();
    const size = new Promise<{ w: number; h: number }>((ok, no) => { img.onload = () => ok({ w: img.naturalWidth, h: img.naturalHeight }); img.onerror = () => no(new Error('no size')); });
    img.src = photo.originalUrl;
    Promise.all([api.assetFaces(photo.assetId), size])
      .then(([f, natural]) => {
        if (!live) return;
        setFocus(f.scanned ? focusFromFaces((f.data as PhotoFace[]).map((x) => x.bbox), natural, photo.storyCrop!) : undefined);
      })
      .catch(() => { if (live) setFocus(undefined); })
      .finally(() => { if (live) setFaceBusy(false); });
    return () => { live = false; };
  }, [photo.assetId, photo.originalUrl]); // eslint-disable-line react-hooks/exhaustive-deps -- api is stable
  // The plan engine is loaded when a panel opens, not with the page.
  const [safe, setSafe] = useState<{ fn: typeof import('@frys/reel-plan').motionSafe } | null>(null);
  useEffect(() => { void import('@frys/reel-plan').then((m) => setSafe({ fn: m.motionSafe })); }, []);
  const guard = faceGuard(cur, focus, safe?.fn);

  const set = (next: FramesMove, rec = true) => { if (rec) record(); onChange({ ...next, from: clampFraming(next.from), to: clampFraming(next.to) }); };
  const edit = (end: End, f: (x: FramesMove[End]) => FramesMove[End]) => set({ ...cur, [end]: f(cur[end]) });
  const pick = (p: Exclude<Preset, 'custom'>) => set(presetMove(p, found ?? strength, move ? cur.ease : DEFAULT_EASE));
  const chooseStrength = (s: Strength) => { setStrength(s); if (move && preset !== 'custom' && preset !== 'still') set(presetMove(preset, s, cur.ease)); };

  const onKey = (end: End) => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (d[e.key]) { e.preventDefault(); edit(end, (f) => moveFraming(f, d[e.key][0], d[e.key][1])); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); edit(end, (f) => zoomFraming(f, f.zoom + step)); }
    else if (e.key === '-') { e.preventDefault(); edit(end, (f) => zoomFraming(f, f.zoom - step)); }
  };
  const down = (end: End, mode: 'move' | 'size') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setActive(end);
    record();
    drag.current = { end, mode, x: e.clientX, y: e.clientY, start: cur, w: stage.current?.getBoundingClientRect().width || 1 };
  };
  const moveP = (e: React.PointerEvent) => {
    const g = drag.current;
    if (!g) return;
    const dx = (e.clientX - g.x) / g.w;
    const dy = (e.clientY - g.y) / (g.w * (16 / 9));
    const s = g.start[g.end];
    if (g.mode === 'move') set({ ...g.start, [g.end]: moveFraming(s, dx, dy) }, false);
    else set({ ...g.start, [g.end]: zoomFraming(s, 1 / Math.max(0.2, 1 / s.zoom + dx)) }, false);
  };
  const up = () => { drag.current = null; };

  const boxStyle = (end: End) => {
    const b = boxOf(cur[end]);
    return { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` };
  };
  const label = (end: End) => (end === 'from' ? 'Start' : 'End');
  const a = cur.from;
  const z = cur.to;
  const softNote = Math.max(a.zoom, z.zoom) > SOFT_ZOOM ? 'Above 1.5x the picture can look soft.' : null;

  const onPanelKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); undoMotion(); }
  };

  return (
    <section ref={root} onKeyDown={onPanelKey} aria-label={`Motion for photo ${index + 1}`} data-testid="clip-motion-panel" className={`${REVEAL_MARGIN} grid gap-3 rounded-xl border-2 border-amber-500 bg-white p-3 dark:bg-neutral-950`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Motion: photo {index + 1} of {count}</h3>
        <span className="flex items-center gap-2">
          <IdChip id={photo.variantId} label="Photo ID" />
          <button type="button" className={`${small} bg-brand px-4 text-white`} onClick={onClose}>Done</button>
        </span>
      </div>

      <div role="group" aria-label="Presets" className="flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" aria-pressed={shownPreset === p.id} className={`${chip} ${shownPreset === p.id ? on : off}`} onClick={() => pick(p.id)}>{p.label}</button>
        ))}
        <button type="button" aria-pressed={shownPreset === 'custom'} className={`${chip} ${shownPreset === 'custom' ? on : off}`} onClick={() => set({ ...cur, ease: move ? cur.ease : DEFAULT_EASE })}>Custom</button>
      </div>
      {!move && <p className="text-xs text-neutral-600 dark:text-neutral-400">This photo follows the Reel-wide motion. Pick a preset or drag a box to give it its own.</p>}

      <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <div>
          <div
            ref={stage}
            data-testid="motion-stage"
            onPointerMove={moveP}
            onPointerUp={up}
            onPointerCancel={up}
            className="relative mx-auto aspect-[9/16] max-h-[30dvh] sm:max-h-[40dvh] touch-none select-none overflow-hidden rounded-lg bg-neutral-200 dark:bg-neutral-800"
          >
            <canvas ref={canvas} aria-hidden className={`absolute inset-0 size-full ${drawn ? '' : 'hidden'}`} />
            {!drawn && photo.thumbUrl && <img src={photo.thumbUrl} alt="" draggable={false} className="absolute inset-0 size-full object-cover" />}
            <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full">
              <line x1={a.cx * 100} y1={a.cy * 100} x2={z.cx * 100} y2={z.cy * 100} stroke="white" strokeWidth="0.8" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
            </svg>
            {(['from', 'to'] as End[]).map((end) => (
              <div
                key={end}
                role="group"
                tabIndex={0}
                aria-label={`${label(end)} framing`}
                aria-describedby="motion-keys"
                onKeyDown={onKey(end)}
                onFocus={() => setActive(end)}
                onPointerDown={down(end, 'move')}
                style={boxStyle(end)}
                className={`absolute cursor-move rounded border-2 ${end === 'from' ? 'border-green-500' : 'border-orange-500'} ${active === end ? 'z-10 shadow-[0_0_0_9999px_rgba(0,0,0,0.25)]' : ''}`}
              >
                <span className={`absolute left-0 top-0 px-1 text-[10px] font-bold text-white ${end === 'from' ? 'bg-green-600' : 'bg-orange-600'}`}>{label(end)}</span>
                <span
                  aria-hidden
                  onPointerDown={down(end, 'size')}
                  className={`absolute -bottom-3 -right-3 size-7 cursor-nwse-resize rounded-full border-2 border-white before:absolute before:-inset-3 before:content-[''] ${end === 'from' ? 'bg-green-600' : 'bg-orange-600'}`}
                />
              </div>
            ))}
          </div>
          <p id="motion-keys" className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">Drag a box to move it, drag its corner dot to resize. Keys: arrows move 1%, Shift 5%, + and - zoom.</p>
        </div>

        <div className="grid content-start gap-3 text-sm">
          <div role="radiogroup" aria-label="Box to edit" className="flex gap-2">
            {(['from', 'to'] as End[]).map((end) => (
              <button key={end} type="button" role="radio" aria-checked={active === end} className={`${chip} ${active === end ? (end === 'from' ? 'border-green-600 bg-green-600 text-white' : 'border-orange-600 bg-orange-600 text-white') : off}`} onClick={() => setActive(end)}>{label(end)}</button>
            ))}
            <button type="button" className={small} onClick={() => set(swapMove(cur))}>Swap start and end</button>
          </div>
          <div role="group" aria-label={`Move the ${label(active).toLowerCase()} box`} className="grid w-44 grid-cols-3 gap-1">
            <span />
            <button type="button" className={small} aria-label="Up" onClick={() => edit(active, (f) => moveFraming(f, 0, -0.02))}>▲</button>
            <span />
            <button type="button" className={small} aria-label="Left" onClick={() => edit(active, (f) => moveFraming(f, -0.02, 0))}>◀</button>
            <button type="button" className={small} aria-label="Centre" onClick={() => edit(active, (f) => ({ ...f, cx: 0.5, cy: 0.5 }))}>●</button>
            <button type="button" className={small} aria-label="Right" onClick={() => edit(active, (f) => moveFraming(f, 0.02, 0))}>▶</button>
            <span />
            <button type="button" className={small} aria-label="Down" onClick={() => edit(active, (f) => moveFraming(f, 0, 0.02))}>▼</button>
            <span />
          </div>
          <label className="grid gap-1">
            <span>{label(active)} zoom: {cur[active].zoom.toFixed(2)}x</span>
            <input type="range" min={1} max={MAX_ZOOM} step={0.01} value={cur[active].zoom} onChange={(e) => edit(active, (f) => zoomFraming(f, Number(e.target.value)))} className="min-h-11 w-full" />
          </label>
          {softNote && <p className="text-xs text-amber-800 dark:text-amber-300">{softNote}</p>}

          <div role="group" aria-label="Ease" className="flex flex-wrap gap-2">
            {EASES.map((e) => (
              <button key={e.id} type="button" aria-pressed={cur.ease === e.id} className={`${chip} ${cur.ease === e.id ? on : off}`} onClick={() => set({ ...cur, ease: e.id })}>{e.label}</button>
            ))}
          </div>
          {shownPreset !== 'custom' && shownPreset !== 'still' && (
            <label className="grid gap-1">
              Strength
              <select value={found ?? strength} onChange={(e) => chooseStrength(e.target.value as Strength)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
                {STRENGTHS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
          )}

          <div data-testid="face-guard" aria-live="polite">
            {faceBusy ? <Wait active scroll={false} message="Looking for faces" /> : guard === 'ok' ? (
              <p className="rounded-md bg-green-50 p-2 text-green-900 dark:bg-green-950 dark:text-green-200">{focus ? 'Faces stay in frame.' : 'No faces found in this photo.'}</p>
            ) : guard === 'risk' ? (
              <p role="alert" className="rounded-md bg-amber-50 p-2 text-amber-900 dark:bg-amber-950 dark:text-amber-200">A face would leave the frame at the start or the end. Zoom out or move the box.</p>
            ) : (
              <p className="rounded-md bg-neutral-100 p-2 text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">Faces are not checked for this photo (no scan or no original).</p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" className={small} onClick={() => { setUndoStack([]); onApplyAll(cur); }}>Apply to all photos</button>
            <button type="button" className={small} disabled={!undoStack.length} onClick={undoMotion}>Undo motion (Ctrl+Z)</button>
            <button type="button" className={small} disabled={!move} onClick={() => { record(); onReset(); }}>Reset this photo</button>
          </div>
          {move && isStill(move) && <p className="text-xs text-neutral-600 dark:text-neutral-400">This photo stays still.</p>}
        </div>
      </div>
    </section>
  );
}
