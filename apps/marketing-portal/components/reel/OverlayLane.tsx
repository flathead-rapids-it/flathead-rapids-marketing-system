'use client';

import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { MIN_OVERLAY_MS, laneRows, moveEdge, overlayName, slide, type Overlay } from '../../lib/reel-overlays';

const ROW = 40;
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Tick spacing in ms that keeps about 6 to 10 labels across the lane. */
export function tickStep(totalMs: number): number {
  for (const s of [1000, 2000, 5000, 10_000, 15_000, 30_000]) if (totalMs / s <= 10) return s;
  return 60_000;
}

/**
 * The "Overlays" lane under the clips: one bar per overlay, a new row for each that overlaps another.
 * Tap a bar to pick it. A picked bar has two grips: drag the left or right grip to change when it shows, drag the bar to slide it.
 * The lane always spans the whole Reel (it does not zoom with the timeline above). Keys on a bar: arrows slide it 0.1 s (Shift: 1 s), Alt+arrows move its end.
 */
export default function OverlayLane({ overlays, totalMs, headMs, selectedId, onSelect, onChange, onSeek }: {
  overlays: Overlay[];
  totalMs: number;
  headMs: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onChange: (o: Overlay) => void;
  onSeek: (ms: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<null | { id: string; mode: 'start' | 'end' | 'slide'; x0: number; start: Overlay; moved: boolean }>(null);
  const { rows, count } = laneRows(overlays);
  const msPerPx = () => totalMs / Math.max(1, box.current?.getBoundingClientRect().width ?? 1);
  const pct = (ms: number) => `${(ms / Math.max(1, totalMs)) * 100}%`;

  const down = (e: PointerEvent, o: Overlay, mode: 'start' | 'end' | 'slide') => {
    e.stopPropagation();
    try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* the pointer ended already */ }
    drag.current = { id: o.id, mode, x0: e.clientX, start: o, moved: false };
    if (o.id !== selectedId) onSelect(o.id);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x0;
    if (!d.moved && Math.abs(dx) < 4) return;
    d.moved = true;
    const dms = dx * msPerPx();
    onChange(d.mode === 'slide' ? slide(d.start, dms, totalMs) : d.mode === 'start' ? moveEdge(d.start, 'start', d.start.start_ms + dms, totalMs) : moveEdge(d.start, 'end', d.start.end_ms + dms, totalMs));
  };
  const up = () => { drag.current = null; };

  const key = (e: KeyboardEvent, o: Overlay) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const step = (e.shiftKey ? 1000 : 100) * dir;
    onChange(e.altKey ? moveEdge(o, 'end', o.end_ms + step, totalMs) : slide(o, step, totalMs));
  };

  const ticks: number[] = [];
  const step = tickStep(totalMs);
  for (let t = 0; t <= totalMs; t += step) ticks.push(t);

  return (
    <div data-testid="overlay-lane" className="grid min-w-0 gap-1">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Overlays</h3>
        <span className="text-xs text-neutral-600 dark:text-neutral-400">{overlays.length} of 20</span>
      </div>
      <div className="max-h-52 overflow-y-auto overscroll-contain rounded-lg border border-neutral-300 bg-neutral-50 px-8 dark:border-neutral-700 dark:bg-neutral-900">
        <div ref={box} className="relative touch-pan-y" style={{ height: 22 + Math.max(1, count) * ROW + 6 }}>
          {/* Ruler: tap it to move the picture to that time. */}
          <div
            role="presentation"
            className="absolute inset-x-0 top-0 h-[22px] cursor-pointer border-b border-neutral-300 text-[10px] text-neutral-600 dark:border-neutral-700 dark:text-neutral-400"
            onPointerDown={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek(Math.round(((e.clientX - r.left) / r.width) * totalMs)); }}
          >
            {ticks.map((t) => <span key={t} className="absolute top-1 -translate-x-1/2 select-none tabular-nums" style={{ left: pct(t) }}>{t / 1000}s</span>)}
          </div>
          {overlays.length === 0 && <p className="absolute inset-x-0 top-7 text-center text-sm text-neutral-600 dark:text-neutral-400">No overlays yet. Add a stamp, text, a logo or a frame.</p>}
          {overlays.map((o) => {
            const sel = o.id === selectedId;
            const left = `${(o.start_ms / Math.max(1, totalMs)) * 100}%`;
            const width = `${Math.max(0.5, ((o.end_ms - o.start_ms) / Math.max(1, totalMs)) * 100)}%`;
            const top = 22 + 4 + (rows[o.id] ?? 0) * ROW;
            return (
              <div key={o.id} className="absolute" style={{ left, width, top, height: ROW - 6 }}>
                <button
                  type="button"
                  data-overlay-bar={o.id}
                  aria-pressed={sel}
                  aria-label={`${overlayName(o)}, ${sec(o.start_ms)} to ${sec(o.end_ms)}`}
                  onPointerDown={(e) => down(e, o, 'slide')}
                  onPointerMove={move}
                  onPointerUp={up}
                  onPointerCancel={up}
                  onKeyDown={(e) => key(e, o)}
                  onClick={(e) => { if (e.detail === 0) onSelect(o.id); }}
                  className={`flex size-full touch-pan-y items-center overflow-hidden rounded-md px-1 text-xs font-medium ${sel ? 'border-2 border-amber-500 bg-amber-200 text-amber-950' : 'border border-neutral-400 bg-sky-100 text-sky-950 dark:bg-sky-900 dark:text-sky-50'}`}
                >
                  <span className="truncate">{overlayName(o)}</span>
                </button>
                {sel && (
                  <>
                    <span
                      role="presentation"
                      data-edge="start"
                      onPointerDown={(e) => down(e, o, 'start')}
                      onPointerMove={move}
                      onPointerUp={up}
                      onPointerCancel={up}
                      className="absolute -left-8 top-0 grid h-full w-8 cursor-ew-resize touch-none place-items-center"
                    ><span aria-hidden className="h-full w-2 rounded-full bg-amber-500" /></span>
                    <span
                      role="presentation"
                      data-edge="end"
                      onPointerDown={(e) => down(e, o, 'end')}
                      onPointerMove={move}
                      onPointerUp={up}
                      onPointerCancel={up}
                      className="absolute -right-8 top-0 grid h-full w-8 cursor-ew-resize touch-none place-items-center"
                    ><span aria-hidden className="h-full w-2 rounded-full bg-amber-500" /></span>
                  </>
                )}
              </div>
            );
          })}
          <span aria-hidden className="pointer-events-none absolute bottom-0 top-0 w-px bg-brand" style={{ left: pct(Math.min(headMs, totalMs)) }} />
        </div>
      </div>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">Pick a bar, then drag its grips to change when it shows, or drag the bar to slide it. Shortest is {MIN_OVERLAY_MS / 1000} s.</p>
    </div>
  );
}
