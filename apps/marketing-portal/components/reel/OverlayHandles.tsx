'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { overlayAlpha } from '@frys/reel-plan';
import { aspectOf, handleBox, type OverlayArt } from '../../lib/preview/overlays';
import { FRAME_H, FRAME_W, SAFE, applyCorner, applyPinch, dragBy, fitOverlay, handleCorner, overlayName, pinchOf, safeWarning, type Overlay } from '../../lib/reel-overlays';

type Pt = { x: number; y: number };

/**
 * The touch layer over the preview picture. It draws nothing of the overlays (the canvas does); it holds one invisible box per overlay that shows now,
 * so a finger can pick one, drag it, pinch it (size and turn) or pull its corner handle. Taps on empty picture pass through to the canvas (play and pause).
 * Also draws the dashed safe-area band while an overlay is selected, and the keyboard way to do the same: arrows move, + and - resize, [ and ] turn.
 */
export default function OverlayHandles({ overlays, selectedId, headMs, art, totalMs, onSelect, onChange }: {
  overlays: Overlay[];
  selectedId: string | null;
  headMs: number;
  art: OverlayArt;
  totalMs: number;
  onSelect: (id: string | null) => void;
  onChange: (o: Overlay) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setW(el.getBoundingClientRect().width);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const h = (w * FRAME_H) / FRAME_W;

  const pointers = useRef(new Map<number, Pt>());
  const gesture = useRef<null | { id: string; start: Overlay; at: Pt; pinch?: ReturnType<typeof pinchOf>; moved: boolean; corner?: { from: Pt; centre: Pt } }>(null);

  const live = overlays.filter((o) => o.id === selectedId || (o.kind !== 'frame' && overlayAlpha(o, headMs) > 0));
  const sel = overlays.find((o) => o.id === selectedId) ?? null;
  const warn = sel ? safeWarning(sel, aspectOf(sel, art)) : null;

  const rel = (e: PointerEvent): Pt => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const down = (e: PointerEvent, o: Overlay, corner = false) => {
    e.stopPropagation();
    try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* the pointer ended already */ }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const here = rel(e);
    if (g && g.id === o.id && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { ...g, start: overlays.find((x) => x.id === o.id) ?? g.start, pinch: pinchOf(a, b), moved: true };
      return;
    }
    const b = handleBox(o, w, art);
    gesture.current = { id: o.id, start: o, at: here, moved: false, ...(corner ? { corner: { from: here, centre: { x: b.cx, y: b.cy } } } : {}) };
  };

  const move = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.pinch && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      onChange(applyPinch(g.start, g.pinch, pinchOf(a, b)));
      return;
    }
    const here = rel(e);
    if (!g.moved && Math.hypot(here.x - g.at.x, here.y - g.at.y) < 4) return;
    g.moved = true;
    if (g.corner) onChange(applyCorner(g.start, g.corner.from, here, g.corner.centre));
    else onChange(dragBy(g.start, here.x - g.at.x, here.y - g.at.y, w));
  };

  const up = (e: PointerEvent, o: Overlay) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size === 1 && g?.pinch) {
      // One finger stays down after a pinch: carry on dragging from where it is.
      const cur = overlays.find((x) => x.id === o.id) ?? g.start;
      const [only] = [...pointers.current.values()];
      const r = box.current!.getBoundingClientRect();
      gesture.current = { id: g.id, start: cur, at: { x: only.x - r.left, y: only.y - r.top }, moved: true };
      return;
    }
    if (pointers.current.size === 0) {
      if (g && !g.moved) onSelect(o.id);
      gesture.current = null;
    }
  };

  const key = (e: KeyboardEvent, o: Overlay) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d: Record<string, Overlay> = {
      ArrowLeft: { ...o, x: o.x - step }, ArrowRight: { ...o, x: o.x + step }, ArrowUp: { ...o, y: o.y - step }, ArrowDown: { ...o, y: o.y + step },
      '+': { ...o, width: o.width * 1.05 }, '=': { ...o, width: o.width * 1.05 }, '-': { ...o, width: o.width / 1.05 },
      '[': { ...o, rotation: o.rotation - (e.shiftKey ? 15 : 5) }, ']': { ...o, rotation: o.rotation + (e.shiftKey ? 15 : 5) },
    };
    if (e.key === 'Escape') { onSelect(null); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelect(o.id); return; }
    if (d[e.key]) { e.preventDefault(); e.stopPropagation(); onChange(fitOverlay(d[e.key], totalMs)); }
  };

  return (
    <div ref={box} data-testid="overlay-handles" className="pointer-events-none absolute inset-0 touch-none overflow-hidden rounded-lg">
      {sel && sel.kind !== 'frame' && (
        <div aria-hidden data-testid="safe-band" className="absolute inset-0">
          <div className="absolute inset-x-0 top-0 border-b-2 border-dashed border-amber-300/90 bg-amber-300/10" style={{ height: `${SAFE.top * 100}%` }} />
          <div className="absolute inset-x-0 bottom-0 border-t-2 border-dashed border-amber-300/90 bg-amber-300/10" style={{ height: `${SAFE.bottom * 100}%` }} />
          <div className="absolute inset-y-0 left-0 border-r-2 border-dashed border-amber-300/90 bg-amber-300/10" style={{ width: `${SAFE.side * 100}%` }} />
          <div className="absolute inset-y-0 right-0 border-l-2 border-dashed border-amber-300/90 bg-amber-300/10" style={{ width: `${SAFE.side * 100}%` }} />
        </div>
      )}
      {w > 0 && live.map((o) => {
        const b = handleBox(o, w, art);
        const isSel = o.id === selectedId;
        const full = o.kind === 'frame';
        const bw = full ? w : Math.max(b.w, 28);
        const bh = full ? h : Math.max(b.h, 28);
        const cn = handleCorner(b.cx, b.cy, bw, bh, o.rotation, w, h);
        return (
          <div
            key={o.id}
            role="button"
            tabIndex={0}
            aria-label={`${overlayName(o)}${isSel ? ', selected. Arrow keys move it, plus and minus resize it, brackets turn it' : ''}`}
            aria-pressed={isSel}
            data-overlay-box={o.id}
            onPointerDown={(e) => down(e, o)}
            onPointerMove={move}
            onPointerUp={(e) => up(e, o)}
            onPointerCancel={(e) => up(e, o)}
            onKeyDown={(e) => key(e, o)}
            className={`${full ? 'pointer-events-none' : 'pointer-events-auto'} absolute touch-none outline-offset-2 focus-visible:outline-2 focus-visible:outline-white ${isSel ? 'border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.6)]' : ''}`}
            style={{ left: b.cx - bw / 2, top: b.cy - bh / 2, width: bw, height: bh, transform: `rotate(${o.rotation}deg)`, ...(full ? { left: 0, top: 0, transform: 'none' } : {}) }}
          >
            {isSel && !full && (
              <span
                role="presentation"
                data-corner
                onPointerDown={(e) => down(e, o, true)}
                onPointerMove={move}
                onPointerUp={(e) => up(e, o)}
                onPointerCancel={(e) => up(e, o)}
                className={`pointer-events-auto absolute ${cn.sy > 0 ? '-bottom-12' : '-top-12'} ${cn.sx > 0 ? '-right-12' : '-left-12'} grid size-11 touch-none place-items-center`}
              >
                <span aria-hidden className="grid size-6 place-items-center rounded-full border-2 border-white bg-brand text-xs text-white shadow">⤡</span>
              </span>
            )}
          </div>
        );
      })}
      {warn && <p role="status" className="pointer-events-none absolute inset-x-1 top-1 rounded bg-amber-100/95 px-2 py-1 text-xs text-amber-950">Part of this may be hidden by the app</p>}
    </div>
  );
}
