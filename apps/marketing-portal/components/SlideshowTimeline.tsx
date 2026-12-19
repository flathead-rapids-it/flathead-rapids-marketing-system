'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from './Shell';
import Wait from './Wait';
import { BusyButton } from './ui';
import { useReveal } from './useReveal';
import { REVEAL_MARGIN } from '../lib/scroll';
import BeatTimeline from './beat/BeatTimeline';
import SecondsTimeline from './beat/SecondsTimeline';
import IdChip from './IdChip';
import ReelPreviewPane, { Sheet, useEditorLayout, type PreviewPaneHandle } from './ReelPreviewPane';
import { beatSlideshowProblems, pacedClips, slideshowBeatBody } from '../lib/beat-plan';
import { ApiError, type BeatBody, type BeatGridData } from '../lib/api';
import {
  CONFIDENCE_TEXT, SNAP_LABEL, barBeat, fmtBeats, clampCustom, clipEnd, clipTimes, gridSummary, nudgeCut, preciseClock, commit, cutOnDrop, dropTimes, lengthToReachDrop, reorderPhotos, redo, setLength, snapBeats, startHistory, totalMs, undo, type BeatClip, type SnapUnit,
} from '../lib/beat-grid';
import { parseView } from '../lib/reel-draft';
import { framesToSend, motionAsMove, withFrames, type FramesMove } from '../lib/reel-frames';
import type { Overlay } from '../lib/reel-overlays';
import { MAX_OVERLAYS } from '../lib/reel-overlays';
import OverlayDesk from './reel/OverlayDesk';
import OverlayPanel from './reel/OverlayPanel';
import StampTray from './reel/StampTray';
import { useOverlayArt } from './reel/useOverlayArt';
import { useOverlayEditor } from './reel/useOverlayEditor';
import ClipMotionPanel from './reel/ClipMotionPanel';
import LookRow, { useLookInUrl } from './reel/LookRow';
import { initialLook, type LookName, type PhotoLooks } from '../lib/reel-look';
import { setParams } from '../lib/deeplink';
import { deleteKeyApplies, editCap, resolveSel, setLengthCapped } from '../lib/timeline-fixes';
import { endLimit, lenForSeconds, moveClip, nearestBeat, removeClip, swapPhotos, trimEdge } from '../lib/timeline-edit';
import {
  DEFAULT_PHOTO_MS, FADE_CHOICES, MAX_PHOTO_MS, MIN_PHOTO_MS, MOTION_LABEL, STYLE_LABEL, beatClipsToPhotoMs, cropsToSend, defaultFadeMs, fixedPlan, medianBeatMs, planRequest, planToClips, slideshowProblems,
  slideshowTotalMs, totalOutOfRange, type Crop, type Motion, type Photo, type Style,
} from '../lib/reels';

export type SlideshowResult = { photos: Photo[]; photoMs: number[]; fadeMs: number; motion: Motion; problems: string[]; totalMs: number; beat: BeatBody | null; crops: Record<string, Crop>; frames: Record<string, FramesMove>; overlays: Overlay[]; look: LookName; looks: PhotoLooks };

/** Where to start from when a finished Reel is re-opened (see lib/reel-reopen.ts). */
export type SlideshowInitial = { clips: BeatClip[] | null; photoMs: number[] | null; motion: Motion; fadeMs: number; crops: Record<string, Crop>; frames?: Record<string, FramesMove>; overlays?: Overlay[]; look?: LookName; looks?: PhotoLooks };

const btn = 'min-h-11 min-w-11 rounded-lg border border-neutral-300 px-3 font-medium disabled:opacity-40 dark:border-neutral-700';
const tight = 'min-h-11 min-w-0 rounded-lg border border-neutral-300 px-1 text-sm font-medium disabled:opacity-40 dark:border-neutral-700';
type PhoneSheet = 'photos' | 'list' | 'motion' | 'more' | 'fit' | null;

/**
 * Step 3 for photos. With a beat grid: the beat timeline (snap, Auto-fit, List view, undo).
 * Without a track: a list with seconds per photo. Reports the order and times upward.
 */
export default function SlideshowTimeline({ photos, grid, offsetMs, songUrl, volume, initial, onResult, onEditorMode, moodStyle }: { /** Style and cut rate from the song's mood. Only set while the "mood style" switch is on. */ moodStyle?: { style: Style; snap: SnapUnit } | null; photos: Photo[]; grid: BeatGridData | null; offsetMs: number; /** Preview link of the song, or null. */ songUrl: string | null; /** 0 to 1. */ volume: number; initial?: SlideshowInitial | null; onResult: (r: SlideshowResult) => void; /** Told when the phone editor (pinned stage, timeline, bottom toolbar) is on, so the page can hide its own bars. */ onEditorMode?: (on: boolean) => void }) {
  const api = useApi();
  const byId = useMemo(() => Object.fromEntries(photos.map((p) => [p.variantId, p])), [photos]);
  const ids = useMemo(() => photos.map((p) => p.variantId), [photos]);
  const [tab, setTab] = useState<'timeline' | 'list'>('timeline');
  const [snapUnit, setSnapUnit] = useState<SnapUnit>(moodStyle?.snap ?? '2');
  const [custom, setCustom] = useState(3);
  // Trim mode for the cuts between photos: Roll (the neighbour absorbs the change, total stays) or Ripple (later photos shift). Remembered on this device.
  const [ripple, setRippleState] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem('reel.trimMode') === 'ripple') setRippleState(true);
    } catch { /* storage blocked: keep the default */ }
  }, []);
  const setRipple = (on: boolean) => {
    setRippleState(on);
    try { localStorage.setItem('reel.trimMode', on ? 'ripple' : 'roll'); } catch { /* storage blocked */ }
  };
  // The selected photo: its index and its id. After Undo or a move the index can point at another photo, so `ci` is found again by id.
  const [clipSelRaw, setClipSelRaw] = useState<{ i: number; id: string } | null>(null);
  // The view lives in the address (?clip=<photo id>&t=<ms>&zoom=<px/s>), so a reload or a shared link lands in the same place.
  const [view0] = useState(() => (typeof window === 'undefined' ? { clip: null, t: null, zoom: null, panel: null } : parseView(window.location.search)));
  const [hintGone, setHintGone] = useState(true); // shown once per device; read after mount to match the server render
  useEffect(() => {
    try { if (!localStorage.getItem('reel.timelineHint')) setHintGone(false); } catch { /* storage blocked: no hint */ }
  }, []);
  const [missingClip, setMissingClip] = useState<string | null>(null);
  const restored = useRef(false);
  const [fadeMs, setFadeMs] = useState(() => initial?.fadeMs ?? defaultFadeMs(medianBeatMs(grid?.beats_ms ?? [])));
  const [motion, setMotion] = useState<Motion>(initial?.motion ?? 'zoom_in');
  const [style, setStyle] = useState<Style>(moodStyle?.style ?? 'calm');
  // Mood style only sets the two controls. It never moves a clip, so a switch flipped mid-edit loses nothing.
  useEffect(() => {
    if (!moodStyle) return;
    setStyle(moodStyle.style);
    setSnapUnit(moodStyle.snap);
  }, [moodStyle?.style, moodStyle?.snap]); // eslint-disable-line react-hooks/exhaustive-deps
  const [target, setTarget] = useState('');
  const [fitOpen, setFitOpen] = useState(false);
  const [planning, setPlanning] = useState(false);
  /** Which button started the slow fit: 'cuts' or 'd<ms>' for a drop button. Only that one shows the spinner. */
  const [busyKey, setBusyKey] = useState<string | null>(null);
  /** Counts finished suggestions; a click sets it, so the timeline is scrolled into view (never on first render). */
  const [ghostTick, setGhostTick] = useState(0);
  const timelineRef = useRef<HTMLDivElement>(null);
  useReveal(timelineRef, ghostTick, { focus: false });
  const [ghost, setGhost] = useState<BeatClip[] | null>(null);
  const [planNotes, setPlanNotes] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [announce, setAnnounce] = useState('');
  const [fixed, setFixed] = useState<{ id: string; ms: number }[]>(() => ids.map((id, i) => ({ id, ms: initial?.photoMs?.[i] ?? DEFAULT_PHOTO_MS })));
  const [crops, setCrops] = useState<Record<string, Crop>>(() => initial?.crops ?? {});
  const [frames, setFrames] = useState<Record<string, FramesMove>>(() => initial?.frames ?? {});
  // The look (?look=) and a look per photo (not in the address: the maker keeps it in the draft).
  const [look, setLook] = useState<LookName>(() => initialLook(typeof window === 'undefined' ? '' : window.location.search, initial?.look));
  const [looks, setLooks] = useState<PhotoLooks>(() => initial?.looks ?? {});
  useLookInUrl(look);
  const [lookBusy, setLookBusy] = useState(false);
  const [motionId, setMotionId] = useState<string | null>(() => (view0.panel === 'motion' && view0.clip && ids.includes(view0.clip) ? view0.clip : null)); // ?clip=<photo>&panel=motion
  const [hist, setHist] = useState(() => startHistory<BeatClip[]>(grid ? (initial?.clips && initial.clips.every((c) => ids.includes(c.photoId)) ? initial.clips : pacedClips(ids, grid, moodStyle?.style ?? 'calm')) : []));
  const clips = hist.present;
  const snap = { unit: snapUnit, custom };
  const [head, setHead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const layout = useEditorLayout();
  const phone = layout !== 'wide';
  // The Reel-level Motion sheet (where the Look lives) is kept in the address as ?panel=look, so a reload or a shared link opens it on a phone.
  const [sheet, setSheet] = useState<PhoneSheet>(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('panel') === 'look' ? 'motion' : null));
  useEffect(() => {
    if (sheet === 'motion') setParams({ panel: 'look' });
    else if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('panel') === 'look') setParams({ panel: null });
  }, [sheet]);
  const [sel, setSel] = useState<number | null>(null);
  const pane = useRef<PreviewPaneHandle>(null);
  // Click or drag on the desktop ruler. A drag pauses the song (so it does not restart at every move), follows with the picture, and plays on from where it ends if it was playing.
  const resumeAfterScrub = useRef(false);
  const scrub = (ms: number, phase: 'start' | 'move' | 'end') => {
    if (phase === 'start') { resumeAfterScrub.current = playing; pane.current?.pause(); return pane.current?.seek(ms); }
    pane.current?.seek(ms);
    if (phase === 'end' && resumeAfterScrub.current) { resumeAfterScrub.current = false; pane.current?.play(ms); }
  };
  useEffect(() => {
    onEditorMode?.(phone);
  }, [phone, onEditorMode]);
  useEffect(() => () => onEditorMode?.(false), [onEditorMode]);
  const setCrop = (id: string, c: Crop | null) => setCrops((m) => { const { [id]: _drop, ...rest } = m; void _drop; return c ? { ...rest, [id]: c } : rest; });

  const beats = useMemo(() => grid?.beats_ms ?? [], [grid]);

  // Result for the builder.
  const result = useMemo<Omit<SlideshowResult, 'overlays' | 'look' | 'looks'>>(() => {
    if (grid) {
      const photoMs = beatClipsToPhotoMs(clips, beats, offsetMs, fadeMs);
      return { photos: clips.map((c) => byId[c.photoId]).filter(Boolean), photoMs, fadeMs, motion, problems: beatSlideshowProblems(clips.length, totalMs(clips, beats, offsetMs)), totalMs: totalMs(clips, beats, offsetMs), beat: withFrames(slideshowBeatBody(grid, clips, style, { unit: snapUnit, custom }, offsetMs, fadeMs, motion), frames), crops: cropsToSend(clips.map((c) => byId[c.photoId]).filter(Boolean), crops), frames: framesToSend(ids, frames) };
    }
    const photoMs = fixed.map((f) => f.ms);
    return { photos: fixed.map((f) => byId[f.id]).filter(Boolean), photoMs, fadeMs, motion, problems: slideshowProblems(photoMs, fadeMs), totalMs: slideshowTotalMs(photoMs, fadeMs), beat: null, crops: cropsToSend(fixed.map((f) => byId[f.id]).filter(Boolean), crops), frames: framesToSend(ids, frames) };
  }, [grid, clips, beats, offsetMs, fadeMs, motion, fixed, byId, ids, style, snapUnit, custom, crops, frames]);

  // What the preview draws: the beat plan, or a plain plan from seconds per photo.
  const previewPlan = useMemo(() => result.beat?.plan ?? (result.photos.length ? fixedPlan(result.photos, result.photoMs, fadeMs, motion, frames) : null), [result, fadeMs, motion, frames]);
  const startsMs = useMemo(() => (grid ? clipTimes(clips, beats, offsetMs).map((t) => t.startMs) : (previewPlan as ReturnType<typeof fixedPlan> | null)?.clips.map((c) => Math.round((c.start_frame * 1000) / 30)) ?? []), [grid, clips, beats, offsetMs, previewPlan]);
  // Stamps, text, logos and frames. `ed.list` is live; `committed` follows a moment after the last change and goes up with the result.
  const [committed, setCommitted] = useState<Overlay[]>(() => initial?.overlays ?? []);
  const ed = useOverlayEditor({ initial: initial?.overlays ?? [], totalMs: result.totalMs, headMs: head, onCommit: setCommitted, seek: (ms) => pane.current?.seek(ms) });
  const { art } = useOverlayArt(ed.list);
  const overlayLayer = { overlays: ed.list, art, selectedId: ed.selectedId, totalMs: result.totalMs, onSelect: (id: string | null) => ed.select(id, { seek: true }), onChange: ed.update };
  useEffect(() => onResult({ ...result, overlays: committed, look, looks }), [result, committed, look, looks, onResult]);
  // Per-photo motion panel: ?clip=<photo id>&panel=motion. Opening seeks the preview to that photo.
  const motionTapped = useRef(false);
  const mIdx = motionId ? result.photos.findIndex((p) => p.variantId === motionId) : -1;
  const openMotion = (id: string) => { motionTapped.current = true; setMotionId(id); setParams({ clip: id, panel: 'motion' }); const k = result.photos.findIndex((p) => p.variantId === id); if (k >= 0) pane.current?.seek(startsMs[k] ?? 0); };
  const closeMotion = () => { setMotionId(null); setParams({ panel: null }); };
  // The photo the panel was open on is gone (removed, or undone away): close the panel and take it out of the address too.
  useEffect(() => {
    if (motionId && mIdx < 0) { setMotionId(null); setParams({ panel: null }); }
  }, [motionId, mIdx]); // eslint-disable-line react-hooks/exhaustive-deps
  const motionPanel = mIdx >= 0 && motionId && (
    <ClipMotionPanel key={motionId} photo={result.photos[mIdx]} crop={crops[motionId] ?? null} index={mIdx} count={result.photos.length} move={frames[motionId] ?? null} base={motionAsMove(motion)} reveal={motionTapped.current} onClose={closeMotion}
      onChange={(m) => setFrames((f) => ({ ...f, [motionId]: m }))} onApplyAll={(m) => setFrames(Object.fromEntries(ids.map((i) => [i, m])))} onReset={() => setFrames(({ [motionId]: _d, ...rest }) => (void _d, rest))} />
  );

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
    setBusyKey(dropMs != null ? `d${dropMs}` : 'cuts');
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
        setGhostTick((t) => t + 1);
        // On a phone the sheet covers the timeline: close it so the dashed row shows, with Accept and Discard in a strip.
        setSheet(null);
        if (dropMs != null) notes.push(cutOnDrop(clipTimes(sug, beats, offsetMs), dropMs) ? 'A cut lands on the drop.' : 'No cut landed on the drop. Move a cut onto it by hand, or try another style.');
      }
      setPlanNotes(notes);
    } catch (e) {
      setGhost(null);
      setMessage(e instanceof ApiError ? e.message : 'Auto-fit did not work. You can still set the cuts by hand.');
    } finally {
      setPlanning(false);
      setBusyKey(null);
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
    } else if (e.key === 'a' || e.key === 'A') {
      if (phone) setSheet('fit');
      else setFitOpen(true);
    } else if (ci != null && !(e.target as HTMLElement).closest('[role="slider"]')) {
      const el = e.target as HTMLElement;
      const del = (e.key === 'Delete' || e.key === 'Backspace') && deleteKeyApplies({ tag: el.tagName, role: el.getAttribute('role'), inClipBlock: !!el.closest('[data-clip-block]') });
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); moveSel(-1); }
      else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); moveSel(1); }
      else if (e.key === '[') { e.preventDefault(); toPlayhead('start'); }
      else if (e.key === ']') { e.preventDefault(); toPlayhead('end'); }
      else if (del) { e.preventDefault(); removeSel(); }
    }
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
  const photoInfo = Object.fromEntries(photos.map((p) => [p.variantId, { name: p.name, thumbUrl: p.thumbUrl }]));
  const selIdx = sel != null && sel >= 1 && sel < clips.length ? sel : null;
  const nudge = (move: number) => {
    if (!grid || selIdx == null) return;
    const r = nudgeCut(clips, selIdx, move, ripple, beats, grid.downbeats, offsetMs, editCap(clips, beats, offsetMs, grid.analyzed_to_ms ?? null) + 1);
    if (r.blocked) return setMessage(r.blocked);
    edit(r.clips, r.text ?? '');
  };
  const barStep = grid ? snapBeats({ unit: 'bar', custom: 4 }, grid.downbeats) : 4;

  // ---- the photo sheet: tap a photo block to edit its length and place (also the non-drag way to do everything a drag does) ----
  const ci = grid && clipSelRaw ? resolveSel(clips, clipSelRaw.i, clipSelRaw.id) : null;
  /** Select photo `i` of `from` (the clips as they will be; default the current ones), or none. */
  const setClipSel = (i: number | null, from: BeatClip[] = clips) => setClipSelRaw(i == null || !from[i] ? null : { i, id: from[i].photoId });
  // Undo, Redo or a removal can move or drop the selected photo: follow it, and keep the address right.
  useEffect(() => {
    if (!clipSelRaw) return;
    if (ci == null) { setClipSelRaw(null); setParams({ clip: null }); }
    else if (ci !== clipSelRaw.i) { setClipSelRaw({ i: ci, id: clipSelRaw.id }); setParams({ clip: clipSelRaw.id }); }
  }, [ci, clipSelRaw]); // eslint-disable-line react-hooks/exhaustive-deps -- setParams is stable enough: it only writes the address
  const selectClip = (i: number) => {
    setSel(null);
    setMissingClip(null);
    pickClip(i);
    const t = clipTimes(clips, beats, offsetMs)[i];
    if (t) pane.current?.seek(t.startMs);
  };
  /** Select a photo (or none) and keep it in the address. */
  const pickClip = (i: number | null) => {
    setClipSel(i);
    setParams({ clip: i != null ? clips[i]?.photoId ?? null : null });
  };
  const selectCut = (c: number | null) => {
    setSel(c);
    if (c != null) setClipSel(null);
  };
  const moveSel = (d: number) => {
    if (ci == null) return;
    const j = ci + d;
    if (j < 0 || j >= clips.length) return setMessage(d < 0 ? 'This photo is already first.' : 'This photo is already last.');
    const moved = moveClip(clips, ci, j);
    edit(moved, `Photo moved to place ${j + 1} of ${clips.length}, with its length.`);
    setClipSel(j, moved);
    setParams({ clip: moved[j].photoId });
  };
  const swapSel = (d: number) => {
    if (ci == null) return;
    const j = ci + d;
    if (j < 0 || j >= clips.length) return setMessage('There is no photo there to swap with.');
    edit(swapPhotos(clips, ci, j), `Photos ${ci + 1} and ${j + 1} swapped. Lengths stay.`);
  };
  const removeSel = () => {
    if (ci == null) return;
    const r = removeClip(clips, ci);
    if (r.blocked) return setMessage(r.blocked);
    edit(r.clips, `Photo ${ci + 1} removed. Later photos moved up.`);
    setMessage('Photo removed. Press Undo to bring it back.');
    pickClip(null);
  };
  const lenSel = (beatsLen: number | null) => {
    if (ci == null || beatsLen == null) return;
    if (Math.abs(beatsLen - clips[ci].lenBeats) < 0.005) return; // field left as shown: keep a free length as it is
    const r = setLengthCapped(clips, ci, beatsLen, beats.length, editCap(clips, beats, offsetMs, grid?.analyzed_to_ms ?? null));
    if (r.blocked) return setMessage(r.blocked);
    if (r.clips !== clips) edit(r.clips, `Photo ${ci + 1} is now ${fmtBeats(r.clips[ci].lenBeats)} ${r.clips[ci].lenBeats === 1 ? 'beat' : 'beats'}.`);
  };
  /** "Start here" / "End here": the photo's edge goes to the beat nearest the red line. */
  const toPlayhead = (edge: 'start' | 'end') => {
    if (ci == null || !grid) return;
    if (edge === 'start' && ci === 0) return setMessage('The first photo always starts at 0.');
    const b = nearestBeat(beats, offsetMs, head);
    if (b == null) return;
    const cap = Math.max(endLimit(beats, offsetMs, grid.analyzed_to_ms ?? null).maxEndBeat, clipEnd(clips[clips.length - 1]));
    const r = trimEdge(clips, ci, edge, b, ripple ? 'ripple' : 'roll', beats.length, cap);
    if (r.blocked) return setMessage(r.blocked);
    if (r.clips !== clips) edit(r.clips, `Photo ${ci + 1} ${edge === 'start' ? 'starts' : 'ends'} at the red line.`);
  };

  // Restore from the address once, when the timeline opens. A photo that is not in this Reel gets a notice, not a silent miss.
  useEffect(() => {
    if (view0.clip) {
      const i = clips.findIndex((c) => c.photoId === view0.clip);
      if (grid && i >= 0) setClipSel(i);
      else if (grid || view0.panel) setMissingClip(view0.clip);
    }
    const timer = window.setTimeout(() => {
      if (view0.t != null) pane.current?.seek(view0.t);
      restored.current = true;
    }, view0.t != null ? 400 : 0);
    return () => window.clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, on open
  // Keep the playhead in the address once it rests (not while playing).
  useEffect(() => {
    if (!restored.current || playing) return;
    const timer = window.setTimeout(() => setParams({ t: head > 0 ? String(Math.round(head)) : null }), 600);
    return () => window.clearTimeout(timer);
  }, [head, playing]);

  const ct = ci != null ? clipTimes(clips, beats, offsetMs)[ci] : null;
  const trimRow = (
    <div role="group" aria-label="Trim mode for cuts" className="flex items-center gap-1">
      Trim
      {([['Roll', false, 'The next photo gives or takes the time. The Reel stays the same length.'], ['Ripple', true, 'Later photos shift. The Reel gets longer or shorter.']] as const).map(([label, on, tip]) => (
        <button key={label} type="button" aria-pressed={ripple === on} title={tip} onClick={() => setRipple(on)} className={`${btn} text-sm ${ripple === on ? 'border-brand bg-brand/10' : ''}`}>{label}</button>
      ))}
    </div>
  );
  const field = 'min-h-11 w-20 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';
  const photoSheet = ci != null && ct && (
    <div role="region" aria-label={`Photo ${ci + 1}`} data-testid="photo-sheet" className="grid max-h-[45dvh] shrink-0 gap-2 overflow-y-auto rounded-xl border-2 border-amber-500 bg-white p-2 dark:bg-neutral-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-sm font-semibold tabular-nums">
          Photo {ci + 1} of {clips.length}: starts {(ct.startMs / 1000).toFixed(1)} s, bar {where(ci).bar} beat {where(ci).beat}
        </p>
        <span className="flex items-center gap-2">
          <IdChip id={clips[ci].photoId} label="Photo ID" />
          <button type="button" className={`${tight} bg-brand px-4 text-white`} onClick={() => pickClip(null)}>Done</button>
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="grid gap-1">
          Length (beats)
          <input key={`b${ci}-${clips[ci].lenBeats}`} type="number" min={1} step="any" defaultValue={fmtBeats(clips[ci].lenBeats)} className={field}
            onBlur={(e) => lenSel(Number(e.target.value))} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
        <label className="grid gap-1">
          Length (seconds)
          <input key={`s${ci}-${clips[ci].lenBeats}`} type="number" min={0.1} step="any" defaultValue={((ct.endMs - ct.startMs) / 1000).toFixed(Number.isInteger(clips[ci].lenBeats) ? 1 : 3)} className={field}
            onBlur={(e) => { if (e.target.value === e.target.defaultValue) return; lenSel(lenForSeconds(clips, ci, Number(e.target.value), beats, offsetMs)); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
      </div>
      <div className="grid grid-cols-4 gap-1">
        <button type="button" className={tight} onClick={() => shorten(ci, -1)}>Shorter</button>
        <button type="button" className={tight} onClick={() => shorten(ci, 1)}>Longer</button>
        <button type="button" className={tight} disabled={ci === 0} onClick={() => moveSel(-1)}><span aria-hidden>◀ </span>Earlier<span className="sr-only"> (move this photo earlier, with its length)</span></button>
        <button type="button" className={tight} disabled={ci === clips.length - 1} onClick={() => moveSel(1)}>Later<span className="sr-only"> (move this photo later, with its length)</span><span aria-hidden> ▶</span></button>
        <button type="button" className={tight} disabled={ci === 0} onClick={() => swapSel(-1)}>Swap<span aria-hidden> ◀</span><span className="sr-only"> pictures with the previous photo, times stay</span></button>
        <button type="button" className={tight} disabled={ci === clips.length - 1} onClick={() => swapSel(1)}>Swap<span aria-hidden> ▶</span><span className="sr-only"> pictures with the next photo, times stay</span></button>
        <button type="button" className={tight} disabled={ci === 0} onClick={() => toPlayhead('start')}>Start here<span className="sr-only"> (at the red line)</span></button>
        <button type="button" className={tight} onClick={() => toPlayhead('end')}>End here<span className="sr-only"> (at the red line)</span></button>
        <button type="button" className={tight} disabled={!byId[clips[ci].photoId]?.originalUrl || !byId[clips[ci].photoId]?.storyCrop} onClick={() => pane.current?.openCrop(ci)}>Crop<span className="sr-only"> photo {ci + 1}</span></button>
        <button type="button" className={tight} aria-expanded={motionId === clips[ci].photoId} onClick={() => openMotion(clips[ci].photoId)}>Motion<span className="sr-only"> for photo {ci + 1}</span></button>
        <button type="button" className={`${tight} text-red-700 dark:text-red-300`} disabled={clips.length <= 1} onClick={removeSel}>Remove<span className="sr-only"> photo {ci + 1}</span></button>
      </div>
      {phone && <div data-testid="sheet-trim">{trimRow}</div>}
      {!phone && <p className="text-xs text-neutral-600 dark:text-neutral-400">Keys: Alt + arrows move the photo, [ and ] set its start and end to the red line, Delete removes it.</p>}
    </div>
  );

  const undoRedo = grid && (
    <>
      <button type="button" disabled={!hist.past.length} onClick={() => setHist(undo)} aria-label="Undo timeline edit" className={btn}>Undo</button>
      <button type="button" disabled={!hist.future.length} onClick={() => setHist(redo)} aria-label="Redo timeline edit" className={btn}>Redo</button>
    </>
  );
  const totalEl = (
    <p aria-live="polite" className={`text-sm font-medium ${phone ? '' : 'ml-auto'} ${totalOutOfRange(total) ? 'text-red-700 dark:text-red-300' : ''}`}>
      Total {(total / 1000).toFixed(1)} s{totalOutOfRange(total) ? ' (must be 3 to 90 s)' : ''}
    </p>
  );

  const fitPanel = grid && (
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
        <BusyButton busy={busyKey === 'cuts'} disabled={planning} onClick={() => void fit()}>Suggest cuts</BusyButton>
      </div>
      {drops.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {drops.slice(0, 2).map((d, n) => (
            <BusyButton key={d} variant="secondary" busy={busyKey === `d${d}`} disabled={planning} onClick={() => { const secs = lengthToReachDrop(d); setTarget(String(secs)); void fit(secs, d); }}>
              Reach the {n === 0 ? 'first' : 'second'} drop ({(d / 1000).toFixed(1)} s)
            </BusyButton>
          ))}
          <span className="text-xs text-neutral-600 dark:text-neutral-400">Sets the length so a cut lands on the drop, then suggests cuts.</span>
        </div>
      )}
      <Wait active={planning} message="Working out the cuts" usually="About 5 s." />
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
  );

  const alerts = (
    <>
      {message && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{message}</p>}
      {missingClip && (
        <div role="alert" data-testid="clip-not-found" className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <span className="min-w-0 flex-1">That photo is not in this Reel.</span>
          <IdChip id={missingClip} label="Photo ID" length={Math.max(missingClip.length, 1)} />
          <button type="button" className={btn} onClick={() => { setMissingClip(null); setParams({ clip: null }); }}>Clear</button>
        </div>
      )}
      {grid && !hintGone && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
          <span className="min-w-0 flex-1">Tap a photo, then drag its edges or use the buttons.</span>
          <button type="button" className={btn} onClick={() => { setHintGone(true); try { localStorage.setItem('reel.timelineHint', '1'); } catch { /* storage blocked */ } }}>Got it</button>
        </div>
      )}
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>
      {grid && grid.confidence.label === 'low' && (
        <div role="alert" className="grid gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          Cuts may not land on the beat.
          <span className="text-xs">Try a different snap size, or pick another track.</span>
        </div>
      )}
    </>
  );

  const snapRow = grid && (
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
      {trimRow}
    </div>
  );

  const help = (
    <p className="text-xs text-neutral-600 dark:text-neutral-400">
      {phone ? 'Swipe the timeline to move the red line. Tap a photo to edit its length and place. Tap a cut to nudge it by a beat or a bar, or drag it. Pinch or use + and − to zoom.' : 'Click a photo to edit its length and place. Drag a cut or the end of the last photo, or focus it and use the arrow keys (Shift = one bar, Home and End = the limits). Click the ruler or an empty part of the timeline to jump there, or drag along the ruler to scrub. Pinch, Ctrl + wheel or the zoom buttons zoom.'}{' '}
      Stars mark good places to cut. The box shows the part of the song the Reel uses. Instagram starts the track at 0:00 (not yet checked) and cannot start it later, so the Reel always uses the start of the song.
    </p>
  );

  const timelineEl = grid && (
    <div ref={timelineRef} className={REVEAL_MARGIN}>
    <BeatTimeline
      playheadMs={head}
      playing={playing}
      grid={grid}
      offsetMs={offsetMs}
      clips={clips}
      photos={photoInfo}
      ghost={ghost}
      windowMs={result.totalMs}
      snap={snap}
      ripple={ripple}
      onChange={edit}
      onBlocked={setMessage}
      selectedClip={ci}
      onSelectClip={selectClip}
      onMovedClip={(to, id) => { setClipSelRaw({ i: to, id }); setParams({ clip: id }); }}
      initialZoom={view0.zoom}
      onZoom={(z) => setParams({ zoom: String(z) })}
      {...(!phone ? { onScrub: scrub } : {})}
      {...(phone ? { onSeek: (ms: number) => pane.current?.seek(ms), selected: selIdx, onSelect: selectCut } : {})}
    />
    </div>
  );

  const allPhotos = !grid && fixed.length > 1 && (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      All photos
      <select
        aria-label="Set every photo to the same length"
        value=""
        onChange={(e) => { const ms = Number(e.target.value); if (ms) setFixed((f) => f.map((x) => ({ ...x, ms }))); }}
        className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900"
      >
        <option value="">Set all to…</option>
        {[2000, 2500, 3000, 4000, 5000].map((ms) => <option key={ms} value={ms}>{ms / 1000} s</option>)}
      </select>
    </label>
  );
  const listEl = (
    <div className="grid gap-2">
    {!grid && <SecondsTimeline photos={fixed.map((f) => ({ id: f.id, name: byId[f.id]?.name ?? 'Photo', thumbUrl: byId[f.id]?.thumbUrl ?? null }))} ms={fixed.map((f) => f.ms)} fadeMs={fadeMs} playheadMs={head} onScrub={scrub} onChange={(next) => setFixed((f) => f.map((x, k) => ({ ...x, ms: next[k] ?? x.ms })))} />}
    {allPhotos}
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
              <span className="min-w-16 text-center text-sm">{grid ? `${fmtBeats(clips[i].lenBeats)} ${clips[i].lenBeats === 1 ? 'beat' : 'beats'}` : `${(fixed[i].ms / 1000).toFixed(1)} s`}</span>
              <button type="button" aria-label="Longer" className={btn} onClick={() => (grid ? shorten(i, 1) : setFixed((f) => f.map((x, k) => (k === i ? { ...x, ms: Math.min(MAX_PHOTO_MS, x.ms + 500) } : x))))}>+</button>
            </span>
            <span className="flex gap-1">
              <button type="button" aria-label={`Move photo ${i + 1} up`} disabled={i === 0} onClick={() => movePhoto(i, -1)} className={btn}>↑</button>
              <button type="button" aria-label={`Move photo ${i + 1} down`} disabled={i === photos.length - 1} onClick={() => movePhoto(i, 1)} className={btn}>↓</button>
              <button type="button" aria-expanded={motionId === row.id} onClick={() => openMotion(row.id)} className={btn}>Motion<span className="sr-only"> for photo {i + 1}</span></button>
            </span>
          </li>
        );
      })}
    </ol>
    </div>
  );

  // The photo under the playhead: the Look row paints its swatches on it and sets "Different on this photo" for it.
  const lookIdx = Math.max(0, startsMs.filter((t) => t <= head + 1).length - 1);
  const lookPhoto = result.photos[lookIdx] ?? null;
  // A look is kept per photo, not per place in the Reel: a photo used twice changes in both places, and the label says so.
  const lookUses = lookPhoto ? result.photos.map((p, i) => (p.variantId === lookPhoto.variantId ? i + 1 : 0)).filter(Boolean) : [];
  const lookLabel = lookUses.length > 1 ? `photo ${lookUses.join(' and ')}: the same photo, so both change` : `photo ${lookIdx + 1}`;

  const motionRow = (
    <div className="flex flex-wrap gap-3 text-sm">
      <label className="grid gap-1">
        Motion
        <select value={motion} onChange={(e) => setMotion(e.target.value as Motion)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
          {(Object.keys(MOTION_LABEL) as Motion[]).map((m) => <option key={m} value={m}>{MOTION_LABEL[m]}</option>)}
        </select>
      </label>
      <label className="grid gap-1">
        Fade
        <select value={fadeMs} onChange={(e) => setFadeMs(Number(e.target.value))} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
          {FADE_CHOICES.every((c) => c.ms !== fadeMs) && <option value={fadeMs}>{`Custom (${fadeMs / 1000} s)`}</option>}
          {FADE_CHOICES.map((c) => <option key={c.ms} value={c.ms}>{c.label}</option>)}
        </select>
      </label>
      <div className="w-full basis-full">
        <LookRow look={look} onLook={(n) => { setLook(n); if (!phone) pane.current?.reveal(); }} photo={lookPhoto} photoLabel={lookPhoto ? lookLabel : undefined} photoLook={lookPhoto ? looks[lookPhoto.variantId] : undefined} onPhotoLook={lookPhoto ? (n) => { setLooks(({ [lookPhoto.variantId]: _d, ...rest }) => (void _d, n ? { ...rest, [lookPhoto.variantId]: n } : rest)); if (!phone) pane.current?.reveal(); } : undefined} busy={lookBusy} />
      </div>
    </div>
  );

  const problemsEl = result.problems.length > 0 && (
    <ul role="alert" className="list-disc rounded-md bg-red-50 p-3 pl-7 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
      {result.problems.map((p) => <li key={p}>{p}</li>)}
    </ul>
  );

  const paneProps = {
    photos: result.photos, startsMs, plan: previewPlan, beatMs: medianBeatMs(beats), crops, onCrop: setCrop, audioUrl: songUrl, songOffsetMs: offsetMs, volume, onHead: setHead, onPlaying: setPlaying, overlayLayer, look, looks, onLookBusy: setLookBusy,
  };

  if (phone) {
    const tool = (id: Exclude<PhoneSheet, null>, label: string, icon: string) => (
      <button type="button" aria-haspopup="dialog" onClick={(e) => { e.currentTarget.focus(); setSheet(id); }} className="flex min-h-12 flex-col items-center justify-center rounded-lg text-xs font-medium active:bg-neutral-100 dark:active:bg-neutral-900">
        <span aria-hidden className="text-lg leading-none">{icon}</span>
        {label}
      </button>
    );
    const cutPhoto = selIdx != null ? byId[clips[selIdx].photoId] : null;
    return (
      <div onKeyDown={onKeys} data-testid="phone-editor" data-layout={layout} className={`${layout === 'landscape' ? 'grid grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-x-3 gap-y-1' : 'flex flex-col gap-2'} h-[calc(100dvh-var(--maker-chrome,7.5rem))] min-h-[16rem] min-w-0`}>
        <ReelPreviewPane
          ref={pane}
          {...paneProps}
          layout={layout}
          photosOpen={sheet === 'photos'}
          onPhotosClose={() => setSheet(null)}
          side={
            <>
              {undoRedo}
              {grid && <button type="button" onClick={(e) => { e.currentTarget.focus(); setSheet('fit'); }} aria-haspopup="dialog" className={btn}>Fit</button>}
              {totalEl}
            </>
          }
        />
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col gap-2 ${layout === 'landscape' ? 'col-start-2' : ''}`}>
          <div data-testid="editor-scroll" className="grid min-h-0 min-w-0 flex-1 content-start gap-2 overflow-y-auto overscroll-contain">
            {alerts}
            {problemsEl}
            {grid ? timelineEl : listEl}
            <OverlayDesk ed={ed} art={art} phone />
          </div>
          {ghost && (
            <div role="region" aria-label="Suggested cuts" className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border-2 border-brand p-2">
              <span className="min-w-0 flex-1 text-sm font-medium">Suggested cuts (dashed row)</span>
              <button type="button" onClick={accept} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white">Accept</button>
              <button type="button" onClick={() => setGhost(null)} className={btn}>Discard</button>
            </div>
          )}
          <div className={`flex shrink-0 flex-col justify-end ${layout === 'phone' && grid ? 'min-h-36' : ''}`}>
          {ed.selected ? (
            <OverlayPanel compact key={ed.selected.id} o={ed.selected} art={art} totalMs={ed.totalMs} onChange={ed.update} onDuplicate={() => ed.duplicate(ed.selected!.id)} onDelete={() => ed.remove(ed.selected!.id)} onClose={() => ed.select(null)} />
          ) : ci != null ? photoSheet : selIdx != null && grid ? (
            <div role="region" aria-label={`Cut ${selIdx}`} data-testid="clip-sheet" className="grid shrink-0 gap-2 rounded-t-xl border-2 border-amber-500 bg-white p-2 dark:bg-neutral-950">
              <div className="flex items-center justify-between gap-2">
                <p className={`${layout === 'landscape' ? 'text-sm' : 'text-base'} font-semibold tabular-nums`}>
                  Cut {selIdx}: {preciseClock(clipTimes(clips, beats, offsetMs)[selIdx].startMs)} · bar {where(selIdx).bar} beat {where(selIdx).beat}
                </p>
                <button type="button" className={`${tight} bg-brand px-4 text-white`} onClick={() => setSel(null)}>Done</button>
              </div>
              <div className={`grid gap-1 ${layout === 'landscape' ? 'grid-cols-7' : 'grid-cols-4'}`}>
                <button type="button" className={tight} onClick={() => nudge(-barStep)}><span aria-hidden>◀◀ </span>bar<span className="sr-only"> earlier</span></button>
                <button type="button" className={tight} onClick={() => nudge(-1)}><span aria-hidden>◀ </span>beat<span className="sr-only"> earlier</span></button>
                <button type="button" className={tight} onClick={() => nudge(1)}>beat<span className="sr-only"> later</span><span aria-hidden> ▶</span></button>
                <button type="button" className={tight} onClick={() => nudge(barStep)}>bar<span className="sr-only"> later</span><span aria-hidden> ▶▶</span></button>
                <button type="button" className={tight} disabled={!cutPhoto?.originalUrl || !cutPhoto.storyCrop} onClick={() => pane.current?.openCrop(selIdx)}>Crop<span className="sr-only"> photo {selIdx + 1}</span></button>
                <button type="button" className={tight} onClick={() => shorten(selIdx, -1)}>Shorter</button>
                <button type="button" className={tight} onClick={() => shorten(selIdx, 1)}>Longer</button>
              </div>
            </div>
          ) : (
            <nav aria-label="Edit tools" className="grid shrink-0 grid-cols-5 gap-1 border-t border-neutral-200 pt-1 dark:border-neutral-800">
              {tool('photos', 'Photos', '▦')}
              {tool('list', 'List', '☰')}
              {tool('motion', 'Motion', '◐')}
              <button type="button" aria-haspopup="dialog" onClick={(e) => { e.currentTarget.focus(); ed.openTray(); }} className="flex min-h-12 flex-col items-center justify-center rounded-lg text-xs font-medium active:bg-neutral-100 dark:active:bg-neutral-900"><span aria-hidden className="text-lg leading-none">★</span>Stamps</button>
              {tool('more', 'More', '⋯')}
            </nav>
          )}
          </div>
        </div>
        {ed.trayOpen && <Sheet label="Stamps, text and logo" onClose={ed.closeTray}><StampTray onPick={ed.add} full={ed.full} count={ed.list.length} max={MAX_OVERLAYS} /></Sheet>}
        {sheet === 'list' && <Sheet label="Photos in order" onClose={() => setSheet(null)}>{listEl}</Sheet>}
        {sheet === 'motion' && <Sheet label="Motion and fade" onClose={() => setSheet(null)}>{motionRow}</Sheet>}
        {motionPanel && <Sheet label="Photo motion" onClose={closeMotion}>{motionPanel}</Sheet>}
        {sheet === 'fit' && <Sheet label="Fit to beat" onClose={() => setSheet(null)}>{fitPanel}</Sheet>}
        {sheet === 'more' && (
          <Sheet label="More" onClose={() => setSheet(null)}>
            {grid && <p className="text-sm text-neutral-700 dark:text-neutral-300">{CONFIDENCE_TEXT[grid.confidence.label].label} ({Math.round(grid.confidence.overall * 100)}%). {gridSummary(grid)}.</p>}
            {snapRow}
            {help}
          </Sheet>
        )}
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-3" onKeyDown={onKeys}>
      <ReelPreviewPane ref={pane} {...paneProps} aside={<OverlayDesk ed={ed} art={art} part="editor" />} />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {grid && (
          <div role="tablist" aria-label="Edit as" className="flex gap-1">
            {(['timeline', 'list'] as const).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} type="button" onClick={() => setTab(t)} className={`${btn} ${tab === t ? 'bg-brand text-white' : ''}`}>
                {t === 'timeline' ? 'Timeline' : 'List'}
              </button>
            ))}
          </div>
        )}
        {grid && <button type="button" onClick={() => setFitOpen((o) => !o)} aria-expanded={fitOpen} className={btn}>Fit to beat (A)</button>}
        {undoRedo}
        {totalEl}
      </div>

      {fitOpen && fitPanel}
      {alerts}

      {grid && tab === 'timeline' && (
        <>
          {snapRow}
          {timelineEl}
          {photoSheet}
          {help}
        </>
      )}

      {(!grid || tab === 'list') && listEl}

      {motionRow}
      {motionPanel}
      <OverlayDesk ed={ed} art={art} part="lane" />
      {problemsEl}
    </div>
  );

  function shorten(i: number, d: number) {
    const r = setLengthCapped(clips, i, clips[i].lenBeats + d * step, beats.length, editCap(clips, beats, offsetMs, grid?.analyzed_to_ms ?? null));
    if (r.blocked) return setMessage(r.blocked);
    edit(r.clips, `Photo ${i + 1} is now ${fmtBeats(r.clips[i].lenBeats)} beats.`);
  }
}
