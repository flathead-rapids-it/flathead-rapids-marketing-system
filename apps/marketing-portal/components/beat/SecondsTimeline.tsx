'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useEffect, useRef, useState } from 'react';
import IdChip from '../IdChip';
import { nudgePlayhead, seekTimeAt } from '../../lib/timeline-edit';
import { useRulerScrub, type ScrubPhase } from './useRulerScrub';
import { MAX_PHOTO_MS, MIN_PHOTO_MS, PLAIN_DRAG_STEP_MS, PLAIN_STEP_MS, parseTrimMode, plainStarts, plainTrim, slideshowTotalMs, totalOutOfRange, type TrimMode } from '../../lib/reels';

export type SecondsPhoto = { id: string; name: string; thumbUrl: string | null };

const btn = 'min-h-11 min-w-11 rounded-lg border border-neutral-300 px-3 text-sm font-medium disabled:opacity-40 dark:border-neutral-700';
const secs = (ms: number) => (ms / 1000).toFixed(1);

/** Ruler step in seconds so ticks stay at least 48 px apart. */
const tickEvery = (pps: number) => [1, 2, 5, 10, 30].find((s) => s * pps >= 48) ?? 60;

/**
 * Timeline for photos with no song: a ruler in seconds, one block per photo, one handle on the end edge of each block.
 * Drag (pointer events, 0.1 s steps, Alt = free), or focus the handle and use the arrow keys (0.1 s, Shift = 1 s), or use the number box
 * and the Shorter/Longer buttons in the sheet. Esc during a drag puts it back. Undo and Redo (buttons, Ctrl+Z, Ctrl+Shift+Z) step through
 * the edits made here. Roll or Ripple is remembered like in the beat timeline. The list below stays as the other way in.
 * shortcut: the history lives in this component and is dropped when the number of photos changes; it is not saved in the draft.
 */
export default function SecondsTimeline({ photos, ms, fadeMs, onChange, playheadMs = null, onScrub }: { photos: SecondsPhoto[]; ms: number[]; fadeMs: number; onChange: (next: number[]) => void; playheadMs?: number | null; onScrub?: (ms: number, phase: ScrubPhase) => void }) {
  const [mode, setModeState] = useState<TrimMode>('roll');
  useEffect(() => {
    try { setModeState(parseTrimMode(localStorage.getItem('reel.trimMode'))); } catch { /* storage blocked: Roll */ }
  }, []);
  const setMode = (m: TrimMode) => {
    setModeState(m);
    try { localStorage.setItem('reel.trimMode', m); } catch { /* storage blocked */ }
  };
  const [hist, setHist] = useState<{ past: number[][]; future: number[][] }>({ past: [], future: [] });
  const past = hist.past.filter((h) => h.length === ms.length);
  const future = hist.future.filter((h) => h.length === ms.length);
  const [pps, setPps] = useState(40);
  const [sel, setSel] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ i: number; ms: number[] } | null>(null);
  const [note, setNote] = useState('');
  const start = useRef<{ i: number; x: number; ms: number[] } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const shown = drag?.ms ?? ms;
  const starts = plainStarts(shown, fadeMs);
  const total = slideshowTotalMs(shown, fadeMs);
  const last = shown.length - 1;
  const width = Math.max(1, total / 1000) * pps;
  const every = tickEvery(pps);
  const ticks = Array.from({ length: Math.floor(total / 1000 / every) + 1 }, (_, k) => k * every);
  // Click-to-seek: the ruler scrubs, the background of the photo lane jumps. No beats here, so it is always free (10 ms or one pixel).
  const timeAt = (p: { clientX: number }) => {
    const el = scroller.current;
    return seekTimeAt({ clientX: p.clientX, viewLeft: (el?.getBoundingClientRect().left ?? 0) + (el?.clientLeft ?? 0), scrollLeft: el?.scrollLeft ?? 0, pxPerSec: pps, maxMs: total });
  };
  const ruler = useRulerScrub(timeAt, onScrub);
  const headMs = Math.min(playheadMs ?? 0, total);
  function rulerKey(e: React.KeyboardEvent) {
    if (!onScrub || e.ctrlKey || e.metaKey) return;
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    const to = dir ? nudgePlayhead(headMs, dir, { maxMs: total, shift: e.shiftKey, alt: e.altKey }) : e.key === 'Home' ? 0 : e.key === 'End' ? total : null;
    if (to == null) return;
    e.preventDefault();
    e.stopPropagation();
    onScrub(to, 'end');
  }
  const sidx = sel != null && sel < shown.length ? sel : null;

  const apply = (i: number, want: number, step = PLAIN_STEP_MS, from = ms) => {
    const r = plainTrim(from, i, want, mode, fadeMs, step);
    setNote(r.blocked ?? '');
    return r.ms;
  };
  const commit = (next: number[]) => {
    if (!next.some((v, k) => v !== ms[k])) return;
    setHist({ past: [...past, ms].slice(-50), future: [] });
    onChange(next);
  };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setHist({ past: past.slice(0, -1), future: [ms, ...future] });
    setNote('');
    onChange(prev);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setHist({ past: [...past, ms], future: future.slice(1) });
    setNote('');
    onChange(next);
  };

  function down(e: React.PointerEvent, i: number) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { i, x: e.clientX, ms: ms };
    setSel(i);
    setDrag({ i, ms });
  }
  function move(e: React.PointerEvent) {
    const s = start.current;
    if (!s) return;
    setDrag({ i: s.i, ms: apply(s.i, s.ms[s.i] + ((e.clientX - s.x) / pps) * 1000, e.altKey ? 1 : PLAIN_DRAG_STEP_MS, s.ms) });
  }
  function up() {
    const d = drag;
    start.current = null;
    setDrag(null);
    if (d) commit(d.ms);
  }
  function cancel() {
    start.current = null;
    setDrag(null);
    setNote('');
  }
  function key(e: React.KeyboardEvent, i: number) {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (e.key === 'Escape' && start.current) return cancel();
    let want: number | null = null;
    if (d) want = ms[i] + d * (e.shiftKey ? 1000 : PLAIN_DRAG_STEP_MS);
    else if (e.key === 'Home') want = MIN_PHOTO_MS;
    else if (e.key === 'End') want = MAX_PHOTO_MS;
    if (want == null) return;
    e.preventDefault();
    commit(apply(i, want, PLAIN_DRAG_STEP_MS));
  }
  function sectionKey(e: React.KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.target as HTMLElement).tagName === 'INPUT') return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) undo();
    else if ((k === 'z' && e.shiftKey) || k === 'y') redo();
    else return;
    e.preventDefault();
  }

  return (
    <section aria-label="Photo timeline" className="grid min-w-0 gap-2" data-testid="seconds-timeline" onKeyDown={sectionKey}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <div role="group" aria-label="Trim" className="flex items-center gap-1">
          <span>Trim:</span>
          {(['ripple', 'roll'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`${btn} ${mode === m ? 'bg-brand text-white' : ''}`}>{m === 'ripple' ? 'Ripple' : 'Roll'}</button>
          ))}
        </div>
        <div role="group" aria-label="History" className="flex items-center gap-1">
          <button type="button" className={btn} disabled={!past.length} onClick={undo}>Undo</button>
          <button type="button" className={btn} disabled={!future.length} onClick={redo}>Redo</button>
        </div>
        <div role="group" aria-label="Zoom" className="flex items-center gap-1">
          <button type="button" aria-label="Zoom out" className={btn} disabled={pps <= 10} onClick={() => setPps((p) => Math.max(10, Math.round(p / 1.5)))}>−</button>
          <button type="button" aria-label="Zoom in" className={btn} disabled={pps >= 200} onClick={() => setPps((p) => Math.min(200, Math.round(p * 1.5)))}>+</button>
        </div>
        <p aria-live="polite" className={`ml-auto font-medium ${totalOutOfRange(total) ? 'text-red-700 dark:text-red-300' : ''}`}>
          {drag ? `${secs(shown[drag.i])} s · ` : ''}Total {secs(total)} s{totalOutOfRange(total) ? ' (must be 3 to 90 s)' : ''}
        </p>
      </div>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">
        Drag the white bar at the end of a photo to change its time ({mode === 'ripple' ? 'later photos move and the Reel gets longer or shorter' : 'the next photo takes the difference, the Reel stays the same length'}). Drag snaps to 0.1 s; hold Alt to drag freely. Or focus the bar and use the arrow keys. Each photo is {MIN_PHOTO_MS / 1000} to {MAX_PHOTO_MS / 1000} s.
      </p>
      {note && <p role="status" className="text-sm text-amber-900 dark:text-amber-100">{note}</p>}
      <div ref={scroller} className="min-w-0 overflow-x-auto pb-2 [touch-action:pan-x_pan-y]" data-testid="seconds-scroller">
        <div className="relative" style={{ width: width + 44 }}>
          {onScrub && (
            <span aria-hidden data-testid="playhead" className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-red-600" style={{ left: (headMs / 1000) * pps }}>
              <span data-testid="playhead-time" className="absolute left-0.5 top-0 whitespace-nowrap rounded-br bg-red-600 px-1 text-xs font-medium tabular-nums text-white">{(headMs / 1000).toFixed(2)} s</span>
            </span>
          )}
          <div
            className={`relative border-b border-neutral-300 text-[10px] text-neutral-600 dark:border-neutral-700 dark:text-neutral-400 ${onScrub ? 'h-11 cursor-pointer touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2' : 'h-6'}`}
            {...(onScrub
              ? {
                  role: 'slider',
                  tabIndex: 0,
                  'aria-label': 'Playhead. Click to jump, drag to scrub, arrow keys to nudge.',
                  'aria-valuemin': 0,
                  'aria-valuemax': Math.round(total),
                  'aria-valuenow': Math.round(headMs),
                  'aria-valuetext': `${(headMs / 1000).toFixed(2)} seconds of ${secs(total)}`,
                  onKeyDown: rulerKey,
                  ...ruler,
                }
              : { 'aria-hidden': true })}
          >
            {ticks.map((t) => (
              <span key={t} className="absolute top-0 h-full border-l border-neutral-400 pl-1" style={{ left: t * pps }}>{t} s</span>
            ))}
          </div>
          <div
            className="relative mt-1 h-20"
            onClick={onScrub ? (e) => { if (e.target === e.currentTarget) onScrub(timeAt(e), 'end'); } : undefined}
          >
            {shown.map((v, i) => {
              const p = photos[i];
              const w = Math.max(8, (v - (i < last ? fadeMs : 0)) * (pps / 1000));
              return (
                <div key={`${p?.id ?? i}-${i}`} className="absolute top-0 h-full" style={{ left: starts[i] * (pps / 1000), width: w }}>
                  <button
                    type="button"
                    aria-pressed={sel === i}
                    aria-label={`Photo ${i + 1}, ${p?.name ?? 'photo'}, ${secs(v)} s`}
                    onClick={() => setSel(i)}
                    className={`relative size-full overflow-hidden rounded-md border-2 bg-neutral-200 dark:bg-neutral-800 ${sel === i ? 'border-amber-500' : 'border-neutral-400 dark:border-neutral-600'}`}
                  >
                    {p?.thumbUrl && <img src={p.thumbUrl} alt="" loading="lazy" draggable={false} className="absolute inset-0 size-full object-cover opacity-80" />}
                    <span className="absolute bottom-0 left-0 rounded-tr bg-black/70 px-1 text-xs tabular-nums text-white">{i + 1} · {secs(v)} s</span>
                  </button>
                  <div
                    role="slider"
                    tabIndex={0}
                    aria-label={`End of photo ${i + 1}`}
                    aria-orientation="horizontal"
                    aria-valuemin={MIN_PHOTO_MS}
                    aria-valuemax={MAX_PHOTO_MS}
                    aria-valuenow={v}
                    aria-valuetext={`${secs(v)} seconds`}
                    onPointerDown={(e) => down(e, i)}
                    onPointerMove={move}
                    onPointerUp={up}
                    onPointerCancel={cancel}
                    onKeyDown={(e) => key(e, i)}
                    onFocus={() => setSel(i)}
                    className="group absolute -right-[22px] top-0 z-10 flex h-full w-11 cursor-ew-resize touch-none items-center justify-center outline-none"
                  >
                    <span className="h-3/4 w-2 rounded-full border border-neutral-500 bg-white shadow group-focus-visible:ring-2 group-focus-visible:ring-brand" />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {sidx != null && (
        <div role="region" aria-label={`Photo ${sidx + 1}`} data-testid="seconds-sheet" className="flex flex-wrap items-center gap-2 rounded-lg border-2 border-amber-500 p-2 text-sm">
          <span className="min-w-0 flex-1 truncate font-semibold">{sidx + 1}. {photos[sidx]?.name ?? 'Photo'}</span>
          {photos[sidx] && <IdChip id={photos[sidx].id} label="Photo ID" />}
          <button type="button" className={btn} onClick={() => commit(apply(sidx, ms[sidx] - PLAIN_STEP_MS))}>Shorter</button>
          <label className="flex items-center gap-1">
            <span className="sr-only">Seconds for photo {sidx + 1}</span>
            <input
              key={`${sidx}-${ms[sidx]}`}
              type="number"
              inputMode="decimal"
              step={0.5}
              min={MIN_PHOTO_MS / 1000}
              max={MAX_PHOTO_MS / 1000}
              defaultValue={(ms[sidx] / 1000).toString()}
              onBlur={(e) => Number.isFinite(e.currentTarget.valueAsNumber) && commit(apply(sidx, e.currentTarget.valueAsNumber * 1000, 1))}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              className="min-h-11 w-20 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900"
            />
            s
          </label>
          <button type="button" className={btn} onClick={() => commit(apply(sidx, ms[sidx] + PLAIN_STEP_MS))}>Longer</button>
        </div>
      )}
    </section>
  );
}
