'use client';

/* eslint-disable @next/next/no-img-element -- picture strip frames are data links made in the browser */
import { useEffect, useRef, useState } from 'react';
import Wait from '../Wait';
import { nudgePlayhead, seekTimeAt, snapTo } from '../../lib/timeline-edit';
import { useRulerScrub } from './useRulerScrub';
import { FRAME_MS, MAX_REEL_MS, VIDEO_STEP_MS, videoSlip, videoTrimEdge, type VideoWindow } from '../../lib/reels';

const btn = 'min-h-11 min-w-11 rounded-lg border border-neutral-300 px-3 text-sm font-medium disabled:opacity-40 dark:border-neutral-700';
const secs = (ms: number) => (ms / 1000).toFixed(1);
const tickEvery = (pps: number) => [1, 2, 5, 10, 30, 60].find((s) => s * pps >= 48) ?? 120;
const FRAMES = 10;
/** The notice for a slow picture strip appears after this long (ms). */
export const STRIP_SLOW_MS = 3000;
const STEP_TIMEOUT_MS = 15_000;
/** A finger must rest this long (ms) on the bright part before it slides; a swipe sooner scrolls the lane or the page. */
export const SLIP_HOLD_MS = 400;

const once = (el: HTMLVideoElement, ok: string) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => done(new Error('timeout')), STEP_TIMEOUT_MS);
    const done = (e?: Error) => {
      clearTimeout(t);
      el.removeEventListener(ok, good);
      el.removeEventListener('error', bad);
      if (e) reject(e);
      else resolve();
    };
    const good = () => done();
    const bad = () => done(new Error('video error'));
    el.addEventListener(ok, good);
    el.addEventListener('error', bad);
  });

/**
 * A few small pictures taken from the video in the browser (seek, draw, save as a small jpeg). Never blocks the editor:
 * on any failure (no cross-origin access to the file, slow phone, timeout) `frames` stays null and the poster is used.
 * shortcut: the browser makes the strip; a server-made strip is not built (B2). Upgrade when phones are too slow.
 */
export function useFilmstrip(url: string | null, durationMs: number | null) {
  const [frames, setFrames] = useState<string[] | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!url || !durationMs) return;
    let stop = false;
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.crossOrigin = 'anonymous';
    v.playsInline = true;
    setState('loading');
    setProgress(0);
    (async () => {
      try {
        const loaded = once(v, 'loadeddata');
        v.src = url;
        await loaded;
        const c = document.createElement('canvas');
        c.width = 72;
        c.height = 128;
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('no canvas');
        const out: string[] = [];
        for (let k = 0; k < FRAMES && !stop; k++) {
          const seeked = once(v, 'seeked');
          v.currentTime = (((k + 0.5) / FRAMES) * durationMs) / 1000;
          await seeked;
          // Centre 9:16 piece of the frame.
          const vw = v.videoWidth;
          const vh = v.videoHeight;
          const cw = Math.min(vw, (vh * 9) / 16);
          ctx.drawImage(v, (vw - cw) / 2, 0, cw, vh, 0, 0, 72, 128);
          out.push(c.toDataURL('image/jpeg', 0.6));
          if (!stop) setProgress((k + 1) / FRAMES);
        }
        if (!stop) {
          setFrames(out);
          setState('done');
        }
      } catch {
        if (!stop) setState('failed');
      }
    })();
    return () => {
      stop = true;
      v.removeAttribute('src');
      v.load();
    };
  }, [url, durationMs]);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (state !== 'loading') return setSlow(false);
    const t = setTimeout(() => setSlow(true), STRIP_SLOW_MS);
    return () => clearTimeout(t);
  }, [state]);
  return { frames, state, progress, slow };
}

/**
 * The video as one clip block on a seconds ruler. The whole source is the dim lane; the bright part is the clip.
 * Drag the bar on either end to move the start or end, drag the bright part to slip (the window slides, the length stays),
 * tap the lane to move the red line. Alt = one frame. Bars are sliders: arrow keys step 0.1 s (Shift = 1 s). Buttons below
 * give the same moves without dragging, and the two sliders in the trim panel stay as the other way in.
 */
export default function VideoClipLane({ durationMs, win, onChange, onScrub, onSeek, headMs, videoUrl, posterUrl }: {
  durationMs: number;
  win: VideoWindow;
  onChange: (w: VideoWindow) => void;
  /** Called while an edge is dragged, with the time under it, so the one preview shows that frame. */
  onScrub?: (ms: number) => void;
  onSeek?: (ms: number) => void;
  /** Where the player is, in source ms. */
  headMs: number;
  videoUrl: string | null;
  posterUrl: string | null;
}) {
  const [pps, setPps] = useState(() => Math.max(10, Math.min(60, Math.round(600 / Math.max(1, durationMs / 1000)))));
  const [drag, setDrag] = useState<{ kind: 'start' | 'end' | 'slip'; win: VideoWindow } | null>(null);
  const [note, setNote] = useState('');
  const from = useRef<{ kind: 'start' | 'end' | 'slip'; x: number; y: number; win: VideoWindow; moved: boolean; /** A finger on the bright part, not yet held long enough. */ pending: boolean; timer: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const strip = useFilmstrip(videoUrl, durationMs);
  // The ruler: click to jump, drag to scrub (one seek per frame). The video follows; it keeps playing from there if it was playing.
  const rulerScrub = useRulerScrub(
    (p) => {
      const el = scroller.current;
      return seekTimeAt({ clientX: p.clientX, viewLeft: (el?.getBoundingClientRect().left ?? 0) + (el?.clientLeft ?? 0), scrollLeft: el?.scrollLeft ?? 0, padLeft: 44, pxPerSec: pps, maxMs: durationMs });
    },
    onSeek ? (ms) => onSeek(ms) : undefined
  );
  function rulerKey(e: React.KeyboardEvent) {
    if (!onSeek || e.ctrlKey || e.metaKey) return;
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    const to = dir ? nudgePlayhead(headMs, dir, { maxMs: durationMs, shift: e.shiftKey, alt: e.altKey }) : e.key === 'Home' ? 0 : e.key === 'End' ? durationMs : null;
    if (to == null) return;
    e.preventDefault();
    onSeek(to);
  }

  const w = drag?.win ?? win;
  const width = (durationMs / 1000) * pps;
  const x = (ms: number) => (ms / 1000) * pps;
  const every = tickEvery(pps);
  const ticks = Array.from({ length: Math.floor(durationMs / 1000 / every) + 1 }, (_, k) => k * every);

  const compute = (kind: 'start' | 'end' | 'slip', base: VideoWindow, dMs: number, fine: boolean) => {
    const step = fine ? FRAME_MS : VIDEO_STEP_MS;
    let r;
    if (kind === 'slip') r = videoSlip(base, dMs, durationMs, step);
    else {
      const want = (kind === 'start' ? base.startMs : base.endMs) + dMs;
      // An edge within 10 px of the red line jumps to it. Alt (one frame) turns that off.
      const near = fine ? null : snapTo(want, [headMs], (10 / pps) * 1000);
      r = videoTrimEdge(base, kind, near ?? want, durationMs, near == null ? step : 1);
    }
    setNote(r.blocked ?? '');
    return r.win;
  };
  // Once a finger has lifted the clip window, the touch must not pan the lane or the page.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const block = (e: TouchEvent) => { if (from.current && !from.current.pending) e.preventDefault(); };
    el.addEventListener('touchmove', block, { passive: false });
    return () => el.removeEventListener('touchmove', block);
  }, []);
  useEffect(() => () => window.clearTimeout(from.current?.timer), []);
  function down(e: React.PointerEvent, kind: 'start' | 'end' | 'slip') {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = e.currentTarget;
    const id = e.pointerId;
    from.current = { kind, x: e.clientX, y: e.clientY, win, moved: false, pending: false, timer: 0 };
    if (kind === 'slip' && e.pointerType === 'touch') {
      // Finger on the bright part: hold to slide. A swipe before that scrolls (the browser then cancels this pointer).
      const f = from.current;
      f.pending = true;
      f.timer = window.setTimeout(() => {
        if (from.current !== f || !f.pending) return;
        f.pending = false;
        try { el.setPointerCapture(id); } catch { /* pointer already gone */ }
        try { navigator.vibrate?.(15); } catch { /* no buzz here */ }
        setDrag({ kind, win: f.win });
      }, SLIP_HOLD_MS);
      return;
    }
    el.setPointerCapture(id);
    setDrag({ kind, win });
  }
  function move(e: React.PointerEvent) {
    const f = from.current;
    if (!f) return;
    if (f.pending) {
      if (Math.hypot(e.clientX - f.x, e.clientY - f.y) > 8) {
        window.clearTimeout(f.timer);
        from.current = null;
      }
      return;
    }
    if (Math.abs(e.clientX - f.x) > 3) f.moved = true;
    const nw = compute(f.kind, f.win, ((e.clientX - f.x) / pps) * 1000, e.altKey);
    setDrag({ kind: f.kind, win: nw });
    onScrub?.(f.kind === 'end' ? nw.endMs : nw.startMs);
  }
  function up(e: React.PointerEvent) {
    const f = from.current;
    const d = drag;
    from.current = null;
    window.clearTimeout(f?.timer);
    setDrag(null);
    if (f?.pending) {
      // A tap with a finger moves the red line.
      const r = e.currentTarget.parentElement?.getBoundingClientRect();
      if (r) onSeek?.(Math.max(0, Math.min(durationMs, ((e.clientX - r.left) / pps) * 1000)));
      return;
    }
    if (!f || !d) return;
    if (f.kind === 'slip' && !f.moved) {
      const r = e.currentTarget.parentElement?.getBoundingClientRect();
      if (r) onSeek?.(Math.max(0, Math.min(durationMs, ((e.clientX - r.left) / pps) * 1000)));
      return;
    }
    if (d.win.startMs !== win.startMs || d.win.endMs !== win.endMs) onChange(d.win);
  }
  function cancel() {
    window.clearTimeout(from.current?.timer);
    from.current = null;
    setDrag(null);
    setNote('');
  }
  function key(e: React.KeyboardEvent, kind: 'start' | 'end') {
    if (e.key === 'Escape' && from.current) return cancel();
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    let r: VideoWindow | null = null;
    if (d) r = compute(kind, win, d * (e.shiftKey ? 1000 : VIDEO_STEP_MS), false);
    else if (e.key === 'Home') r = compute(kind, win, -durationMs, false);
    else if (e.key === 'End') r = compute(kind, win, durationMs, false);
    if (!r) return;
    e.preventDefault();
    onChange(r);
    onScrub?.(kind === 'end' ? r.endMs : r.startMs);
  }
  const setNow = (kind: 'start' | 'end') => {
    const r = videoTrimEdge(win, kind, headMs, durationMs, 1);
    setNote(r.blocked ?? '');
    onChange(r.win);
  };

  const stripEl = (
    <div aria-hidden className="absolute inset-0 flex">
      {Array.from({ length: FRAMES }, (_, k) => {
        const src = strip.frames?.[k] ?? posterUrl;
        return src ? <img key={k} src={src} alt="" draggable={false} className="h-full min-w-0 flex-1 object-cover" /> : <span key={k} className="h-full flex-1 bg-neutral-300 dark:bg-neutral-700" />;
      })}
    </div>
  );
  const handle = (kind: 'start' | 'end') => {
    const v = kind === 'start' ? w.startMs : w.endMs;
    const min = kind === 'start' ? 0 : w.startMs + VIDEO_STEP_MS;
    const max = kind === 'start' ? w.endMs - VIDEO_STEP_MS : Math.min(durationMs, w.startMs + MAX_REEL_MS);
    return (
      <div
        role="slider"
        tabIndex={0}
        aria-label={kind === 'start' ? 'Start of the clip' : 'End of the clip'}
        aria-orientation="horizontal"
        aria-valuemin={Math.round(min)}
        aria-valuemax={Math.round(Math.max(min, max))}
        aria-valuenow={Math.round(v)}
        aria-valuetext={`${secs(v)} seconds`}
        onPointerDown={(e) => down(e, kind)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onKeyDown={(e) => key(e, kind)}
        className="group absolute top-0 flex h-full w-11 cursor-ew-resize touch-none items-center justify-center outline-none"
        style={{ left: kind === 'start' ? x(w.startMs) - 44 : x(w.endMs) }}
      >
        <span className="h-3/4 w-2 rounded-full border border-neutral-500 bg-white shadow group-focus-visible:ring-2 group-focus-visible:ring-brand" />
      </div>
    );
  };

  return (
    <section aria-label="Video clip" className="grid min-w-0 gap-2 md:col-span-2" data-testid="video-clip-lane">
      <div className="min-h-12">
        <Wait active={strip.state === 'loading' && strip.slow} message="Making the picture strip" usually="A few seconds. You can trim now." progress={strip.progress} scroll={false} />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <div role="group" aria-label="Zoom" className="flex items-center gap-1">
          <button type="button" aria-label="Zoom out" className={btn} disabled={pps <= 4} onClick={() => setPps((p) => Math.max(4, Math.round(p / 1.5)))}>−</button>
          <button type="button" aria-label="Zoom in" className={btn} disabled={pps >= 200} onClick={() => setPps((p) => Math.min(200, Math.round(p * 1.5)))}>+</button>
        </div>
        <p aria-live="polite" className={`ml-auto font-medium ${w.endMs - w.startMs < 3000 ? 'text-red-700 dark:text-red-300' : ''}`}>
          Start {secs(w.startMs)} s · End {secs(w.endMs)} s · Length {secs(w.endMs - w.startMs)} s of {secs(durationMs)} s
        </p>
      </div>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">
        Drag the white bar at either end to trim. Drag the bright part to slide the clip along the video without changing its length (on a phone, hold it for a moment first, then drag). Hold Alt for one frame. The song plays with the clip; the video&apos;s own sound is off.
        {strip.state === 'failed' ? ' The picture strip could not be made, so one picture is shown.' : ''}
      </p>
      {note && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">{note}</p>}
      <div ref={scroller} className="min-w-0 overflow-x-auto pb-2 [touch-action:pan-x_pan-y]" data-testid="video-clip-scroller">
        <div className="relative" style={{ width: width + 88 }}>
          <div className="relative ml-11" style={{ width }}>
            <div
              className={`relative border-b border-neutral-300 text-[10px] text-neutral-600 dark:border-neutral-700 dark:text-neutral-400 ${onSeek ? 'h-11 cursor-pointer touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2' : 'h-6'}`}
              {...(onSeek
                ? {
                    role: 'slider',
                    tabIndex: 0,
                    'aria-label': 'Playhead. Click to jump, drag to scrub, arrow keys to nudge.',
                    'aria-valuemin': 0,
                    'aria-valuemax': Math.round(durationMs),
                    'aria-valuenow': Math.round(Math.min(headMs, durationMs)),
                    'aria-valuetext': `${secs(headMs)} seconds of ${secs(durationMs)}`,
                    onKeyDown: rulerKey,
                    ...rulerScrub,
                  }
                : { 'aria-hidden': true })}
            >
              {ticks.map((t) => (
                <span key={t} className="absolute top-0 h-full border-l border-neutral-400 pl-1" style={{ left: t * pps }}>{t} s</span>
              ))}
            </div>
            <div className="relative mt-1 h-20">
            <div
              className="relative size-full overflow-hidden rounded-md border border-neutral-400 bg-neutral-200 dark:border-neutral-600 dark:bg-neutral-800"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                onSeek?.(Math.max(0, Math.min(durationMs, ((e.clientX - r.left) / pps) * 1000)));
              }}
            >
              <div className="absolute inset-0 opacity-40">{stripEl}</div>
              <div className="absolute inset-0" style={{ clipPath: `inset(0 ${Math.max(0, width - x(w.endMs))}px 0 ${x(w.startMs)}px)` }}>{stripEl}</div>
              <div
                data-testid="video-clip-window"
                onPointerDown={(e) => down(e, 'slip')}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={cancel}
                onClick={(e) => e.stopPropagation()}
                className="absolute top-0 h-full cursor-grab [touch-action:pan-x_pan-y] border-y-2 border-amber-500 active:cursor-grabbing"
                style={{ left: x(w.startMs), width: Math.max(2, x(w.endMs) - x(w.startMs)) }}
              />
              {w.endMs - w.startMs > MAX_REEL_MS - 1 && <span className="absolute right-1 top-1 rounded bg-black/70 px-1 text-xs text-white">90 s</span>}
              <span aria-hidden className="pointer-events-none absolute top-0 h-full w-0.5 bg-red-600" style={{ left: x(headMs) }} />
            </div>
            {handle('start')}
            {handle('end')}
            </div>
            <p aria-hidden className="mt-1 text-right text-[10px] text-neutral-600 dark:text-neutral-400">The video ends here</p>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={() => setNow('start')}>Start here</button>
        <button type="button" className={btn} onClick={() => setNow('end')}>End here</button>
        <button type="button" className={btn} onClick={() => { const r = videoTrimEdge({ startMs: 0, endMs: durationMs }, 'end', durationMs, durationMs, 1); setNote(r.blocked ?? ''); onChange(r.win); }}>Use all of this video</button>
      </div>
    </section>
  );
}
