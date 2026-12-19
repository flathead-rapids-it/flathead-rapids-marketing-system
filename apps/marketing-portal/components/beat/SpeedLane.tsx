'use client';

import { useRef, useState } from 'react';
import type { LaneRamp } from '../../lib/beat-plan';
import { pxToMs } from '../../lib/beat-grid';
import { shortId } from '../../lib/deeplink';

/** One frame at 30 fps, times 3: the step of an arrow key on a ramp edge. */
const KEY_STEP_MS = 100;

type Props = {
  ramps: LaneRamp[];
  /** Reel ms to lane pixels, and the lane's zoom (px per second). */
  x: (ms: number) => number;
  pxPerSec: number;
  /** Turns editing on. Without these the lane only shows the ramps. */
  onAdd?: (ms: number) => void;
  /** Called when a drag ends or an arrow key moves an edge. `free` is true for a key (no beat snap). */
  onResize?: (id: string, edge: 'start' | 'end', ms: number, free: boolean) => void;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
};

/**
 * The "Speed" lane. Tap an empty spot to add a change, tap a change to pick it, drag its two edges (or use the arrow keys) to resize.
 * The edge hit areas are 44 px wide. The lane keeps `touch-action: pan-x` so a swipe still scrolls the timeline.
 */
export default function SpeedLane({ ramps, x, pxPerSec, onAdd, onResize, selectedId = null, onSelect }: Props) {
  const lane = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; edge: 'start' | 'end'; ms: number } | null>(null);
  const edit = !!onAdd;
  const msAt = (clientX: number) => pxToMs(clientX - (lane.current?.getBoundingClientRect().left ?? 0), pxPerSec);

  function edgeProps(r: LaneRamp, edge: 'start' | 'end') {
    const at = edge === 'start' ? r.startMs : r.endMs;
    return {
      role: 'slider' as const,
      tabIndex: 0,
      'aria-label': `${edge === 'start' ? 'Start' : 'End'} of speed change ${r.text}`,
      'aria-valuemin': 0,
      'aria-valuenow': Math.round(at),
      'aria-valuetext': `${(at / 1000).toFixed(2)} s`,
      onPointerDown: (e: React.PointerEvent<HTMLSpanElement>) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ id: r.id, edge, ms: at });
      },
      onPointerMove: (e: React.PointerEvent<HTMLSpanElement>) => {
        if (drag && drag.id === r.id && drag.edge === edge) setDrag({ ...drag, ms: msAt(e.clientX) });
      },
      onPointerUp: (e: React.PointerEvent<HTMLSpanElement>) => {
        if (drag && drag.id === r.id && drag.edge === edge) onResize?.(r.id, edge, msAt(e.clientX), false);
        setDrag(null);
      },
      onPointerCancel: () => setDrag(null),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        e.stopPropagation();
        onResize?.(r.id, edge, at + (e.key === 'ArrowRight' ? KEY_STEP_MS : -KEY_STEP_MS), true);
      },
    };
  }

  return (
    <div
      ref={lane}
      role="group"
      aria-label="Speed changes"
      data-testid="speed-lane"
      className="relative border-t border-neutral-200 dark:border-neutral-800"
      style={{ height: edit ? 56 : 40, touchAction: 'pan-x' }}
      onClick={edit ? (e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.empty) onAdd?.(msAt(e.clientX)); } : undefined}
    >
      {/* sticky: stays at the left edge of what is on screen when the timeline is scrolled (it was clipped at 390 px) */}
      <span className="pointer-events-none sticky left-1 top-0 z-10 ml-1 block w-fit rounded bg-white/80 px-1 text-xs font-medium text-neutral-700 dark:bg-neutral-900/80 dark:text-neutral-300">Speed</span>
      {ramps.map((r) => {
        const live = drag?.id === r.id ? drag : null;
        const s = live?.edge === 'start' ? live.ms : r.startMs;
        const e = live?.edge === 'end' ? live.ms : r.endMs;
        const picked = r.id === selectedId;
        const left = x(Math.min(s, e));
        const width = Math.max(2, Math.abs(x(e) - x(s)));
        return (
          <div key={r.id} data-clip-block className="absolute" style={{ left, width, top: 12, height: edit ? 40 : 24 }}>
            <button
              type="button"
              data-ramp={r.id}
              aria-pressed={picked}
              aria-label={`Speed change ${shortId(r.id)}: ${r.text}${r.smooth ? ', smooth' : ''}`}
              onClick={(ev) => { ev.stopPropagation(); onSelect?.(picked ? null : r.id); }}
              title={r.text}
              className={`h-full w-full overflow-hidden whitespace-nowrap rounded border px-1 text-left text-xs ${picked ? 'border-2 border-amber-600 bg-amber-200 dark:bg-amber-800' : 'border-neutral-600 bg-amber-100 dark:bg-amber-900'}`}
            >
              {r.text}
              {r.smooth ? ' ~' : ''}
            </button>
            {edit && onResize && picked && (
              <>
                <span {...edgeProps(r, 'start')} data-edge="start" className="absolute -left-5 top-0 flex h-full w-11 touch-none items-center justify-center focus-visible:outline focus-visible:outline-2">
                  <span className="h-8 w-2.5 rounded-full border border-white bg-amber-600 shadow" />
                </span>
                <span {...edgeProps(r, 'end')} data-edge="end" className="absolute -right-5 top-0 flex h-full w-11 touch-none items-center justify-center focus-visible:outline focus-visible:outline-2">
                  <span className="h-8 w-2.5 rounded-full border border-white bg-amber-600 shadow" />
                </span>
              </>
            )}
          </div>
        );
      })}
      {!ramps.length && <span data-empty="1" className="pointer-events-none absolute left-12 top-3 text-xs text-neutral-600 dark:text-neutral-400">{edit ? 'Normal speed all the way. Tap here to add a change.' : 'Normal speed all the way.'}</span>}
    </div>
  );
}
