'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { followScroll, type LaneRamp } from '../../lib/beat-plan';
import {
  allowedCuts, barBeat, beatKinds, clampZoom, clipEnd, clipTimes, CONFIDENCE_TEXT, cutRange, cutValueText, decodeWave, fmtBeats, goodCutBeats, gridSummary, handleKey, moveCut,
  fitZoom, msToPx, posToMs, nearestCut, pinchFactor, pxToMs, snapBeats, sliderToZoom, tickLabel, tickStepMs, ticksIn, zoomAround, zoomToSlider, clock,
  centreMs, defaultZoom, handleHitWidth, nudgeCut, preciseClock, scrollForMs, type BeatClip, type Grid, type Snap,
} from '../../lib/beat-grid';

import { dragPos, edgeScrollDelta, endLimit, freeRange, isFreeDrag, MIN_FREE_MS, moveClip, msText, nudgePlayhead, seekTimeAt, trimEdge, trimReadout } from '../../lib/timeline-edit';
import { clipKeys, gapPx } from '../../lib/timeline-fixes';
import { useRulerScrub, type ScrubPhase } from './useRulerScrub';
import { useClipReorder } from './useClipReorder';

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
  /**
   * Turns on the fixed centre playhead: the lanes scroll under a line in the middle, and swiping them calls this with the time under the line.
   * Without it the red playhead moves over the lanes as before.
   */
  onSeek?: (ms: number) => void;
  /**
   * Click-to-seek on the desktop timeline (not used with `onSeek`, where swiping does it). A click on the ruler or the lane background, an arrow key
   * on the ruler, or a drag on the ruler. A click sends only 'end'; a drag sends 'start', 'move' (once per frame) and 'end'.
   */
  onScrub?: (ms: number, phase: ScrubPhase) => void;
  /** The selected cut (1 = the cut before photo 2), when the parent owns it. Leave out to let the timeline keep its own. */
  selected?: number | null;
  /** Called when a cut is tapped or focused. When given, the parent shows the nudge buttons (for example in a sheet) and the timeline does not. */
  onSelect?: (cut: number | null) => void;
  /** The selected photo (0 = the first), when the parent owns a photo sheet. Tapping a photo block calls `onSelectClip`. */
  selectedClip?: number | null;
  onSelectClip?: (clip: number) => void;
  /** Called after a photo was dragged to a new place, with its new index (so the parent can keep it selected). */
  onMovedClip?: (clip: number, photoId: string) => void;
  /** Zoom (px per second) to start at, for example from the address. Without it the view shows about 8 s. */
  initialZoom?: number | null;
  /** Called a moment after the person changed the zoom, with px per second. */
  onZoom?: (pxPerSec: number) => void;
};

const nudgeBtn = 'min-h-11 min-w-11 rounded-lg border border-neutral-300 px-3 text-sm font-medium disabled:opacity-40 dark:border-neutral-700';

/** Lanes 1 to 5 of the beat timeline: ruler, sections, energy, waveform with beat grid, clips with cut handles. */
export default function BeatTimeline({ grid, offsetMs, clips, photos, ghost, snap, ripple, onChange, onBlocked, playheadMs = null, playing = false, ramps, windowMs, onSeek, onScrub, selected, onSelect, selectedClip = null, onSelectClip, onMovedClip, initialZoom = null, onZoom }: Props) {
  const [pxPerSec, setPxPerSec] = useState(80);
  const centred = !!onSeek;
  const [viewW, setViewW] = useState(0);
  const half = centred ? Math.round(viewW / 2) : 0; // padding each side, so any time can reach the centre line
  const [ownSel, setOwnSel] = useState<number | null>(null);
  const sel = selected !== undefined ? selected : ownSel;
  const setSel = (i: number | null) => (onSelect ? onSelect(i) : setOwnSel(i));
  const programmatic = useRef<number | null>(null); // the scrollLeft we set ourselves, so its scroll event is not a swipe
  const lastSwipe = useRef(0);
  const seekRaf = useRef(0);
  const sized = useRef(false);
  // A drag lives in refs, so a pointer move does not re-render the tree. Only the handle and the readout are touched, once per frame.
  const [dragging, setDragging] = useState<number | null>(null);
  const dragRef = useRef<{ i: number; beat: number; x: number; alt: boolean; raf: number } | null>(null);
  const handles = useRef<(HTMLButtonElement | null)[]>([]);
  const readout = useRef<HTMLDivElement>(null);
  const zRef = useRef(80);
  const zoomSaved = useRef(0);
  useEffect(() => () => window.clearTimeout(zoomSaved.current), []);
  const onZoomRef = useRef(onZoom);
  onZoomRef.current = onZoom;
  const pendingScroll = useRef<number | null>(null);
  const [, redraw] = useState(0); // the minimap follows the scroll position
  const scroller = useRef<HTMLDivElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const summaryId = useId();

  const beats = grid.beats_ms;
  // Snap on: edges jump to beats (the Snap setting). Off, or Alt (Option) held: free, to 10 ms or one pixel. Remembered per device.
  const [magnet, setMagnetState] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem('reel.snap') === 'off') setMagnetState(false); } catch { /* storage blocked */ }
  }, []);
  const setMagnet = (on: boolean) => {
    setMagnetState(on);
    try { localStorage.setItem('reel.snap', on ? 'on' : 'off'); } catch { /* storage blocked */ }
  };
  const step = magnet ? snapBeats(snap, grid.downbeats) : 1; // arrow keys: one beat when Snap is off
  const barBeats = snapBeats({ unit: 'bar', custom: 4 }, grid.downbeats);
  const allowed = useMemo(() => allowedCuts(beats.length, grid.downbeats, step), [beats.length, grid.downbeats, step]);
  // The last beat the Reel may end on (90 s and the analysed song). Never below where it already ends, so old plans stay editable.
  const limit = useMemo(() => endLimit(beats, offsetMs, grid.analyzed_to_ms ?? null), [beats, offsetMs, grid.analyzed_to_ms]);
  const nc = clips.length;
  const capCount = Math.max(limit.maxEndBeat, nc ? clipEnd(clips[nc - 1]) : 0) + 1;
  const kinds = useMemo(() => beatKinds(grid), [grid]);
  const good = useMemo(() => goodCutBeats(grid), [grid]);
  const times = clipTimes(clips, beats, offsetMs);
  const keys = clipKeys(clips); // by photo, so a move keeps the node and its focus
  const lastBeatMs = Math.max(0, (beats[beats.length - 1] ?? 0) - offsetMs);
  const spanMs = Math.max(lastBeatMs, times.length ? times[times.length - 1].endMs : 0, ...(ramps ?? []).map((r) => r.endMs), (grid.analyzed_to_ms ?? 0) - offsetMs, windowMs ?? 0) + 1000;
  const widthPx = Math.ceil(msToPx(spanMs, pxPerSec));
  const at = (i: number) => posToMs(i, beats) - offsetMs; // `i` may lie between two beats
  const x = (ms: number) => msToPx(ms, pxPerSec);
  zRef.current = pxPerSec;

  const peaks = useMemo(() => decodeWave(grid.wave?.peak_b64), [grid.wave]);
  const lows = useMemo(() => decodeWave(grid.wave?.low_b64), [grid.wave]);
  const hop = grid.wave?.hop_ms ?? 20;
  const wavePath = useMemo(() => mirrored(peaks, hop, offsetMs, spanMs), [peaks, hop, offsetMs, spanMs]);
  const lowPath = useMemo(() => mirrored(lows, hop, offsetMs, spanMs), [lows, hop, offsetMs, spanMs]);

  const conf = CONFIDENCE_TEXT[grid.confidence.label];

  // Click-to-seek (desktop): the ruler scrubs, the lane background jumps. Snap on = nearest beat; Snap off or Alt = free.
  const seekOn = !!onScrub && !centred;
  const reelMs = windowMs != null && windowMs > 0 ? windowMs : spanMs;
  const snapBeatsFor = (alt: boolean) => (magnet && !alt ? { beatsMs: beats, offsetMs } : null);
  const timeAt = (p: { clientX: number; altKey: boolean }) => {
    const el = scroller.current;
    const r = el?.getBoundingClientRect();
    return seekTimeAt({ clientX: p.clientX, viewLeft: (r?.left ?? 0) + (el?.clientLeft ?? 0), scrollLeft: el?.scrollLeft ?? 0, padLeft: half, pxPerSec: zRef.current, maxMs: reelMs, beats: snapBeatsFor(p.altKey) });
  };
  const ruler = useRulerScrub(timeAt, onScrub);
  function onRulerKey(e: React.KeyboardEvent) {
    if (!onScrub || e.ctrlKey || e.metaKey) return;
    const cur = playheadMs ?? 0;
    let to: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') to = nudgePlayhead(cur, 1, { maxMs: reelMs, shift: e.shiftKey, alt: e.altKey, beats: snapBeatsFor(e.altKey) });
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') to = nudgePlayhead(cur, -1, { maxMs: reelMs, shift: e.shiftKey, alt: e.altKey, beats: snapBeatsFor(e.altKey) });
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = reelMs;
    if (to == null) return;
    e.preventDefault();
    e.stopPropagation(); // the page's own arrow-key shortcuts must not also run
    onScrub(to, 'end');
  }

  // Drag a photo to a new place. It keeps its own length; later photos shift, the total stays.
  const reorder = useClipReorder({
    enabled: clips.length > 1,
    scroller,
    msAt: (cx) => pxToMs(cx - (laneRef.current?.getBoundingClientRect().left ?? 0), zRef.current),
    times,
    onMove: (from, to) => {
      onChange(moveClip(clips, from, to), `Photo ${from + 1} moved to place ${to + 1} of ${clips.length}, with its length. Total unchanged.`);
      onMovedClip?.(to, clips[from].photoId);
    },
  });
  const lifted = reorder.state;

  const apply = useCallback(
    (i: number, to: number, free = false) => {
      const fg = free ? { beatsMs: beats, offsetMs } : undefined;
      const len = fmtBeats;
      if (i === clips.length) {
        // The end of the last clip: changes the total (ripple), up to the 90 s and song limits.
        const e = trimEdge(clips, i - 1, 'end', to, 'ripple', beats.length, capCount - 1, fg);
        if (e.blocked) return onBlocked(e.blocked);
        if (e.clips === clips) return;
        const lc = e.clips[i - 1];
        const t = clipTimes(e.clips, beats, offsetMs);
        onChange(e.clips, `Photo ${i} now ends at bar ${barBeat(clipEnd(lc), grid.downbeats).bar} beat ${barBeat(clipEnd(lc), grid.downbeats).beat}, ${len(lc.lenBeats)} ${lc.lenBeats === 1 ? 'beat' : 'beats'}, ${msText(t[i - 1].endMs - t[i - 1].startMs, free)}. Total ${msText(t[i - 1].endMs, free)}.`);
        return;
      }
      const r = free ? trimEdge(clips, i, 'start', to, ripple ? 'ripple' : 'roll', beats.length, capCount - 1, fg) : moveCut(clips, i, to, ripple, capCount);
      if (r.blocked) return onBlocked(r.blocked);
      if (r.clips === clips) return;
      const c = r.clips[i];
      const { bar, beat } = barBeat(c.startBeat, grid.downbeats);
      const t = clipTimes(r.clips, beats, offsetMs);
      const total = t[t.length - 1].endMs;
      onChange(r.clips, `Cut ${i} moved to bar ${bar} beat ${beat}. Photo ${i + 1} is now ${len(c.lenBeats)} ${c.lenBeats === 1 ? 'beat' : 'beats'}, ${msText(t[i].endMs - t[i].startMs, free)}. Total ${msText(total, free)}.`);
    },
    [clips, ripple, beats, grid.downbeats, offsetMs, onChange, onBlocked, capCount]
  );

  /** The beats a drag of handle `i` may take. Handle `clips.length` is the end of the last clip. */
  const rangeOf = (i: number): [number, number] =>
    i === clips.length ? [clips[i - 1].startBeat + 1, Math.max(capCount - 1, clipEnd(clips[i - 1]))] : cutRange(clips, i, ripple, capCount);
  /** The same range for a free drag: each neighbour keeps 100 ms, and the beat limits stay. Beat positions, may be fractional. */
  const freeRangeOf = (i: number): [number, number] => {
    const [lo, hi] = rangeOf(i);
    const fileMs = (ms: number) => ms + offsetMs;
    const prevStart = fileMs(times[Math.max(0, i - 1)].startMs);
    if (i === clips.length) return freeRange(prevStart, posToMs(hi, beats) + MIN_FREE_MS, beats, hi);
    // Roll: the photo after keeps 100 ms. Ripple: later photos move, so only the end limit applies.
    if (ripple) return freeRange(prevStart, posToMs(hi, beats) + MIN_FREE_MS, beats, hi);
    return freeRange(prevStart, fileMs(times[i].endMs), beats, clipEnd(clips[i]));
  };
  const beatOf = (i: number) => (i === clips.length ? clipEnd(clips[i - 1]) : clips[i].startBeat);

  const beatUnderPointer = (clientX: number, i: number, alt: boolean): number | null => {
    const lane = laneRef.current;
    if (!lane) return null;
    // Snap on: the nearest allowed beat. Snap off, or Alt (Option) held: any time, at 10 ms or one pixel.
    const free = isFreeDrag(magnet, alt);
    return dragPos(clientX - lane.getBoundingClientRect().left, pxPerSec, offsetMs, beats, allowed, free ? freeRangeOf(i) : rangeOf(i), free);
  };

  const readoutText = (beat: number, i = -1, free = false) => {
    const { bar, beat: b } = barBeat(beat, grid.downbeats);
    const base = `${msText(at(beat), free)} · bar ${bar} beat ${b}`;
    if (i !== clips.length || i < 1) return base;
    const lc = clips[i - 1];
    return `${trimReadout(beat - clipEnd(lc), at(beat) - times[i - 1].startMs, at(beat), free)} · ${base}`;
  };

  /** Move the handle and the readout for the pointer's latest position. Runs at most once per frame. */
  const paintDrag = () => {
    const d = dragRef.current;
    if (!d) return;
    d.raf = 0;
    // Near the left or right edge of the lanes, scroll them, and keep going every frame while the finger rests there.
    const sc = scroller.current;
    if (sc) {
      const r = sc.getBoundingClientRect();
      const dx = edgeScrollDelta(d.x, r.left, r.right);
      if (dx !== 0) {
        sc.scrollLeft += dx;
        d.raf = requestAnimationFrame(paintDrag);
      }
    }
    const b = beatUnderPointer(d.x, d.i, d.alt);
    if (b == null || b === d.beat) return;
    d.beat = b;
    const h = handles.current[d.i];
    if (h) h.style.left = `${x(at(b))}px`;
    if (readout.current) {
      readout.current.textContent = readoutText(b, d.i, isFreeDrag(magnet, d.alt));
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
    if (h) h.style.left = `${x(at(beatOf(i)))}px`; // React moves it again when the clips change
    setDragging(null);
    if (commit) apply(i, d.beat, isFreeDrag(magnet, d.alt));
  };

  function onKey(e: React.KeyboardEvent, i: number) {
    const k = handleKey(e.key, e.shiftKey, step, barBeats);
    if (!k) return;
    e.preventDefault();
    if ('cancel' in k) return endDrag(i, false);
    const [lo, hi] = rangeOf(i);
    const inRange = allowed.filter((b) => b >= lo && b <= hi);
    if (!inRange.length) return onBlocked('That cut cannot move.');
    const cur = beatOf(i);
    let target: number | null;
    if ('jump' in k) target = k.jump === 'start' ? inRange[0] : inRange[inRange.length - 1];
    else {
      const want = cur + k.move;
      target = nearestCut(beats[Math.max(0, Math.min(beats.length - 1, want))], beats, inRange);
      // Always move at least one allowed step in the pressed direction, when there is one.
      if (target === cur) target = (k.move > 0 ? inRange.find((b) => b > cur) : [...inRange].reverse().find((b) => b < cur)) ?? target;
    }
    if (target != null) apply(i, target);
  }

  const selIdx = sel != null && sel >= 1 && sel < clips.length ? sel : null;
  /** Move the selected cut by `move` beats (every beat is allowed here: the buttons are an explicit nudge, not a drag). */
  function nudgeSel(move: number) {
    if (selIdx == null) return;
    const r = nudgeCut(clips, selIdx, move, ripple, beats, grid.downbeats, offsetMs, capCount);
    if (r.blocked) return onBlocked(r.blocked);
    onChange(r.clips, r.text ?? '');
  }

  /** Zoom keeping the time under viewport x `anchorX` still. Several calls in one frame build on each other. */
  const zoomTo = useCallback((next: number, anchorX: number) => {
    const el = scroller.current;
    if (!el) return;
    const r = zoomAround(zRef.current, next, pendingScroll.current ?? el.scrollLeft, anchorX);
    zRef.current = r.pxPerSec;
    pendingScroll.current = r.scrollLeft;
    setPxPerSec(r.pxPerSec);
    if (zoomSaved.current) window.clearTimeout(zoomSaved.current);
    zoomSaved.current = window.setTimeout(() => onZoomRef.current?.(Math.round(zRef.current * 10) / 10), 600);
  }, []);
  /** Buttons and slider zoom around the playhead when it is in view, else around the middle. */
  const buttonAnchor = () => {
    const el = scroller.current;
    if (!el) return 0;
    if (centred) return 0; // the centre line stays on the same time
    if (playheadMs != null) {
      const px = x(playheadMs) - el.scrollLeft;
      if (px >= 0 && px <= el.clientWidth) return px;
    }
    return el.clientWidth / 2;
  };
  const zoom = (next: number) => zoomTo(next, buttonAnchor());

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pendingScroll.current != null) {
      el.scrollLeft = pendingScroll.current;
      programmatic.current = el.scrollLeft;
    }
    pendingScroll.current = null;
  }, [pxPerSec]);

  // Measure the view (and again on rotate). The first width sets a zoom that shows about 8 s on a phone.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      setViewW(el.clientWidth);
      if (!sized.current && el.clientWidth > 0) {
        sized.current = true;
        const z = initialZoom ? clampZoom(initialZoom) : defaultZoom(el.clientWidth);
        zRef.current = z;
        setPxPerSec(z);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** Swiping the lanes moves the preview to the time under the centre line. One seek per frame. */
  const onLaneScroll = () => {
    redraw((n) => n + 1);
    const el = scroller.current;
    if (!centred || !el) return;
    if (programmatic.current != null && Math.abs(el.scrollLeft - programmatic.current) < 1.5) return;
    programmatic.current = null;
    lastSwipe.current = Date.now();
    if (seekRaf.current) return;
    seekRaf.current = requestAnimationFrame(() => {
      seekRaf.current = 0;
      if (scroller.current) onSeek?.(centreMs(scroller.current.scrollLeft, zRef.current, spanMs));
    });
  };

  // The centre line follows the preview: while it plays, and when the preview is moved by its own slider or a photo tap. Not while a finger is swiping.
  useEffect(() => {
    const el = scroller.current;
    if (!centred || playheadMs == null || !el || Date.now() - lastSwipe.current < 300) return;
    const to = scrollForMs(playheadMs, pxPerSec);
    if (Math.abs(el.scrollLeft - to) < 1) return;
    el.scrollLeft = to;
    programmatic.current = el.scrollLeft;
  }, [centred, playheadMs, pxPerSec, half]);

  // Ctrl/Cmd + wheel (a trackpad pinch sends the same) and a two-finger pinch. Native listeners, because React's are passive and cannot stop the page zooming.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomTo(zRef.current * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01)), centred ? 0 : e.clientX - el.getBoundingClientRect().left);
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
      zoomTo(start.z * pinchFactor(start.dist, dist(e.touches)), centred ? 0 : mid);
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
  }, [zoomTo, centred]);

  // Selecting a photo brings it into view. (The centre line follows the preview, which the parent moves to the photo.)
  useEffect(() => {
    const el = scroller.current;
    if (centred || selectedClip == null || !el || !times[selectedClip]) return;
    const l = x(times[selectedClip].startMs);
    const r = x(times[selectedClip].endMs);
    if (l < el.scrollLeft || r > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, l - 24);
  }, [selectedClip]); // eslint-disable-line react-hooks/exhaustive-deps

  // While playing, keep the playhead in view (the centre line does this itself).
  useEffect(() => {
    const el = scroller.current;
    if (centred || !playing || playheadMs == null || !el) return;
    const next = followScroll(el.scrollLeft, el.clientWidth, msToPx(playheadMs, pxPerSec));
    if (next !== el.scrollLeft) el.scrollLeft = next;
  }, [centred, playing, playheadMs, pxPerSec]);

  const view = scroller.current;
  const viewLeft = Math.max(0, (view?.scrollLeft ?? 0) - half); // left edge of the view, in lane pixels
  // Ruler ticks only for what is on screen: at frame zoom the whole song would be thousands of nodes.
  const tickStep = tickStepMs(pxPerSec);
  const viewFrom = pxToMs(viewLeft, pxPerSec);
  const viewTo = pxToMs(viewLeft + (view?.clientWidth ?? 1200), pxPerSec);
  const ticks = ticksIn(viewFrom - tickStep, Math.min(spanMs, viewTo + tickStep), tickStep);
  const miniScale = 100 / Math.max(1, widthPx);

  return (
    <div className="grid gap-2">
      <div className={centred ? 'sr-only' : 'flex flex-wrap items-center gap-2 text-sm'}>
        <span className="rounded-full border border-neutral-300 px-3 py-1 font-medium dark:border-neutral-700" title={`Tempo steadiness ${pct(grid.confidence.tempo_stability)}, bar start ${pct(grid.confidence.downbeat)}`}>
          <span aria-hidden>{conf.icon} </span>
          {conf.label} ({Math.round(grid.confidence.overall * 100)}%)
        </span>
        {grid.confidence.half_double_risk && <span className="text-xs text-amber-800 dark:text-amber-200">The tempo may be half or double.</span>}
      </div>
      <p id={summaryId} className={centred ? 'sr-only' : 'text-sm text-neutral-700 dark:text-neutral-300'}>{gridSummary(grid)}</p>

      <div className="relative min-w-0">
      {centred && (
        <span aria-hidden data-testid="centre-playhead" className="pointer-events-none absolute inset-y-0 left-1/2 z-30 w-0.5 -translate-x-1/2 bg-red-600">
          <span className="absolute -top-0 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-b bg-red-600 px-1.5 text-xs font-medium tabular-nums text-white">{preciseClock(centreMs(view?.scrollLeft ?? 0, pxPerSec, spanMs))}</span>
        </span>
      )}
      <div ref={scroller} onScroll={onLaneScroll} className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800" role="group" aria-label="Beat timeline" aria-describedby={summaryId}>
        <div style={{ paddingLeft: half, paddingRight: half, width: widthPx + 2 * half, boxSizing: 'border-box' }}>
        <div
          ref={laneRef}
          className="relative"
          style={{ width: widthPx }}
          onClick={seekOn ? (e) => {
            // A click on a photo, a cut handle or the ruler keeps its own meaning. Anything else on the lanes moves the playhead.
            if ((e.target as Element).closest('[data-clip-block],button,[role=slider],[data-ruler]')) return;
            onScrub?.(timeAt(e), 'end');
          } : undefined}
        >
          {playheadMs != null && !centred && (
            <span aria-hidden data-testid="playhead" className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-red-600" style={{ left: x(playheadMs) }}>
              {seekOn && <span data-testid="playhead-time" className="absolute left-0.5 top-0 whitespace-nowrap rounded-br bg-red-600 px-1 text-xs font-medium tabular-nums text-white">{preciseClock(playheadMs)}</span>}
            </span>
          )}
          {windowMs != null && windowMs > 0 && (
            <span data-testid="reel-window" aria-hidden className="pointer-events-none absolute inset-y-0 left-0 z-10 border-2 border-brand bg-brand/5" style={{ width: x(windowMs) }}>
              <span className="absolute -top-0 right-0 rounded-bl bg-brand px-1 text-xs font-semibold text-white">Reel {(windowMs / 1000).toFixed(1)} s</span>
            </span>
          )}
          {/* 1 ruler */}
          <div
            data-ruler=""
            className={`relative border-b border-neutral-200 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-400 ${seekOn ? 'cursor-pointer touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2' : ''}`}
            style={{ height: LANE.ruler }}
            {...(seekOn
              ? {
                  role: 'slider',
                  tabIndex: 0,
                  'aria-label': 'Playhead. Click to jump, drag to scrub, arrow keys to nudge.',
                  'aria-valuemin': 0,
                  'aria-valuemax': Math.round(reelMs),
                  'aria-valuenow': Math.round(Math.min(playheadMs ?? 0, reelMs)),
                  'aria-valuetext': `${preciseClock(playheadMs ?? 0)} of ${preciseClock(reelMs)}`,
                  onKeyDown: onRulerKey,
                  ...ruler,
                }
              : { 'aria-hidden': true })}
          >
            {grid.downbeats.map((b, n) => (at(b) >= 0 && at(b) <= spanMs ? <span key={b} className="absolute top-0.5 pl-1" style={{ left: x(at(b)) }}>{n + 1}<span className="text-neutral-500"> · {clock(at(b))}</span></span> : null))}
            {ticks.map((t) => (
              <span key={t} className="absolute bottom-0 h-3 border-l border-neutral-500 pl-0.5 text-xs leading-3 tabular-nums" style={{ left: x(t) }}>{tickLabel(t, tickStep)}</span>
            ))}
          </div>
          {/* 2 sections and drops */}
          <div aria-hidden className="relative border-b border-neutral-200 dark:border-neutral-800" style={{ height: LANE.sections }}>
            {grid.sections.map((s, n) => {
              const l = s.start_ms - offsetMs;
              return l >= 0 && l <= spanMs ? <span key={`s${n}`} className="absolute top-0 h-full border-l-2 border-neutral-500 pl-1 text-xs font-medium capitalize" style={{ left: x(l) }}>⚑ {s.energy}</span> : null;
            })}
            {grid.drops.map((d, n) => {
              const l = d.t_ms - offsetMs;
              return l >= 0 && l <= spanMs ? <span key={`d${n}`} className="absolute bottom-0 -translate-x-1/2 text-xs font-semibold text-red-700 dark:text-red-300" style={{ left: x(l) }}>▼ {d.kind === 'drop' ? 'Drop' : d.kind === 'break' ? 'Break' : 'Build'}</span> : null;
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
                <div
                  key={keys[i]}
                  data-clip-block=""
                  {...reorder.bind(i)}
                  {...(onSelectClip
                    ? {
                        role: 'button',
                        tabIndex: 0,
                        'aria-pressed': selectedClip === i,
                        'aria-label': `Photo ${i + 1}, ${c.lenBeats} ${c.lenBeats === 1 ? 'beat' : 'beats'}. Select to edit.`,
                        onClick: () => { if (!reorder.consumeClick()) onSelectClip(i); },
                        onKeyDown: (e: React.KeyboardEvent) => {
                          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            onSelectClip(i);
                          }
                        },
                      }
                    : {})}
                  className={`absolute top-0 h-full overflow-hidden rounded border bg-neutral-100 dark:bg-neutral-900 ${selectedClip === i ? 'border-2 border-amber-500 ring-2 ring-amber-500' : 'border-neutral-500'} ${onSelectClip ? 'cursor-pointer' : ''} select-none ${lifted?.from === i ? 'z-30 opacity-70 shadow-lg ring-2 ring-brand' : ''}`}
                  style={{ left: x(tt.startMs), width: Math.max(2, x(tt.endMs) - x(tt.startMs)), ...(lifted?.from === i ? { transform: `translateX(${lifted.dx}px)` } : {}) }}>
                  {p?.thumbUrl && <img src={p.thumbUrl} alt="" draggable={false} className="size-full object-cover" />}
                  <span className="absolute bottom-0 left-0 max-w-full truncate bg-white/85 px-1 text-xs leading-tight dark:bg-black/70">
                    {i + 1}. {fmtBeats(c.lenBeats)} {c.lenBeats === 1 ? 'beat' : 'beats'}, {((tt.endMs - tt.startMs) / 1000).toFixed(Number.isInteger(c.lenBeats) ? 1 : 2)} s
                  </span>
                </div>
              );
            })}
            {[...good].map((i) => (at(i) >= 0 && at(i) <= spanMs ? <span key={`g${i}`} aria-hidden title="Good place to cut" className="pointer-events-none absolute top-0 -translate-x-1/2 text-xs text-amber-600" style={{ left: x(at(i)) }}>★</span> : null))}
            {dragging != null && (
              <div ref={readout} aria-hidden data-testid="drag-readout" className="pointer-events-none absolute -top-6 z-30 -translate-x-1/2 whitespace-nowrap rounded bg-black px-2 py-0.5 text-xs font-medium tabular-nums text-white" style={{ left: x(at(beatOf(dragging))) }}>
                {readoutText(beatOf(dragging), dragging)}
              </div>
            )}
            {lifted && lifted.to !== lifted.from && times[lifted.to] && (
              <span aria-hidden data-testid="drop-line" className="pointer-events-none absolute top-0 z-30 h-full w-1 -translate-x-1/2 rounded bg-brand" style={{ left: x(lifted.to > lifted.from ? times[lifted.to].endMs : times[lifted.to].startMs) }} />
            )}
            {limit.reason && at(limit.maxEndBeat) >= 0 && (
              <span aria-hidden data-testid="end-limit" className="pointer-events-none absolute top-0 z-10 h-full border-l-2 border-dashed border-red-600" style={{ left: x(at(limit.maxEndBeat)) }}>
                <span className="absolute -top-0 left-1 whitespace-nowrap rounded bg-red-600 px-1 text-xs font-medium text-white">{limit.reason === 'reel' ? '90 s limit' : 'Song data ends'}</span>
              </span>
            )}
            {nc > 0 && (
              <button
                key="h-end"
                ref={(el) => {
                  handles.current[nc] = el;
                }}
                type="button"
                role="slider"
                aria-label={`End of the Reel, after photo ${nc}`}
                aria-valuemin={rangeOf(nc)[0]}
                aria-valuemax={rangeOf(nc)[1]}
                aria-valuenow={clipEnd(clips[nc - 1])}
                aria-valuetext={`Ends at ${(times[nc - 1].endMs / 1000).toFixed(1)} seconds, ${fmtBeats(clips[nc - 1].lenBeats)} ${clips[nc - 1].lenBeats === 1 ? 'beat' : 'beats'} long for the last photo. Total ${(times[nc - 1].endMs / 1000).toFixed(1)} seconds.`}
                onKeyDown={(e) => onKey(e, nc)}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragRef.current = { i: nc, beat: clipEnd(clips[nc - 1]), x: e.clientX, alt: e.altKey, raf: 0 };
                  setDragging(nc);
                }}
                onPointerMove={(e) => {
                  const d = dragRef.current;
                  if (!d || d.i !== nc) return;
                  d.x = e.clientX;
                  d.alt = e.altKey;
                  if (!d.raf) d.raf = requestAnimationFrame(paintDrag);
                }}
                onPointerUp={() => endDrag(nc, true)}
                onPointerCancel={() => endDrag(nc, false)}
                className="group absolute top-0 z-10 flex h-full -translate-x-1/2 touch-none items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-0"
                style={{ left: x(at(clipEnd(clips[nc - 1]))), width: handleHitWidth(x(times[nc - 1].endMs) - x(times[nc - 1].startMs)) }}
              >
                <span className="h-12 w-2.5 rounded-full border border-white bg-brand shadow group-focus-visible:ring-2 group-focus-visible:ring-black" />
              </button>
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
                  aria-valuemin={rangeOf(i)[0]}
                  aria-valuemax={rangeOf(i)[1]}
                  aria-valuenow={c.startBeat}
                  aria-valuetext={cutValueText(times[i].startMs, c.startBeat, c.lenBeats, grid.downbeats)}
                  onKeyDown={(e) => onKey(e, i)}
                  onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setSel(i); }} // keyboard focus selects; focus put back by a closing sheet does not
                  onPointerDown={(e) => {
                    setSel(i);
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
                  className={`group absolute top-0 flex h-full -translate-x-1/2 touch-none items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-0 ${i === selIdx ? 'z-20' : 'z-10'}`}
                  style={{ left: x(at(c.startBeat)), width: handleHitWidth(gapPx(x(at(clips[i - 1].startBeat)), x(at(c.startBeat)), x(at(i + 1 < clips.length ? clips[i + 1].startBeat : clipEnd(c))))) }}
                >
                  <span className={`h-12 w-2.5 rounded-full border border-white shadow group-focus-visible:ring-2 group-focus-visible:ring-black ${i === selIdx ? 'w-3.5 bg-amber-500 ring-2 ring-amber-500' : 'bg-brand'}`} />
                </button>
              )
            )}
          </div>
          {ramps && (
            <div role="group" aria-label="Speed changes" className="relative border-t border-neutral-200 dark:border-neutral-800" style={{ height: 40 }}>
              <span className="absolute left-1 top-0 z-10 text-xs font-medium text-neutral-600 dark:text-neutral-400">Speed</span>
              {ramps.map((r) => (
                <span key={r.id} title={r.text} className="absolute top-3 h-6 overflow-hidden whitespace-nowrap rounded border border-neutral-600 bg-amber-100 px-1 text-xs leading-6 dark:bg-amber-900" style={{ left: x(r.startMs), width: Math.max(2, x(r.endMs) - x(r.startMs)) }}>
                  {r.text}
                </span>
              ))}
              {!ramps.length && <span className="absolute left-12 top-3 text-xs text-neutral-600 dark:text-neutral-400">Normal speed all the way.</span>}
            </div>
          )}
          {ghost && ghost.length > 0 && (
            <div aria-hidden className="relative border-t border-dashed border-neutral-500" style={{ height: 34 }}>
              {clipTimes(ghost, beats, offsetMs).map((tt, i) => (
                <span key={i} className="absolute top-1 h-[26px] overflow-hidden rounded border border-dashed border-neutral-600 bg-white/60 px-1 text-xs dark:bg-black/40" style={{ left: x(tt.startMs), width: Math.max(2, x(tt.endMs) - x(tt.startMs)) }}>
                  {i + 1}. {ghost[i].lenBeats}
                </span>
              ))}
            </div>
          )}
        </div>
        </div>
      </div>
      </div>

      {selIdx != null && !onSelect && (
        <div role="group" aria-label={`Nudge cut ${selIdx}`} className="grid gap-2 rounded-lg border-2 border-amber-500 p-2">
          <p className="text-base font-semibold tabular-nums" data-testid="cut-readout">
            Cut {selIdx}: {preciseClock(times[selIdx].startMs)} · bar {barBeat(clips[selIdx].startBeat, grid.downbeats).bar} beat {barBeat(clips[selIdx].startBeat, grid.downbeats).beat}
          </p>
          <div className="grid grid-cols-4 gap-2">
            <button type="button" className={nudgeBtn} aria-label="Cut one bar earlier" onClick={() => nudgeSel(-barBeats)}>◀◀ bar</button>
            <button type="button" className={nudgeBtn} aria-label="Cut one beat earlier" onClick={() => nudgeSel(-1)}>◀ beat</button>
            <button type="button" className={nudgeBtn} aria-label="Cut one beat later" onClick={() => nudgeSel(1)}>beat ▶</button>
            <button type="button" className={nudgeBtn} aria-label="Cut one bar later" onClick={() => nudgeSel(barBeats)}>bar ▶▶</button>
          </div>
          <button type="button" className={`${nudgeBtn} justify-self-start`} onClick={() => setSel(null)}>Done</button>
        </div>
      )}
      {selIdx == null && clips.length > 1 && !onSelect && <p className="text-xs text-neutral-600 dark:text-neutral-400">Tap a cut to select it, then nudge it by a beat or a bar.</p>}

      {/* zoom: thumb side, under the lanes */}
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1">
          <button type="button" onClick={() => zoom(fitZoom(spanMs, scroller.current?.clientWidth ?? 320))} className="min-h-11 rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700">Whole song</button>
          <button type="button" onClick={() => zoom(fitZoom((times.length ? times[times.length - 1].endMs : spanMs) + 500, scroller.current?.clientWidth ?? 320))} className="min-h-11 rounded-lg border border-neutral-300 px-3 text-sm dark:border-neutral-700">Fit Reel</button>
          <button
            type="button"
            aria-pressed={magnet}
            title="Snap on: edges jump to beats. Snap off: drag freely. Hold Alt (Option) while dragging to skip the snap."
            onClick={() => setMagnet(!magnet)}
            className={`min-h-11 rounded-lg border px-3 text-sm ${magnet ? 'border-brand bg-brand/10 font-medium' : 'border-neutral-300 dark:border-neutral-700'}`}
          >
            🧲 Snap {magnet ? 'on' : 'off'}
          </button>
          <span className="hidden text-xs text-neutral-600 sm:inline dark:text-neutral-400" data-testid="snap-hint">{magnet ? 'Hold Alt to drag freely' : 'Free drag (10 ms)'}</span>
        </span>
        <span className="flex items-center gap-1">
          <input type="range" aria-label="Zoom" min={0} max={100} step={1} value={Math.round(zoomToSlider(pxPerSec))} onChange={(e) => zoom(sliderToZoom(Number(e.target.value)))} className="hidden h-11 w-24 sm:block" />
          <button type="button" aria-label="Zoom out" onClick={() => zoom(pxPerSec / 1.5)} className="size-11 rounded-lg border border-neutral-300 text-lg dark:border-neutral-700">−</button>
          <button type="button" aria-label="Zoom in" onClick={() => zoom(pxPerSec * 1.5)} className="size-11 rounded-lg border border-neutral-300 text-lg dark:border-neutral-700">+</button>
        </span>
      </div>

      {/* minimap */}
      <div
        aria-hidden
        className="relative h-6 cursor-pointer overflow-hidden rounded border border-neutral-300 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900"
        onClick={(e) => {
          const el = scroller.current;
          if (!el) return;
          const r = e.currentTarget.getBoundingClientRect();
          el.scrollLeft = ((e.clientX - r.left) / r.width) * widthPx - el.clientWidth / 2 + half;
        }}
      >
        {times.map((tt, i) => <span key={i} className="absolute top-1 h-4 border-r border-white bg-neutral-500" style={{ left: `${x(tt.startMs) * miniScale}%`, width: `${(x(tt.endMs) - x(tt.startMs)) * miniScale}%` }} />)}
        {view && <span className="absolute top-0 h-full border-2 border-brand" style={{ left: `${viewLeft * miniScale}%`, width: `${view.clientWidth * miniScale}%` }} />}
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
