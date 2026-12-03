'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useEffect, useMemo, useState } from 'react';
import { useApi } from './Shell';
import Wait from './Wait';
import BeatTimeline from './beat/BeatTimeline';
import ReelPreviewPane from './ReelPreviewPane';
import { beatSlideshowProblems, slideshowBeatBody } from '../lib/beat-plan';
import { ApiError, type BeatBody, type BeatGridData } from '../lib/api';
import {
  SNAP_LABEL, barBeat, clampCustom, clipTimes, commit, cutOnDrop, dropTimes, lengthToReachDrop, reorderPhotos, redo, setLength, snapBeats, startHistory, totalMs, undo, type BeatClip, type SnapUnit,
} from '../lib/beat-grid';
import {
  DEFAULT_PHOTO_MS, MAX_PHOTO_MS, MIN_PHOTO_MS, MOTION_LABEL, STYLE_LABEL, beatClipsToPhotoMs, cropsToSend, defaultFadeMs, evenClips, fixedPlan, medianBeatMs, planRequest, planToClips, slideshowProblems,
  slideshowTotalMs, totalOutOfRange, type Crop, type Motion, type Photo, type Style,
} from '../lib/reels';

export type SlideshowResult = { photos: Photo[]; photoMs: number[]; fadeMs: number; motion: Motion; problems: string[]; totalMs: number; beat: BeatBody | null; crops: Record<string, Crop> };

/** Where to start from when a finished Reel is re-opened (see lib/reel-reopen.ts). */
export type SlideshowInitial = { clips: BeatClip[] | null; photoMs: number[] | null; motion: Motion; fadeMs: number; crops: Record<string, Crop> };

const btn = 'min-h-11 min-w-11 rounded-lg border border-neutral-300 px-3 font-medium disabled:opacity-40 dark:border-neutral-700';

/**
 * Step 3 for photos. With a beat grid: the beat timeline (snap, Auto-fit, List view, undo).
 * Without a track: a list with seconds per photo. Reports the order and times upward.
 */
export default function SlideshowTimeline({ photos, grid, offsetMs, songUrl, volume, initial, onResult }: { photos: Photo[]; grid: BeatGridData | null; offsetMs: number; /** Preview link of the song, or null. */ songUrl: string | null; /** 0 to 1. */ volume: number; initial?: SlideshowInitial | null; onResult: (r: SlideshowResult) => void }) {
  const api = useApi();
  const byId = useMemo(() => Object.fromEntries(photos.map((p) => [p.variantId, p])), [photos]);
  const ids = useMemo(() => photos.map((p) => p.variantId), [photos]);
  const [tab, setTab] = useState<'timeline' | 'list'>('timeline');
  const [snapUnit, setSnapUnit] = useState<SnapUnit>('2');
  const [custom, setCustom] = useState(3);
  const [ripple, setRipple] = useState(false);
  const [fadeMs, setFadeMs] = useState(() => initial?.fadeMs ?? defaultFadeMs(medianBeatMs(grid?.beats_ms ?? [])));
  const [motion, setMotion] = useState<Motion>(initial?.motion ?? 'zoom_in');
  const [style, setStyle] = useState<Style>('calm');
  const [target, setTarget] = useState('');
  const [fitOpen, setFitOpen] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [ghost, setGhost] = useState<BeatClip[] | null>(null);
  const [planNotes, setPlanNotes] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [announce, setAnnounce] = useState('');
  const [fixed, setFixed] = useState<{ id: string; ms: number }[]>(() => ids.map((id, i) => ({ id, ms: initial?.photoMs?.[i] ?? DEFAULT_PHOTO_MS })));
  const [crops, setCrops] = useState<Record<string, Crop>>(() => initial?.crops ?? {});
  const [hist, setHist] = useState(() => startHistory<BeatClip[]>(grid ? (initial?.clips && initial.clips.every((c) => ids.includes(c.photoId)) ? initial.clips : initialClips(ids, grid)) : []));
  const clips = hist.present;
  const snap = { unit: snapUnit, custom };
  const [head, setHead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const setCrop = (id: string, c: Crop | null) => setCrops((m) => { const { [id]: _drop, ...rest } = m; void _drop; return c ? { ...rest, [id]: c } : rest; });

  const beats = grid?.beats_ms ?? [];

  // Result for the builder.
  const result = useMemo<SlideshowResult>(() => {
    if (grid) {
      const photoMs = beatClipsToPhotoMs(clips, beats, offsetMs, fadeMs);
      return { photos: clips.map((c) => byId[c.photoId]).filter(Boolean), photoMs, fadeMs, motion, problems: beatSlideshowProblems(clips.length, totalMs(clips, beats, offsetMs)), totalMs: totalMs(clips, beats, offsetMs), beat: slideshowBeatBody(grid, clips, style, { unit: snapUnit, custom }, offsetMs, fadeMs, motion), crops: cropsToSend(clips.map((c) => byId[c.photoId]).filter(Boolean), crops) };
    }
    const photoMs = fixed.map((f) => f.ms);
    return { photos: fixed.map((f) => byId[f.id]).filter(Boolean), photoMs, fadeMs, motion, problems: slideshowProblems(photoMs, fadeMs), totalMs: slideshowTotalMs(photoMs, fadeMs), beat: null, crops: cropsToSend(fixed.map((f) => byId[f.id]).filter(Boolean), crops) };
  }, [grid, clips, beats, offsetMs, fadeMs, motion, fixed, byId, style, snapUnit, custom, crops]);

  // What the preview draws: the beat plan, or a plain plan from seconds per photo.
  const previewPlan = useMemo(() => result.beat?.plan ?? (result.photos.length ? fixedPlan(result.photos, result.photoMs, fadeMs, motion) : null), [result, fadeMs, motion]);
  const startsMs = useMemo(() => (grid ? clipTimes(clips, beats, offsetMs).map((t) => t.startMs) : (previewPlan as ReturnType<typeof fixedPlan> | null)?.clips.map((c) => Math.round((c.start_frame * 1000) / 30)) ?? []), [grid, clips, beats, offsetMs, previewPlan]);
  useEffect(() => onResult(result), [result, onResult]);

  const edit = (next: BeatClip[], text: string) => {
    setHist((h) => commit(h, next));
    setAnnounce(text);
    setMessage('');
  };

  const drops = useMemo(() => (grid ? dropTimes(grid, offsetMs) : []), [grid, offsetMs]);

  /** `secs` overrides the length box. `dropMs` (Reel time) is checked afterwards: a cut should land on it. */
  async function fit(secs?: number, dropMs?: number) {
    if (!grid) return;
    setPlanning(true);
    setMessage('');
    setPlanNotes([]);
    try {
      const want = secs ?? Number(target);
      const plan = await api.planReel(planRequest(grid, ids, style, snap, offsetMs, want > 0 ? Math.round(want * 1000) : undefined));
      const notes = [...plan.errors, ...plan.warnings].map((m) => m.message);
      if (plan.errors.length) setGhost(null);
      else {
        const sug = planToClips(plan, ids);
        setGhost(sug);
        if (dropMs != null) notes.push(cutOnDrop(clipTimes(sug, beats, offsetMs), dropMs) ? 'A cut lands on the drop.' : 'No cut landed on the drop. Move a cut onto it by hand, or try another style.');
      }
      setPlanNotes(notes);
    } catch (e) {
      setGhost(null);
      setMessage(e instanceof ApiError ? e.message : 'Auto-fit did not work. You can still set the cuts by hand.');
    } finally {
      setPlanning(false);
    }
  }

  const accept = () => {
    if (!ghost?.length) return;
    edit(ghost, `Auto-fit accepted. ${ghost.length} photos.`);
    setGhost(null);
    setFitOpen(false);
  };

  const step = grid ? snapBeats(snap, grid.downbeats) : 1;
  const where = (i: number) => (grid ? barBeat(clips[i].startBeat, grid.downbeats) : { bar: 0, beat: 0 });

  function onKeys(e: React.KeyboardEvent) {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      setHist((h) => (e.shiftKey ? redo(h) : undo(h)));
    } else if (e.key === 'a' || e.key === 'A') setFitOpen(true);
  }

  const movePhoto = (i: number, d: number) => {
    if (grid) edit(reorderPhotos(clips, i, i + d), `Photo moved to place ${i + d + 1}.`);
    else
      setFixed((f) => {
        const j = i + d;
        if (j < 0 || j >= f.length) return f;
        const n = [...f];
        [n[i], n[j]] = [n[j], n[i]];
        return n;
      });
  };

  const total = result.totalMs;
  return (
    <div className="grid gap-3" onKeyDown={onKeys}>
      <ReelPreviewPane
        photos={result.photos}
        startsMs={startsMs}
        plan={previewPlan}
        beatMs={medianBeatMs(beats)}
        crops={crops}
        onCrop={setCrop}
        audioUrl={songUrl}
        songOffsetMs={offsetMs}
        volume={volume}
        onHead={setHead}
        onPlaying={setPlaying}
      />
      <div className="flex flex-wrap items-center gap-2">
        {grid && (
          <div role="tablist" aria-label="Edit as" className="flex gap-1">
            {(['timeline', 'list'] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} type="button" onClick={() => setTab(t)} className={`${btn} ${tab === t ? 'bg-brand text-white' : ''}`}>
                {t === 'timeline' ? 'Timeline' : 'List'}
              </button>
            ))}
          </div>
        )}
        {grid && (
          <>
            <button type="button" onClick={() => setFitOpen((o) => !o)} aria-expanded={fitOpen} className={btn}>Fit to beat (A)</button>
            <button type="button" disabled={!hist.past.length} onClick={() => setHist(undo)} className={btn}>Undo</button>
            <button type="button" disabled={!hist.future.length} onClick={() => setHist(redo)} className={btn}>Redo</button>
          </>
        )}
        <p aria-live="polite" className={`ml-auto text-sm font-medium ${totalOutOfRange(total) ? 'text-red-700 dark:text-red-300' : ''}`}>
          Total {(total / 1000).toFixed(1)} s{totalOutOfRange(total) ? ' (must be 3 to 90 s)' : ''}
        </p>
      </div>

      {grid && fitOpen && (
        <div role="region" aria-label="Fit to beat" className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-sm">
              Style
              <select value={style} onChange={(e) => setStyle(e.target.value as Style)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
                {(Object.keys(STYLE_LABEL) as Style[]).map((s) => <option key={s} value={s}>{STYLE_LABEL[s]}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Length in seconds (empty = use all photos)
              <input inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value.replace(/[^\d]/g, '').slice(0, 2))} className="min-h-11 w-24 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
            </label>
            <button type="button" disabled={planning} onClick={() => void fit()} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-50">{planning ? 'Working…' : 'Suggest cuts'}</button>
          </div>
          {drops.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {drops.slice(0, 2).map((d, n) => (
                <button key={d} type="button" disabled={planning} onClick={() => { const secs = lengthToReachDrop(d); setTarget(String(secs)); void fit(secs, d); }} className={btn}>
                  Reach the {n === 0 ? 'first' : 'second'} drop ({(d / 1000).toFixed(1)} s)
                </button>
              ))}
              <span className="text-xs text-neutral-600 dark:text-neutral-400">Sets the length so a cut lands on the drop, then suggests cuts.</span>
            </div>
          )}
          {planNotes.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-900 dark:text-amber-100">{planNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          {ghost && (
            <div className="flex flex-wrap gap-2">
              <span className="self-center text-sm">The dashed row on the timeline is the suggestion.</span>
              <button type="button" onClick={accept} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white">Accept</button>
              <button type="button" onClick={() => { accept(); setTab('timeline'); }} className={btn}>Accept and edit</button>
              <button type="button" onClick={() => setGhost(null)} className={btn}>Discard</button>
            </div>
          )}
        </div>
      )}

      <Wait active={planning} message="Working out the cuts" usually="About 5 s." />
      {message && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{message}</p>}
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>

      {grid && grid.confidence.label === 'low' && (
        <div role="alert" className="grid gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          Cuts may not land on the beat.
          <span className="text-xs">Try a different snap size, or pick another track.</span>
        </div>
      )}

      {grid && tab === 'timeline' && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2">
              Snap
              <select value={snapUnit} onChange={(e) => setSnapUnit(e.target.value as SnapUnit)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
                {(Object.keys(SNAP_LABEL) as SnapUnit[]).map((u) => <option key={u} value={u}>{SNAP_LABEL[u]}</option>)}
              </select>
            </label>
            {snapUnit === 'custom' && (
              <label className="flex items-center gap-2">
                Beats
                <input type="number" min={1} max={16} value={custom} onChange={(e) => setCustom(clampCustom(Number(e.target.value)))} className="min-h-11 w-20 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
              </label>
            )}
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={ripple} onChange={(e) => setRipple(e.target.checked)} className="size-5" /> Ripple (move later cuts too)
            </label>
          </div>
          <BeatTimeline playheadMs={head} playing={playing} grid={grid} offsetMs={offsetMs} clips={clips} photos={Object.fromEntries(photos.map((p) => [p.variantId, { name: p.name, thumbUrl: p.thumbUrl }]))} ghost={ghost} windowMs={result.totalMs} snap={snap} ripple={ripple} onChange={edit} onBlocked={setMessage} />
          <p className="text-xs text-neutral-600 dark:text-neutral-400">Drag a cut, or focus it and use the arrow keys (Shift = one bar, Home and End = the limits). Stars mark good places to cut. Pinch zoom is not built yet: use the zoom buttons or Whole song. The box shows the part of the song the Reel uses. Instagram starts the track at 0:00 (not yet checked) and cannot start it later, so the Reel always uses the start of the song.</p>
        </>
      )}

      {(!grid || tab === 'list') && (
        <ol className="grid gap-2">
          {(grid ? clips.map((c) => ({ id: c.photoId })) : fixed).map((row, i) => {
            const p = byId[row.id];
            const tt = grid ? clipTimes(clips, beats, offsetMs)[i] : null;
            return (
              <li key={`${row.id}-${i}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 p-2 dark:border-neutral-800">
                {p?.thumbUrl ? <img src={p.thumbUrl} alt="" className="h-14 w-10 rounded object-cover" /> : <span className="h-14 w-10 rounded bg-neutral-100 dark:bg-neutral-900" />}
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block truncate font-medium">{i + 1}. {p?.name ?? 'Photo'}</span>
                  <span className="block text-xs text-neutral-600 dark:text-neutral-400">
                    {grid && tt ? `Starts ${(tt.startMs / 1000).toFixed(1)} s (bar ${where(i).bar}, beat ${where(i).beat}), ${((tt.endMs - tt.startMs) / 1000).toFixed(1)} s` : `${(fixed[i].ms / 1000).toFixed(1)} s`}
                  </span>
                </span>
                <span className="flex items-center gap-1" role="group" aria-label={`Length of photo ${i + 1}`}>
                  <button type="button" aria-label="Shorter" className={btn} onClick={() => (grid ? shorten(i, -1) : setFixed((f) => f.map((x, k) => (k === i ? { ...x, ms: Math.max(MIN_PHOTO_MS, x.ms - 500) } : x))))}>−</button>
                  <span className="min-w-16 text-center text-sm">{grid ? `${clips[i].lenBeats} ${clips[i].lenBeats === 1 ? 'beat' : 'beats'}` : `${(fixed[i].ms / 1000).toFixed(1)} s`}</span>
                  <button type="button" aria-label="Longer" className={btn} onClick={() => (grid ? shorten(i, 1) : setFixed((f) => f.map((x, k) => (k === i ? { ...x, ms: Math.min(MAX_PHOTO_MS, x.ms + 500) } : x))))}>+</button>
                </span>
                <span className="flex gap-1">
                  <button type="button" aria-label={`Move photo ${i + 1} up`} disabled={i === 0} onClick={() => movePhoto(i, -1)} className={btn}>↑</button>
                  <button type="button" aria-label={`Move photo ${i + 1} down`} disabled={i === photos.length - 1} onClick={() => movePhoto(i, 1)} className={btn}>↓</button>
                </span>
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap gap-3 text-sm">
        <label className="grid gap-1">
          Motion
          <select value={motion} onChange={(e) => setMotion(e.target.value as Motion)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
            {(Object.keys(MOTION_LABEL) as Motion[]).map((m) => <option key={m} value={m}>{MOTION_LABEL[m]}</option>)}
          </select>
        </label>
        <label className="grid gap-1">
          Fade (ms)
          <input type="number" min={0} max={1000} step={10} value={fadeMs} onChange={(e) => setFadeMs(Math.min(1000, Math.max(0, Math.round(Number(e.target.value) || 0))))} className="min-h-11 w-24 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
        </label>
      </div>

      {result.problems.length > 0 && (
        <ul role="alert" className="list-disc rounded-md bg-red-50 p-3 pl-7 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {result.problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
    </div>
  );

  function shorten(i: number, d: number) {
    const r = setLength(clips, i, clips[i].lenBeats + d * step, beats.length);
    if (r.blocked) return setMessage(r.blocked);
    edit(r.clips, `Photo ${i + 1} is now ${r.clips[i].lenBeats} beats.`);
  }
}

/** Even clips: 4 beats each from the first steady beat, fewer if the track data is short. */
function initialClips(ids: string[], grid: BeatGridData): BeatClip[] {
  const first = Math.min(grid.first_stable_beat_idx, Math.max(0, grid.beats_ms.length - 2));
  const room = grid.beats_ms.length - 1 - first;
  const per = Math.max(1, Math.min(4, Math.floor(room / Math.max(1, ids.length))));
  return evenClips(ids, per, first);
}
