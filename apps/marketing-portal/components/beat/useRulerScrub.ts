import { useEffect, useRef } from 'react';

/** 'start': a drag began (pause the preview if it plays). 'move': at most once per frame. 'end': the pointer lifted; a plain click sends only 'end'. */
export type ScrubPhase = 'start' | 'move' | 'end';
type Pt = { clientX: number; altKey: boolean };

const DRAG_PX = 3;

/**
 * Pointer handlers for a ruler: click = jump, press and drag = scrub. Mouse, pen and finger (pointer events, so give the element `touch-none`).
 * `toMs` turns a pointer into a time (clamped, snapped); `onScrub` gets that time. Moves are throttled to one per animation frame.
 */
export function useRulerScrub(toMs: (p: Pt) => number, onScrub?: (ms: number, phase: ScrubPhase) => void) {
  const st = useRef<{ x: number; started: boolean; last: Pt; raf: number } | null>(null);
  const live = useRef({ toMs, onScrub });
  live.current = { toMs, onScrub };
  useEffect(() => () => { if (st.current?.raf) cancelAnimationFrame(st.current.raf); }, []);

  return {
    onPointerDown(e: React.PointerEvent<HTMLElement>) {
      if (!live.current.onScrub || (e.pointerType === 'mouse' && e.button !== 0)) return;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      st.current = { x: e.clientX, started: false, last: { clientX: e.clientX, altKey: e.altKey }, raf: 0 };
    },
    onPointerMove(e: React.PointerEvent<HTMLElement>) {
      const s = st.current;
      if (!s) return;
      s.last = { clientX: e.clientX, altKey: e.altKey };
      if (!s.started) {
        if (Math.abs(e.clientX - s.x) <= DRAG_PX) return;
        s.started = true;
        live.current.onScrub?.(live.current.toMs(s.last), 'start');
        return;
      }
      if (s.raf) return;
      s.raf = requestAnimationFrame(() => {
        s.raf = 0;
        if (st.current === s) live.current.onScrub?.(live.current.toMs(s.last), 'move');
      });
    },
    onPointerUp(e: React.PointerEvent<HTMLElement>) {
      const s = st.current;
      if (!s) return;
      st.current = null;
      if (s.raf) cancelAnimationFrame(s.raf);
      live.current.onScrub?.(live.current.toMs({ clientX: e.clientX, altKey: e.altKey }), 'end');
    },
    onPointerCancel() {
      const s = st.current;
      st.current = null;
      if (!s) return;
      if (s.raf) cancelAnimationFrame(s.raf);
      if (s.started) live.current.onScrub?.(live.current.toMs(s.last), 'end'); // lets go of the pause
    },
  };
}
