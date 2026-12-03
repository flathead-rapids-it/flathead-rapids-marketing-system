'use client';

import { useCallback, useEffect, useState } from 'react';
import Wait from '../Wait';
import { useApi } from '../Shell';
import BeatTimeline from './BeatTimeline';
import Transport from './Transport';
import { ApiError, type BeatBody, type BeatGridData, type FullPlan } from '../../lib/api';
import { laneRamps, planMessages, sourceText, videoPlanRequest } from '../../lib/beat-plan';
import { STYLE_LABEL, type Style } from '../../lib/reels';

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';
const noop = () => undefined;

/**
 * Video Reels with a song: the plan engine picks the section of the video and the speed changes that land on the beat.
 * The speed lane and the playhead show the result. Reports `{request, plan}` upward, or null for the plain trim.
 * shortcut: the video's frame rate is assumed to be 30 (the browser cannot read it); upgrade when the Library stores it.
 */
export default function VideoBeatPlan({ grid, offsetMs, trackId, durationMs, onPlan }: { grid: BeatGridData; offsetMs: number; trackId: string | null; durationMs: number | null; onPlan: (b: BeatBody | null) => void }) {
  const api = useApi();
  const [style, setStyle] = useState<Style>('calm');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<FullPlan | null>(null);
  const [message, setMessage] = useState('');
  const [head, setHead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const setPlayingCb = useCallback((p: boolean) => setPlaying(p), []);

  async function suggest() {
    if (!durationMs) return setMessage('The video is still loading.');
    setBusy(true);
    setMessage('');
    setPlan(null);
    onPlan(null);
    try {
      const secs = Number(target);
      const request = videoPlanRequest(grid, durationMs, style, { unit: 'bar', custom: 4 }, offsetMs, secs >= 3 ? Math.round(secs * 1000) : undefined);
      const p = await api.planReel(request);
      setPlan(p);
      setHead(0);
      if (p.errors.length) setMessage(p.errors[0].message);
      else onPlan({ request, plan: p });
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'The speed plan did not work. The plain trim is used.');
    } finally {
      setBusy(false);
    }
  }

  // The plain trim is used again when the song changes.
  useEffect(() => () => onPlan(null), [onPlan]);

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
        <button type="button" disabled={busy || !durationMs} onClick={() => void suggest()} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-50">{busy ? 'Working…' : plan ? 'Suggest again' : 'Suggest speed changes'}</button>
        {plan && <button type="button" onClick={() => { setPlan(null); setMessage(''); onPlan(null); }} className={btn}>Use my plain trim</button>}
      </div>
      <Wait active={busy} message="Working out the speed changes" usually="About 5 s." />
      {message && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{message}</p>}
      {usable && plan && (
        <>
          <p aria-live="polite" className="text-sm font-medium">
            {(plan.total_ms / 1000).toFixed(1)} s with {plan.speed_ramps.length} speed {plan.speed_ramps.length === 1 ? 'change' : 'changes'}. {sourceText(plan)}
          </p>
          {notes.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-900 dark:text-amber-100">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          <Transport trackId={trackId} beatsMs={grid.beats_ms} offsetMs={offsetMs} totalMs={plan.total_ms} downbeats={grid.downbeats} head={head} onHead={setHead} onPlaying={setPlayingCb} />
          <BeatTimeline grid={grid} offsetMs={offsetMs} clips={[]} photos={{}} snap={{ unit: 'bar', custom: 4 }} ripple={false} onChange={noop} onBlocked={noop} playheadMs={head} playing={playing} ramps={laneRamps(plan)} />
        </>
      )}
    </section>
  );
}
