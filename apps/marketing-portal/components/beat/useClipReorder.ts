'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { dropIndex, edgeScrollDelta, liftDecision, LIFT_HOLD_MS } from '../../lib/timeline-edit';
import { dwellScroll, ghostDx } from '../../lib/timeline-fixes';

export type ReorderState = { from: number; to: number; dx: number } | null;

/**
 * Drag a photo block to a new place in the beat timeline.
 * Mouse or pen: press, move 6 px, the photo lifts. Finger: hold 400 ms (a buzz marks the lift), then drag; a swipe before that scrolls the lane.
 * Near the lane's left or right edge the lane scrolls. Esc or a cancelled pointer puts everything back.
 * The hook only reports `onMove(from, to)` on release; the caller changes the clips.
 */
export function useClipReorder(o: {
  enabled: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  /** Reel ms under a screen x. */
  msAt: (clientX: number) => number;
  /** Current start and end of each photo, Reel ms. */
  times: { startMs: number; endMs: number }[];
  onMove: (from: number, to: number) => void;
}) {
  const [state, setState] = useState<ReorderState>(null);
  const live = useRef<{ i: number; id: number; type: string; x0: number; y0: number; t0: number; x: number; lifted: boolean; timer: number; raf: number; el: HTMLElement; sc0: number; zoneSince: number | null } | null>(null);
  const suppressClick = useRef(false);
  const opts = useRef(o);
  opts.current = o;

  const stop = (commit: boolean) => {
    const d = live.current;
    if (!d) return;
    window.clearTimeout(d.timer);
    cancelAnimationFrame(d.raf);
    live.current = null;
    const s = lastState.current;
    setState(null);
    lastState.current = null;
    if (d.lifted) {
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 0);
      if (commit && s && s.to !== s.from) opts.current.onMove(s.from, s.to);
    }
  };
  const lastState = useRef<ReorderState>(null);
  const show = (s: ReorderState) => {
    lastState.current = s;
    setState(s);
  };

  const lift = (d: NonNullable<typeof live.current>) => {
    d.lifted = true;
    d.sc0 = opts.current.scroller.current?.scrollLeft ?? 0;
    try { d.el.setPointerCapture(d.id); } catch { /* the pointer is already gone */ }
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate(12);
    show({ from: d.i, to: d.i, dx: 0 });
    tick();
  };

  /** One frame: where the dragged photo would land, and edge scrolling. */
  const tick = () => {
    const d = live.current;
    if (!d || !d.lifted) return;
    const { scroller, msAt, times } = opts.current;
    const sc = scroller.current;
    if (sc) {
      const r = sc.getBoundingClientRect();
      // Slow, and only after the finger has rested in the edge zone for a moment, so a drag near the edge does not run away to the end.
      const raw = edgeScrollDelta(d.x, r.left, r.right, 48, 8);
      const now = Date.now();
      d.zoneSince = raw === 0 ? null : d.zoneSince ?? now;
      const dx = dwellScroll(raw, d.zoneSince, now);
      if (dx) sc.scrollLeft += dx;
    }
    const to = dropIndex(times, msAt(d.x));
    const s = lastState.current;
    const dx = ghostDx(d.x, d.x0, sc?.scrollLeft ?? 0, d.sc0); // the photo follows the finger even while the lane scrolls under it
    if (!s || s.to !== to || s.dx !== dx) show({ from: d.i, to, dx });
    d.raf = requestAnimationFrame(tick);
  };

  // A lifted finger drag must not scroll the page or the lane: stop the touch from panning once the photo is lifted.
  useEffect(() => {
    const el = o.scroller.current;
    if (!el) return;
    const block = (e: TouchEvent) => { if (live.current?.lifted) e.preventDefault(); };
    el.addEventListener('touchmove', block, { passive: false });
    return () => el.removeEventListener('touchmove', block);
  }, [o.scroller]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && live.current?.lifted) stop(false); };
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('keydown', esc);
      stop(false);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Spread on photo block `i`. */
  const bind = (i: number) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (!opts.current.enabled || (e.pointerType === 'mouse' && e.button !== 0) || live.current) return;
      const d = { i, id: e.pointerId, type: e.pointerType, x0: e.clientX, y0: e.clientY, t0: Date.now(), x: e.clientX, lifted: false, timer: 0, raf: 0, el: e.currentTarget, sc0: 0, zoneSince: null };
      live.current = d;
      if (e.pointerType === 'touch') d.timer = window.setTimeout(() => { if (live.current === d && !d.lifted) lift(d); }, LIFT_HOLD_MS);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = live.current;
      if (!d || d.id !== e.pointerId) return;
      d.x = e.clientX;
      if (d.lifted) return;
      const act = liftDecision(d.type, Math.hypot(e.clientX - d.x0, e.clientY - d.y0), Date.now() - d.t0);
      if (act === 'lift') lift(d);
      else if (act === 'cancel') stop(false);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      if (live.current?.id === e.pointerId) stop(true);
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => {
      if (live.current?.id === e.pointerId) stop(false);
    },
    onContextMenu: (e: React.MouseEvent) => { if (live.current?.type === 'touch') e.preventDefault(); },
  });

  return { state, bind, /** True once right after a drag, so the click that ends it does not select the photo. */ consumeClick: () => suppressClick.current };
}
