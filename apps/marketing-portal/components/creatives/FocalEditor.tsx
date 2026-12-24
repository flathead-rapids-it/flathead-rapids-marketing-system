'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useRef } from 'react';
import { boxText, clampBox, CORNERS, moveBox, nudge, resizeBy, resizeCorner, sameBox, type Corner, type Dir } from './focal';
import type { Box } from './slots';
import { secondary } from '../ui';
import { muted } from './parts';

const btn = `${secondary} inline-flex items-center justify-center px-0 text-lg`;
const CORNER_CLS: Record<Corner, string> = {
  nw: '-left-0.5 -top-0.5 -translate-x-full -translate-y-full cursor-nwse-resize',
  ne: '-right-0.5 -top-0.5 translate-x-full -translate-y-full cursor-nesw-resize',
  sw: '-bottom-0.5 -left-0.5 -translate-x-full translate-y-full cursor-nesw-resize',
  se: '-bottom-0.5 -right-0.5 translate-x-full translate-y-full cursor-nwse-resize',
};
const CORNER_NAME: Record<Corner, string> = { nw: 'top left', ne: 'top right', sw: 'bottom left', se: 'bottom right' };

type Drag = { x: number; y: number; box: Box; mode: 'move' | Corner };

/**
 * The focus box: where the people are in the picture. Every ad size keeps this box in view when it crops.
 * - Drag the body to move it. Drag a corner handle to resize. The four 44 px handles sit OUTSIDE the box (the picture has a margin so they stay reachable),
 *   so they never cover a small box.
 * - Nudge buttons move it 1% a step, Smaller and Bigger resize it, Auto goes back to the box the faces gave.
 * - Arrow keys on the box or a handle do the same.
 * Controlled: `value` in, `onChange` out. Nothing is saved here.
 */
export default function FocalEditor({
  value, onChange, auto, aspect, posterUrl, disabled = false,
}: {
  value: Box;
  onChange: (b: Box) => void;
  auto: Box | null;
  /** Picture width and height, for example [9, 16]. */
  aspect: [number, number];
  posterUrl?: string | null;
  disabled?: boolean;
}) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  const start = (mode: Drag['mode']) => (e: React.PointerEvent<HTMLElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, box: value, mode };
  };
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    const r = area.current?.getBoundingClientRect();
    if (!d || !r || !r.width || !r.height) return;
    const dx = (e.clientX - d.x) / r.width;
    const dy = (e.clientY - d.y) / r.height;
    onChange(d.mode === 'move' ? moveBox(d.box, dx, dy) : resizeCorner(d.box, d.mode, dx, dy));
  };
  const end = () => { drag.current = null; };

  const KEYS: Record<string, Dir> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
  const onKey = (corner?: Corner) => (e: React.KeyboardEvent) => {
    const dir = KEYS[e.key];
    if (!dir || disabled) return;
    e.preventDefault();
    if (!corner) return onChange(nudge(value, dir));
    const dx = dir === 'left' ? -0.01 : dir === 'right' ? 0.01 : 0;
    const dy = dir === 'up' ? -0.01 : dir === 'down' ? 0.01 : 0;
    onChange(resizeCorner(value, corner, dx, dy));
  };

  const pct = (n: number) => `${n * 100}%`;
  const NUDGES: Array<[Dir, string, string]> = [['left', '←', 'Move left'], ['up', '↑', 'Move up'], ['down', '↓', 'Move down'], ['right', '→', 'Move right']];

  return (
    <div className="grid gap-3">
      <div className="mx-auto w-full p-11" style={{ maxWidth: `calc(60dvh * ${aspect[0] / aspect[1]} + 5.5rem)` }}>
        <div ref={area} className="relative w-full select-none bg-neutral-200 dark:bg-neutral-800" style={{ aspectRatio: `${aspect[0]} / ${aspect[1]}` }}>
          {posterUrl ? <img src={posterUrl} alt="" className="absolute inset-0 size-full object-cover" /> : <div aria-hidden className={`absolute inset-0 grid place-items-center text-xs ${muted}`}>Picture preview</div>}
          <div
            role="group"
            tabIndex={disabled ? -1 : 0}
            aria-label={`Focus box, ${boxText(value)}. Arrow keys move it.`}
            onPointerDown={start('move')}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            onKeyDown={onKey()}
            className={`absolute touch-none border-2 border-brand bg-brand/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${disabled ? '' : 'cursor-move'}`}
            style={{ left: pct(value.x), top: pct(value.y), width: pct(value.w), height: pct(value.h) }}
          >
            {CORNERS.map((c) => (
              <button
                key={c}
                type="button"
                disabled={disabled}
                aria-label={`Resize from the ${CORNER_NAME[c]} corner. Arrow keys resize.`}
                onPointerDown={start(c)}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={end}
                onKeyDown={onKey(c)}
                className={`absolute grid size-11 touch-none place-items-center focus-visible:outline-2 focus-visible:outline-brand ${CORNER_CLS[c]}`}
              >
                <span aria-hidden className="size-4 rounded-full border-2 border-white bg-brand shadow" />
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className={`text-sm ${muted}`}>The box sits {boxText(value)}.</p>
      <div className="grid grid-cols-[repeat(4,minmax(2.75rem,5rem))] gap-2">
        {NUDGES.map(([d, ch, name]) => (
          <button key={d} type="button" disabled={disabled} aria-label={name} onClick={() => onChange(nudge(value, d))} className={btn}>{ch}</button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={disabled} onClick={() => onChange(resizeBy(value, -0.02))} className={`${secondary} text-sm`}>Smaller</button>
        <button type="button" disabled={disabled} onClick={() => onChange(resizeBy(value, 0.02))} className={`${secondary} text-sm`}>Bigger</button>
        <button type="button" disabled={disabled || !auto || sameBox(value, clampBox(auto))} onClick={() => auto && onChange(clampBox(auto))} className={`${secondary} text-sm`}>Auto (from faces)</button>
      </div>
    </div>
  );
}
