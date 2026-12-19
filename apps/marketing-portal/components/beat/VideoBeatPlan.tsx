'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Wait from '../Wait';
import { useApi } from '../Shell';
import BeatTimeline from './BeatTimeline';
import ReelVideoStage from '../ReelVideoStage';
import { BusyButton, secondary as btn } from '../ui';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { ApiError, type BeatBody, type BeatGridData, type FullPlan } from '../../lib/api';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { setParams, shortId } from '../../lib/deeplink';
import { beatTimesReel, laneRamps, planMessages, sourceText, videoPlanRequest } from '../../lib/beat-plan';
import { MAX_RAMPS, SPEED_CHOICES, addRamp, lengthText, rampsOf, removeRamp, resizeRamp, setRamp, speedLabel, type Edit } from '../../lib/speed-edit';
import { STYLE_LABEL, medianBeatMs, type Style } from '../../lib/reels';
import type { CropBox } from '../../lib/preview/video';

const noop = () => undefined;

/**
 * Video Reels with a song: the plan engine picks the section of the video and the speed changes that land on the beat.
 * The speed lane and the playhead show the result. Reports `{request, plan}` upward, or null for the plain trim.
 * shortcut: the video's frame rate is assumed to be 30 (the browser cannot read it); upgrade when the Library stores it.
 */
export default function VideoBeatPlan({ grid, offsetMs, durationMs, value, onPlan, videoUrl, crop, songUrl, volume, moodStyle, into }: { /** Where the preview goes: the slot in the trim player's place (a portal). Null while that slot is not there yet; leave it out to show the preview here. */ into?: HTMLElement | null; /** Style from the song's mood. Only set while the "mood style" switch is on. */ moodStyle?: Style | null; grid: BeatGridData; offsetMs: number; durationMs: number | null; /** The video file, its 9:16 box in source pixels, and the song (preview link) with its volume 0 to 1, for the preview. */ videoUrl: string | null; crop: CropBox | null; songUrl: string | null; volume: number; /** The plan kept by the page, so it survives leaving this step and coming back. */ value: BeatBody | null; onPlan: (b: BeatBody | null) => void }) {
  const api = useApi();
  const [style, setStyle] = useState<Style>('calm');
  useEffect(() => {
    if (moodStyle) setStyle(moodStyle);
  }, [moodStyle]);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  /** Counts finished suggestions. A click sets it, so the result is scrolled into view (never on first render). */
  const [doneTick, setDoneTick] = useState(0);
  const resultRef = useRef<HTMLDivElement>(null);
  useReveal(resultRef, doneTick, { focus: false });
  const plan = (value?.plan as FullPlan | undefined) ?? null;
  const [message, setMessage] = useState('');
  const [head, setHead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const setPlayingCb = useCallback((p: boolean) => setPlaying(p), []);

  // ---- speed lane editing ----
  const [rampId, setRampId] = useQueryParam('ramp');
  const [checking, setChecking] = useState(false);
  const [editMsg, setEditMsg] = useState('');
  const planRef = useRef<BeatBody | null>(value ?? null);
  planRef.current = value ?? null;
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const beatsReel = useMemo(() => beatTimesReel(grid.beats_ms, offsetMs), [grid.beats_ms, offsetMs]);
  const ramps = plan ? rampsOf(plan) : [];
  const picked = ramps.find((r) => r.id === rampId) ?? null;
  // A link or an older plan may name a change that is not there (or there is no plan after a reload): drop it from the address.
  useEffect(() => {
    if (rampId && (!plan || !ramps.some((r) => r.id === rampId))) setParams({ ramp: null, panel: null, clip: null });
  }, [plan, rampId]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (id: string | null) => {
    setRampId(id);
    setParams(id ? { clip: 'video', panel: 'speed', ramp: id } : { clip: null, panel: null, ramp: null });
  };

  // Undo and Redo for speed edits: the plans before and after the current one (this session only, newest last).
  const hist = useRef<{ past: FullPlan[]; future: FullPlan[] }>({ past: [], future: [] });
  const [, bump] = useState(0);
  const resetHist = () => { hist.current = { past: [], future: [] }; bump((n) => n + 1); };
  const HIST_MAX = 50;

  /** Keep the edit at once (so the lane and the preview move), then ask the server to check it a moment later. `record` is false for Undo and Redo themselves. */
  function commit(next: FullPlan, record = true) {
    const cur = planRef.current;
    if (!cur) return;
    if (record) {
      hist.current = { past: [...hist.current.past, cur.plan as FullPlan].slice(-HIST_MAX), future: [] };
      bump((n) => n + 1);
    }
    onPlan({ request: cur.request, plan: next });
    const mine = ++seq.current;
    if (timer.current) clearTimeout(timer.current);
    setChecking(true);
    timer.current = setTimeout(async () => {
      try {
        const checked = await api.checkPlan({ request: cur.request, plan: next });
        if (mine === seq.current) onPlan({ request: cur.request, plan: checked });
      } catch {
        if (mine === seq.current) setEditMsg('The check did not answer. It runs again when you make the Reel.');
      } finally {
        if (mine === seq.current) setChecking(false);
      }
    }, 250);
  }
  function undoSpeed() {
    const cur = planRef.current;
    const prev = hist.current.past[hist.current.past.length - 1];
    if (!cur || !prev) return;
    hist.current = { past: hist.current.past.slice(0, -1), future: [...hist.current.future, cur.plan as FullPlan] };
    setEditMsg('Speed change undone.');
    commit(prev, false);
  }
  function redoSpeed() {
    const cur = planRef.current;
    const next = hist.current.future[hist.current.future.length - 1];
    if (!cur || !next) return;
    hist.current = { past: [...hist.current.past, cur.plan as FullPlan], future: hist.current.future.slice(0, -1) };
    setEditMsg('Speed change brought back.');
    commit(next, false);
  }
  const undoRef = useRef(() => {});
  undoRef.current = () => undoSpeed();
  const redoRef = useRef(() => {});
  redoRef.current = () => redoSpeed();
  // Ctrl or Cmd + Z (Shift for Redo, or Y), unless the person is typing in a field.
  const hasPlan = !!plan;
  useEffect(() => {
    if (!hasPlan) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      if ((e.target as HTMLElement | null)?.closest?.('input, select, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
      if (k === 'y' || e.shiftKey) redoRef.current();
      else undoRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasPlan]);

  function apply(e: Edit, select?: boolean) {
    if ('error' in e) return setEditMsg(e.error);
    setEditMsg(e.note ?? '');
    commit(e.plan);
    if (select) {
      const before = new Set(ramps.map((r) => r.id));
      const added = rampsOf(e.plan).find((r) => !before.has(r.id));
      if (added) pick(added.id);
    }
  }
  const onAdd = (ms: number) => plan && apply(addRamp(plan, ms, beatsReel), true);
  const onResize = (id: string, edge: 'start' | 'end', ms: number, free: boolean) => plan && apply(resizeRamp(plan, id, edge, ms, free ? null : beatsReel));
  const patch = (p: Parameters<typeof setRamp>[2]) => plan && picked && apply(setRamp(plan, picked.id, p));

  async function suggest() {
    if (!durationMs) return setMessage('The video is still loading.');
    setBusy(true);
    setMessage('');
    onPlan(null);
    resetHist();
    pick(null);
    try {
      const secs = Number(target);
      const request = videoPlanRequest(grid, durationMs, style, { unit: 'bar', custom: 4 }, offsetMs, secs >= 3 ? Math.round(secs * 1000) : undefined);
      const p = await api.planReel(request);
      setHead(0);
      if (p.errors.length) setMessage(p.errors[0].message);
      else {
        onPlan({ request, plan: p });
        setDoneTick((t) => t + 1);
      }
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'The speed plan did not work. The plain trim is used.');
    } finally {
      setBusy(false);
    }
  }

  const stage = videoUrl && crop && plan ? <ReelVideoStage videoUrl={videoUrl} crop={crop} plan={plan} beatMs={medianBeatMs(grid.beats_ms)} audioUrl={songUrl} songOffsetMs={offsetMs} volume={volume} onHead={setHead} onPlaying={setPlayingCb} /> : null;
  const usable = !!plan;
  const notes = plan ? planMessages({ errors: [], warnings: plan.warnings }) : [];
  return (
    <section aria-label="Speed changes on the beat" className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <h2 className="text-sm font-semibold">Speed changes on the beat (optional)</h2>
      <p className="text-sm text-neutral-700 dark:text-neutral-300">The video slows down and speeds up so the big moments land on the beat. Without it, your trim above is used as it is.</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">
          Style
          <select value={style} onChange={(e) => setStyle(e.target.value as Style)} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
            {(Object.keys(STYLE_LABEL) as Style[]).map((s) => <option key={s} value={s}>{STYLE_LABEL[s]}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Length in seconds (empty = automatic)
          <input inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value.replace(/[^\d]/g, '').slice(0, 2))} className="min-h-11 w-24 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
        </label>
        <BusyButton busy={busy} disabled={!durationMs} onClick={() => void suggest()} className="min-w-48">{plan ? 'Suggest again' : 'Suggest speed changes'}</BusyButton>
        {plan && <button type="button" onClick={() => { setMessage(''); onPlan(null); resetHist(); }} className={btn}>Use my plain trim</button>}
      </div>
      <Wait active={busy} message="Working out the speed changes" usually="About 5 s." />
      {message && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{message}</p>}
      {usable && plan && (
        <div ref={resultRef} className={`grid gap-3 ${REVEAL_MARGIN}`}>
          <p aria-live="polite" className="text-sm font-medium">
            {(plan.total_ms / 1000).toFixed(1)} s with {plan.speed_ramps.length} speed {plan.speed_ramps.length === 1 ? 'change' : 'changes'}. {sourceText(plan)}
          </p>
          {notes.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-900 dark:text-amber-100">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          {stage && (into === undefined ? stage : into ? createPortal(stage, into) : null)}
          <BeatTimeline grid={grid} offsetMs={offsetMs} clips={[]} photos={{}} snap={{ unit: 'bar', custom: 4 }} ripple={false} onChange={noop} onBlocked={noop} playheadMs={head} playing={playing} ramps={laneRamps(plan)} onRampAdd={onAdd} onRampResize={onResize} selectedRamp={picked?.id ?? null} onSelectRamp={pick} />
          <div className="grid gap-2" data-testid="speed-editor">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={ramps.length >= MAX_RAMPS} onClick={() => apply(addRamp(plan, head, beatsReel), true)} className={btn}>Add speed change at the playhead</button>
              <button type="button" disabled={!hist.current.past.length} onClick={undoSpeed} className={btn}>Undo speed edit<span className="sr-only"> (Ctrl+Z)</span></button>
              <button type="button" disabled={!hist.current.future.length} onClick={redoSpeed} className={btn}>Redo speed edit<span className="sr-only"> (Ctrl+Shift+Z)</span></button>
              <span className="text-sm text-neutral-700 dark:text-neutral-300">{ramps.length} of {MAX_RAMPS} used. Tap an empty spot on the Speed lane to add one at that beat.</span>
            </div>
            <Wait active={checking} message="Checking the speed changes" usually="About 1 s." />
            <p className="text-sm" aria-live="polite">{lengthText(plan)}</p>
            {editMsg && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{editMsg}</p>}
            {plan.errors.length > 0 && (
              <ul role="alert" data-testid="speed-check" className="list-disc rounded-md bg-red-50 p-3 pl-8 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">
                {plan.errors.map((m, i) => <li key={i}>{m.message}</li>)}
              </ul>
            )}
            {picked && (
              <div role="group" aria-label={`Speed change ${shortId(picked.id)}`} className="grid gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold">Speed change</h3>
                  <IdChip id={picked.id} label="Speed change ID" />
                  <span className="text-sm text-neutral-700 dark:text-neutral-300">{(picked.start_ms / 1000).toFixed(2)} s to {(picked.end_ms / 1000).toFixed(2)} s</span>
                </div>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Set the speed">
                  {SPEED_CHOICES.map((v) => {
                    const on = picked.speed_from === v && picked.speed_to === v;
                    return <button key={v} type="button" aria-pressed={on} onClick={() => patch({ speed_from: v, speed_to: v })} className={`${btn} ${on ? 'border-2 border-amber-600' : ''}`}>{v === 0.25 ? 'Slow-mo 0.25x' : speedLabel(v)}</button>;
                  })}
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  {(['speed_from', 'speed_to'] as const).map((k) => (
                    <label key={k} className="grid gap-1 text-sm">
                      {k === 'speed_from' ? 'Starts at' : 'Ends at'}
                      <select value={picked[k]} onChange={(e) => patch({ [k]: Number(e.target.value) })} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900">
                        {[...new Set([...SPEED_CHOICES, 3, 4, picked[k]])].sort((a, b) => a - b).map((v) => <option key={v} value={v}>{speedLabel(v)}</option>)}
                      </select>
                    </label>
                  ))}
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" checked={picked.easing === 'smooth'} onChange={(e) => patch({ easing: e.target.checked ? 'smooth' : 'linear' })} className="h-5 w-5" />
                    Smooth in and out
                  </label>
                  <button type="button" onClick={() => { const id = picked.id; pick(null); apply({ plan: removeRamp(plan, id) }); }} className={btn}>Remove</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
