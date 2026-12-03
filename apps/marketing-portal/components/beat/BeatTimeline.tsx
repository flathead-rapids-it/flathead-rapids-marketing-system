'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { followScroll, type LaneRamp } from '../../lib/beat-plan';
import {
  allowedCuts, barBeat, beatKinds, clampZoom, clipEnd, clipTimes, CONFIDENCE_TEXT, cutRange, cutValueText, decodeWave, goodCutBeats, gridSummary, handleKey, moveCut,
  dragBeat, fitZoom, msToPx, nearestCut, pinchFactor, pxToMs, snapBeats, sliderToZoom, tickLabel, tickStepMs, ticksIn, zoomAround, zoomToSlider, clock, type BeatClip, type Grid, type Snap,
} from '../../lib/beat-grid';

export type TimelinePhoto = { name: string; thumbUrl: string | null };

const LANE = { ruler: 44, sections: 30, energy: 10, wave: 84, clips: 76 } as const;

type Props = {
  grid: Grid;
  /** Where Reel time 0 sits in the preview file. */
  offsetMs: number;
  clips: BeatClip[];
  photos: Record<string, TimelinePhoto>;
  /** A planner suggestion not yet accepted, drawn dashed under the clips. */
  ghost?: BeatClip[] | null;
  snap: Snap;
  ripple: boolean;
  /** Called with the new clips after a drag or a key press. `text` is for the live region. */
  onChange: (clips: BeatClip[], text: string) => void;
  onBlocked: (reason: string) => void;
  /** Where the playhead is, in Reel ms. Null hides it. The view scrolls to keep it in sight while `playing`. */
  playheadMs?: number | null;
  playing?: boolean;
  /** Speed ramps of a video plan, drawn as a lane under the clips. */
  ramps?: LaneRamp[];
  /** Length of the Reel in ms. Drawn as a box from 0, so you see which part of the song the Reel uses. */
  windowMs?: number;
};

/** Lanes 1 to 5 of the beat timeline: ruler, sections, energy, waveform with beat grid, clips with cut handles. */
export default function BeatTimeline({ grid, offsetMs, clips, photos, ghost, snap, ripple, onChange, onBlocked, playheadMs = null, playing = false, ramps, windowMs }: Props) {
  const [pxPerSec, setPxPerSec] = useState(80);
  // A drag lives in refs, so a pointer move does not re-render the tree. Only the handle and the readout are touched, once per frame.
  const [dragging, setDragging] = useState<number | null>(null);
  const dragRef = useRef<{ i: number; beat: number; x: number; alt: boolean; raf: number } | null>(null);
  const handles = useRef<(HTMLButtonElement | null)[]>([]);
  const readout = useRef<HTMLDivElement>(null);
  const zRef = useRef(80);
  const pendingScroll = useRef<number | null>(null);
  const [, redraw] = useState(0); // the minimap follows the scroll position
  const scroller = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const summaryId = useId();

  const beats = grid.beats_ms;
  const step = snapBeats(snap, grid.downbeats);
  const barBeats = snapBeats({ unit: 'bar', custom: 4 }, grid.downbeats);
  const allowed = useMemo(() => allowedCuts(beats.length, grid.downbeats, step), [beats.length, grid.downbeats, step]);
  const kinds = useMemo(() => beatKinds(grid), [grid]);
  const good = useMemo(() => goodCutBeats(grid), [grid]);
  const times = clipTimes(clips, beats, offsetMs);
  const lastBeatMs = Math.max(0, (beats[beats.length - 1] ?? 0) - offsetMs);
  const spanMs = Math.max(lastBeatMs, times.length ? times[times.length - 1].endMs : 0, ...(ramps ?? []).map((r) => r.endMs), (grid.analyzed_to_ms ?? 0) - offsetMs, windowMs ?? 0) + 1000;
  const widthPx = Math.ceil(msToPx(spanMs, pxPerSec));
  const at = (i: number) => (beats[i] ?? 0) - offsetMs;
  const x = (ms: number) => msToPx(ms, pxPerSec);
  zRef.current = pxPerSec;

  const peaks = useMemo(() => decodeWave(grid.wave?.peak_b64), [grid.wave]);
  const lows = useMemo(() => decodeWave(grid.wave?.low_b64), [grid.wave]);
  const hop = grid.wave?.hop_ms ?? 20;
  const wavePath = useMemo(() => mirrored(peaks, hop, offsetMs, spanMs), [peaks, hop, offsetMs, spanMs]);
  const lowPath = useMemo(() => mirrored(lows, hop, offsetMs, spanMs), [lows, hop, offsetMs, spanMs]);

  const conf = CONFIDENCE_TEXT[grid.confidence.label];

  const apply = useCallback(
    (i: number, to: number) => {
      const r = moveCut(clips, i, to, ripple, beats.length);
      if (r.blocked) return onBlocked(r.blocked);
      if (r.clips === clips) return;
      const c = r.clips[i];
      const { bar, beat } = barBeat(c.startBeat, grid.downbeats);
      const t = clipTimes(r.clips, beats, offsetMs);
      const total = t[t.length - 1].endMs;
      onChange(r.clips, `Cut ${i} moved to bar ${bar} beat ${beat}. Photo ${i + 1} is now ${c.lenBeats} ${c.lenBeats === 1 ? 'beat' : 'beats'}, ${((t[i].endMs - t[i].startMs) / 1000).toFixed(1)} seconds. Total ${(total / 1000).toFixed(1)} seconds.`);
    },
    [clips, ripple, beats, grid.downbeats, offsetMs, onChange, onBlocked]
  );

  const beatUnderPointer = (clientX: number, i: number, alt: boolean): number | null => {
    const lane = laneRef.current;
    if (!lane) return null;
    // Alt (Option) snaps to every beat; without it the cut follows the Snap setting.
    const set = alt ? allowedCuts(beats.length, grid.downbeats, 1) : allowed;
    return dragBeat(clientX - lane.getBoundingClientRect().left, pxPerSec, offsetMs, beats, set, cutRange(clips, i, ripple, beats.length));
  };

  const readoutText = (beat: number) => {
    const { bar, beat: b } = barBeat(beat, grid.downbeats);
    return `${(at(beat) / 1000).toFixed(2)} s · bar ${bar} beat ${b}`;
  };

  /** Move the handle and the readout for the pointer's latest position. Runs at most once per frame. */
  const paintDrag = () => {
    const d = dragRef.current;
    if (!d) return;
    d.raf = 0;
    const b = beatUnderPointer(d.x, d.i, d.alt);
    if (b == null || b === d.beat) return;
    d.beat = b;
    const h = handles.current[d.i];
    if (h) h.style.left = `${x(at(b))}px`;
    if (readout.current) {
      readout.current.textContent = readoutText(b);
      readout.current.style.left = `${x(at(b))}px`;
    }
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate(8);
  };

  const endDrag = (i: number, commit: boolean) => {
    const d = dragRef.current;
    if (!d || d.i !== i) return;
    if (d.raf) cancelAnimationFrame(d.raf);
    dragRef.current = null;
    const h = handles.current[i];
    if (h) h.style.left = `${x(at(clips[i].startBeat))}px`; // React moves it again when the clips change
    setDragging(null);
    if (commit) apply(i, d.beat);
  };

  function onKey(e: React.KeyboardEvent, i: number) {
    const k = handleKey(e.key, e.shiftKey, step, barBeats);
    if (!k) return;
    e.preventDefault();
    if ('cancel' in k) return endDrag(i, false);
    const [lo, hi] = cutRange(clips, i, ripple, beats.length);
    const inRange = allowed.filter((b) => b >= lo && b <= hi);
    if (!inRange.length) return onBlocked('That cut cannot move.');
    let target: number | null;
    if ('jump' in k) target = k.jump === 'start' ? inRange[0] : inRange[inRange.length - 1];
    else {
      const want = clips[i].startBeat + k.move;
      target = nearestCut(beats[Math.max(0, Math.min(beats.length - 1, want))], beats, inRange);
      // Always move at least one allowed step in the pressed direction, when there is one.
      if (target === clips[i].startBeat) target = (k.move > 0 ? inRange.find((b) => b > clips[i].startBeat) : [...inRange].reverse().find((b) => b < clips[i].startBeat)) ?? target;
    }
    if (target != null) apply(i, target);
  }

  /** Zoom keeping the time under viewport x `anchorX` still. Several calls in one frame build on each other. */
  const zoomTo = useCallback((next: number, anchorX: number) => {
    const el = scroller.current;
    if (!el) return;
    const r = zoomAround(zRef.current, next, pendingScroll.current ?? el.scrollLeft, anchorX);
    zRef.current = r.pxPerSec;
    pendingScroll.current = r.scrollLeft;
    setPxPerSec(r.pxPerSec);
  }, []);
  /** Buttons and slider zoom around the playhead when it is in view, else around the middle. */
  const buttonAnchor = () => {
    const el = scroller.current;
    if (!el) return 0;
    if (playheadMs != null) {
      const px = x(playheadMs) - el.scrollLeft;
      if (px >= 0 && px <= el.clientWidth) return px;
    }
    return el.clientWidth / 2;
  };
  const zoom = (next: number) => zoomTo(next, buttonAnchor());

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pendingScroll.current != null) el.scrollLeft = pendingScroll.current;
    pendingScroll.current = null;
  }, [pxPerSec]);

  // Ctrl/Cmd + wheel (a trackpad pinch sends the same) and a two-finger pinch. Native listeners, because React's are passive and cannot stop the page zooming.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomTo(zRef.current * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01)), e.clientX - el.getBoundingClientRect().left);
    };
    let start: { dist: number; z: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const touchStart = (e: TouchEvent) => {
      start = e.touches.length === 2 ? { dist: dist(e.touches), z: zRef.current } : null;
    };
    const touchMove = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2) return;
      e.preventDefault();
      const mid = (e.touches[0].clientX + e.touches[1].clientX) / 2 - el.getBoundingClientRect().left;
      zoomTo(start.z * pinchFactor(start.dist, dist(e.touches)), mid);
    };
    const touchEnd = () => {
      start = null;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('touchstart', touchStart, { passive: true });
    el.addEventListener('touchmove', touchMove, { passive: false });
    el.addEventListener('touchend', touchEnd);
    el.addEventListener('touchcancel', touchEnd);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('touchstart', touchStart);
      el.removeEventListener('touchmove', touchMove);
      el.removeEventListener('touchend', touchEnd);
      el.removeEventListener('touchcancel', touchEnd);
    };
  }, [zoomTo]);

  // While playing, keep the playhead in view.
  useEffect(() => {
    const el = scroller.current;
    if (!playing || playheadMs == null || !el) return;
    const next = followScroll(el.scrollLeft, el.clientWidth, msToPx(playheadMs, pxPerSec));
    if (next !== el.scrollLeft) el.scrollLeft = next;
  }, [playing, playheadMs, pxPerSec]);

  const view = scroller.current;
  // Ruler ticks only for what is on screen: at frame zoom the whole song would be thousands of nodes.
  const tickStep = tickStepMs(pxPerSec);
  const viewFrom = pxToMs(view?.scrollLeft ?? 0, pxPerSec);
  const viewTo = pxToMs((view?.scrollLeft ?? 0) + (view?.clientWidth ?? 1200), pxPerSec);
  const ticks = ticksIn(viewFrom - tickStep, Math.min(spanMs, viewTo + tickStep), tickStep);
  const miniScale = 100 / Math.max(1, widthPx);

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="rounded-full border border-neutral-300 px-3 py-1 font-medium dark:border-neutral-700" title={`Tempo steadiness ${pct(grid.confidence.tempo_stability)}, bar start ${pct(grid.confidence.downbeat)}`}>
          <span aria-hidden>{conf.icon} </span>
          {conf.label} ({Math.round(grid.confidence.overall * 100)}%)
        </span>
        {grid.confidence.half_double_risk && <span className="text-xs text-amber-800 dark:text-amber-200">The tempo may be half or double.</span>}
        <span className="ml-auto flex items-center gap-1">
          <button type="button" onClick={() => zoom(fitZoom(spanMs, scroller.current?.clientWidth ?? 320))} className="min-h-11 rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700">Whole song</button>
          <button type="button" aria-label="Zoom out" onClick={() => zoom(pxPerSec / 1.5)} className="size-11 rounded-lg border border-neutral-300 dark:border-neutral-700">−</button>
          <input type="range" aria-label="Zoom" min={0} max={100} step={1} value={Math.round(zoomToSlider(pxPerSec))} onChange={(e) => zoom(sliderToZoom(Number(e.target.value)))} className="w-24" />
          <button type="button" aria-label="Zoom in" onClick={() => zoom(pxPerSec * 1.5)} className="size-11 rounded-lg border border-neutral-300 dark:border-neutral-700">+</button>
        </span>
      </div>
      <p id={summaryId} className="text-sm text-neutral-700 dark:text-neutral-300">{gridSummary(grid)}</p>

      <div ref={scroller} onScroll={() => redraw((n) => n + 1)} className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800" role="group" aria-label="Beat timeline" aria-describedby={summaryId}>
        <div ref={laneRef} className="relative" style={{ width: widthPx }}>
          {playheadMs != null && <span aria-hidden data-testid="playhead" className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-red-600" style={{ left: x(playheadMs) }} />}
          {windowMs != null && windowMs > 0 && (
            <span data-testid="reel-window" aria-hidden className="pointer-events-none absolute inset-y-0 left-0 z-10 border-2 border-brand bg-brand/5" style={{ width: x(windowMs) }}>
              <span className="absolute -top-0 right-0 rounded-bl bg-brand px-1 text-[10px] font-semibold text-white">Reel {(windowMs / 1000).toFixed(1)} s</span>
            </span>
          )}
          {/* 1 ruler */}
          <div aria-hidden className="relative border-b border-neutral-200 text-[10px] text-neutral-600 dark:border-neutral-800 dark:text-neutral-400" style={{ height: LANE.ruler }}>
            {grid.downbeats.map((b, n) => (at(b) >= 0 && at(b) <= spanMs ? <span key={b} className="absolute top-0.5 pl-1" style={{ left: x(at(b)) }}>{n + 1}<span className="text-neutral-500"> · {clock(at(b))}</span></span> : null))}
            {ticks.map((t) => (
              <span key={t} className="absolute bottom-0 h-3 border-l border-neutral-500 pl-0.5 text-[10px] leading-3 tabular-nums" style={{ left: x(t) }}>{tickLabel(t, tickStep)}</span>
            ))}
          </div>
          {/* 2 sections and drops */}
          <div aria-hidden className="relative border-b border-neutral-200 dark:border-neutral-800" style={{ height: LANE.sections }}>
            {grid.sections.map((s, n) => {
              const l = s.start_ms - offsetMs;
              return l >= 0 && l <= spanMs ? <span key={`s${n}`} className="absolute top-0 h-full border-l-2 border-neutral-500 pl-1 text-[10px] font-medium capitalize" style={{ left: x(l) }}>⚑ {s.energy}</span> : null;
            })}
            {grid.drops.map((d, n) => {
              const l = d.t_ms - offsetMs;
              return l >= 0 && l <= spanMs ? <span key={`d${n}`} className="absolute bottom-0 -translate-x-1/2 text-[10px] font-semibold text-red-700 dark:text-red-300" style={{ left: x(l) }}>▼ {d.kind === 'drop' ? 'Drop' : d.kind === 'break' ? 'Break' : 'Build'}</span> : null;
            })}
          </div>
          {/* 3 energy strip: brightness plus dots, never colour alone */}
          <div aria-hidden className="relative" style={{ height: LANE.energy }}>
            {(grid.energy_per_beat ?? []).map((e, i) => {
              const l = at(i);
              const next = i + 1 < beats.length ? at(i + 1) : l + 500;
              if (next < 0 || l > spanMs) return null;
              return <span key={i} className="absolute top-0 h-full bg-neutral-900 dark:bg-neutral-100" style={{ left: x(Math.max(0, l)), width: Math.max(1, x(next) - x(Math.max(0, l))), opacity: 0.1 + (e / 100) * 0.8, backgroundImage: e >= 66 ? 'radial-gradient(circle, rgba(128,128,128,.9) 1px, transparent 1.5px)' : undefined, backgroundSize: '4px 4px' }} />;
            })}
          </div>
          {/* 4 waveform and beat grid. One SVG in milliseconds, so zoom needs no redraw maths. */}
          <svg aria-hidden className="block" width={widthPx} height={LANE.wave} viewBox={`0 0 ${spanMs} 100`} preserveAspectRatio="none">
            <path d={wavePath} className="fill-neutral-400/70 dark:fill-neutral-500/70" />
            <path d={lowPath} className="fill-blue-700/60 dark:fill-blue-300/60" />
            {grid.drops.filter((d) => d.kind === 'drop' && d.t_ms - offsetMs >= 0 && d.t_ms - offsetMs <= spanMs).map((d, n) => (
              <line key={`dl${n}`} x1={d.t_ms - offsetMs} x2={d.t_ms - offsetMs} y1={0} y2={100} vectorEffect="non-scaling-stroke" stroke="currentColor" strokeWidth={2} className="text-red-600" />
            ))}
            {beats.map((_, i) => {
              const t = at(i);
              if (t < 0 || t > spanMs) return null;
              const k = kinds[i];
              const loose = i < grid.first_stable_beat_idx;
              const h = k === 'downbeat' ? 100 : k === 'strong' ? 70 : 30;
              const op = 0.35 + Math.min(1, (grid.strength[i] ?? 0) / 100) * 0.65;
              return <line key={i} x1={t} x2={t} y1={100 - h} y2={100} vectorEffect="non-scaling-stroke" stroke="currentColor" strokeWidth={k === 'downbeat' ? 2 : 1} strokeDasharray={k === 'weak' || loose ? '2 3' : undefined} opacity={loose ? 0.3 : op} className="text-neutral-900 dark:text-neutral-100" />;
            })}
          </svg>
          {/* 5 clips */}
          <div className="relative" style={{ height: LANE.clips }}>
            {clips.map((c, i) => {
              const tt = times[i];
              const p = photos[c.photoId];
              return (
                <div key={`${c.photoId}-${i}`} className="absolute top-0 h-full overflow-hidden rounded border border-neutral-500 bg-neutral-100 dark:bg-neutral-900" style={{ left: x(tt.startMs), width: Math.max(2, x(tt.endMs) - x(tt.startMs)) }}>
                  {p?.thumbUrl && <img src={p.thumbUrl} alt="" draggable={false} className="size-full object-cover opacity-70" />}
                  <span className="absolute bottom-0 left-0 max-w-full truncate bg-white/85 px-1 text-[11px] leading-tight dark:bg-black/70">
                    {i + 1}. {c.lenBeats} {c.lenBeats === 1 ? 'beat' : 'beats'}, {((tt.endMs - tt.startMs) / 1000).toFixed(1)} s
                  </span>
                </div>
              );
            })}
            {[...good].map((i) => (at(i) >= 0 && at(i) <= spanMs ? <span key={`g${i}`} aria-hidden title="Good place to cut" className="pointer-events-none absolute top-0 -translate-x-1/2 text-xs text-amber-600" style={{ left: x(at(i)) }}>★</span> : null))}
            {dragging != null && (
              <div ref={readout} aria-hidden data-testid="drag-readout" className="pointer-events-none absolute -top-6 z-30 -translate-x-1/2 whitespace-nowrap rounded bg-black px-2 py-0.5 text-xs font-medium tabular-nums text-white" style={{ left: x(at(clips[dragging].startBeat)) }}>
                {readoutText(clips[dragging].startBeat)}
              </div>
            )}
            {clips.map((c, i) =>
              i === 0 ? null : (
                <button
                  key={`h${i}`}
                  ref={(el) => {
                    handles.current[i] = el;
                  }}
                  type="button"
                  role="slider"
                  aria-label={`Cut between photo ${i} and ${i + 1}`}
                  aria-valuemin={cutRange(clips, i, ripple, beats.length)[0]}
                  aria-valuemax={cutRange(clips, i, ripple, beats.length)[1]}
                  aria-valuenow={c.startBeat}
                  aria-valuetext={cutValueText(times[i].startMs, c.startBeat, c.lenBeats, grid.downbeats)}
                  onKeyDown={(e) => onKey(e, i)}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    dragRef.current = { i, beat: c.startBeat, x: e.clientX, alt: e.altKey, raf: 0 };
                    setDragging(i);
                  }}
                  onPointerMove={(e) => {
                    const d = dragRef.current;
                    if (!d || d.i !== i) return;
                    d.x = e.clientX;
                    d.alt = e.altKey;
                    if (!d.raf) d.raf = requestAnimationFrame(paintDrag);
                  }}
                  onPointerUp={() => endDrag(i, true)}
                  onPointerCancel={() => endDrag(i, false)}
                  className="group absolute top-0 z-10 flex h-full w-11 -translate-x-1/2 touch-none items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-0"
                  style={{ left: x(at(c.startBeat)) }}
                >
                  <span className="h-12 w-2.5 rounded-full border border-white bg-brand shadow group-focus-visible:ring-2 group-focus-visible:ring-black" />
                </button>
              )
            )}
          </div>
          {ramps && (
            <div role="group" aria-label="Speed changes" className="relative border-t border-neutral-200 dark:border-neutral-800" style={{ height: 40 }}>
              <span className="absolute left-1 top-0 z-10 text-[10px] font-medium text-neutral-600 dark:text-neutral-400">Speed</span>
              {ramps.map((r) => (
                <span key={r.id} title={r.text} className="absolute top-3 h-6 overflow-hidden whitespace-nowrap rounded border border-neutral-600 bg-amber-100 px-1 text-[11px] leading-6 dark:bg-amber-900" style={{ left: x(r.startMs), width: Math.max(2, x(r.endMs) - x(r.startMs)) }}>
                  {r.text}
                </span>
              ))}
              {!ramps.length && <span className="absolute left-12 top-3 text-xs text-neutral-600 dark:text-neutral-400">Normal speed all the way.</span>}
            </div>
          )}
          {ghost && ghost.length > 0 && (
            <div aria-hidden className="relative border-t border-dashed border-neutral-500" style={{ height: 34 }}>
              {clipTimes(ghost, beats, offsetMs).map((tt, i) => (
                <span key={i} className="absolute top-1 h-[26px] overflow-hidden rounded border border-dashed border-neutral-600 bg-white/60 px-1 text-[11px] dark:bg-black/40" style={{ left: x(tt.startMs), width: Math.max(2, x(tt.endMs) - x(tt.startMs)) }}>
                  {i + 1}. {ghost[i].lenBeats}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* minimap */}
      <div
        aria-hidden
        className="relative h-6 cursor-pointer overflow-hidden rounded border border-neutral-300 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900"
        onClick={(e) => {
          const el = scroller.current;
          if (!el) return;
          const r = e.currentTarget.getBoundingClientRect();
          el.scrollLeft = ((e.clientX - r.left) / r.width) * widthPx - el.clientWidth / 2;
        }}
      >
        {times.map((tt, i) => <span key={i} className="absolute top-1 h-4 border-r border-white bg-neutral-500" style={{ left: `${x(tt.startMs) * miniScale}%`, width: `${(x(tt.endMs) - x(tt.startMs)) * miniScale}%` }} />)}
        {view && <span className="absolute top-0 h-full border-2 border-brand" style={{ left: `${view.scrollLeft * miniScale}%`, width: `${view.clientWidth * miniScale}%` }} />}
      </div>
    </div>
  );
}

const pct = (n: number | undefined) => (n == null ? 'unknown' : `${Math.round(n * 100)}%`);

/** A mirrored shape (0 to 255 per sample) as an SVG path in a 0..100 high box, x in Reel milliseconds. Over 3000 samples are thinned. */
function mirrored(v: Uint8Array, hopMs: number, offsetMs: number, spanMs: number): string {
  if (!v.length) return '';
  const skip = Math.max(1, Math.ceil(v.length / 3000));
  const up: string[] = [];
  const down: string[] = [];
  for (let k = 0; k < v.length; k += skip) {
    const t = k * hopMs - offsetMs;
    if (t < 0) continue;
    if (t > spanMs) break;
    let m = 0;
    for (let j = k; j < Math.min(v.length, k + skip); j++) m = Math.max(m, v[j]);
    const h = (m / 255) * 48;
    up.push(`${t},${50 - h}`);
    down.push(`${t},${50 + h}`);
  }
  if (!up.length) return '';
  return `M${up.join('L')}L${down.reverse().join('L')}Z`;
}
