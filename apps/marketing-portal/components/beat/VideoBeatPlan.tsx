'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Wait from '../Wait';
import { useApi } from '../Shell';
import BeatTimeline from './BeatTimeline';
import ReelVideoStage from '../ReelVideoStage';
import { BusyButton, secondary as btn } from '../ui';
import { useReveal } from '../useReveal';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { ApiError, type BeatBody, type BeatGridData, type FullPlan } from '../../lib/api';
import { laneRamps, planMessages, sourceText, videoPlanRequest } from '../../lib/beat-plan';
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

  async function suggest() {
    if (!durationMs) return setMessage('The video is still loading.');
    setBusy(true);
    setMessage('');
    onPlan(null);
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
  const usable = !!plan && !plan.errors.length;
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
        {plan && <button type="button" onClick={() => { setMessage(''); onPlan(null); }} className={btn}>Use my plain trim</button>}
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
          <BeatTimeline grid={grid} offsetMs={offsetMs} clips={[]} photos={{}} snap={{ unit: 'bar', custom: 4 }} ripple={false} onChange={noop} onBlocked={noop} playheadMs={head} playing={playing} ramps={laneRamps(plan)} />
        </div>
      )}
    </section>
  );
}
