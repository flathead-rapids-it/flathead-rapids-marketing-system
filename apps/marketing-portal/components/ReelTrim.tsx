'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Wait from './Wait';
import { secondary } from './ui';
import type { Asset } from '../lib/api';
import { MAX_REEL_MS, MIN_REEL_MS, centeredCrop, videoProblems } from '../lib/reels';

export type TrimResult = { startMs: number; endMs: number; durationMs: number | null; crop: { x: number; y: number; w: number; h: number } | null; problems: string[] };

const secs = (ms: number) => (ms / 1000).toFixed(1);

/** Start and end of a video Reel, in a 9:16 frame. The crop is centred; dragging the frame is not built yet. */
export default function ReelTrim({ asset, onResult }: { asset: Asset; onResult: (r: TrimResult) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [playing, setPlaying] = useState(false);

  const crop = useMemo(() => (size ? centeredCrop(size.w, size.h) : null), [size]);
  const result = useMemo<TrimResult>(() => {
    const problems = videoProblems(startMs, endMs, durationMs);
    if (size && !crop) problems.push('This video is too small for a Reel (it must be at least 360 pixels wide when cropped to portrait).');
    return { startMs, endMs, durationMs, crop, problems };
  }, [startMs, endMs, durationMs, size, crop]);
  useEffect(() => onResult(result), [result, onResult]);

  const onMeta = () => {
    const v = video.current;
    if (!v) return;
    const d = Math.round(v.duration * 1000);
    setDurationMs(d);
    setSize({ w: v.videoWidth, h: v.videoHeight });
    setStartMs(0);
    setEndMs(Math.min(d, 30_000));
  };

  const setStart = (ms: number) => {
    const v = Math.max(0, Math.min(ms, (durationMs ?? ms) - 100));
    setStartMs(v);
    if (endMs <= v) setEndMs(Math.min(durationMs ?? v + MIN_REEL_MS, v + MIN_REEL_MS));
    if (video.current) video.current.currentTime = v / 1000;
  };
  const setEnd = (ms: number) => setEndMs(Math.max(startMs + 100, Math.min(ms, durationMs ?? ms)));

  function toggle() {
    const v = video.current;
    if (!v) return;
    if (playing) return v.pause();
    if (v.currentTime * 1000 < startMs || v.currentTime * 1000 >= endMs) v.currentTime = startMs / 1000;
    void v.play();
  }

  const sliderCls = 'h-11 w-full';
  return (
    <section aria-label="Trim the video" className="grid gap-3 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
      {asset.view_url && durationMs == null && !loadError && <div className="md:col-span-2"><Wait active message="Loading the video" usually="This takes a few seconds." scroll={false} /></div>}
      <div className="relative mx-auto aspect-[9/16] w-full max-w-72 overflow-hidden rounded-lg bg-black">
        {asset.view_url ? (
          <video
            ref={video}
            src={asset.view_url}
            poster={asset.poster_url ?? undefined}
            preload="metadata"
            playsInline
            muted
            onLoadedMetadata={onMeta}
            onError={() => setLoadError(true)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(e) => {
              if (e.currentTarget.currentTime * 1000 >= endMs) e.currentTarget.pause();
            }}
            className="size-full object-cover"
          />
        ) : (
          <p className="p-4 text-sm text-white">No preview link for this video.</p>
        )}
      </div>
      <div className="grid content-start gap-3">
        {loadError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">This browser could not load the video.</p>}
        <button type="button" onClick={toggle} disabled={!durationMs} className={`${secondary} min-w-52 justify-self-start`}>
          {playing ? 'Pause' : 'Play the trimmed part'}
        </button>
        <p className="text-xs text-neutral-600 dark:text-neutral-400">This player has no sound. To hear the song with your video, use Suggest speed changes below.</p>
        <label className="grid gap-1 text-sm">
          Start: {secs(startMs)} s
          <input type="range" className={sliderCls} min={0} max={durationMs ?? 0} step={100} value={startMs} disabled={!durationMs} onChange={(e) => setStart(Number(e.target.value))} />
        </label>
        <label className="grid gap-1 text-sm">
          End: {secs(endMs)} s
          <input type="range" className={sliderCls} min={0} max={durationMs ?? 0} step={100} value={endMs} disabled={!durationMs} onChange={(e) => setEnd(Number(e.target.value))} />
        </label>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button type="button" className={secondary} onClick={() => setEnd(Math.min(startMs + MAX_REEL_MS, durationMs ?? 0))}>Use up to 90 s</button>
          <span aria-live="polite" className={result.problems.length ? 'font-medium text-red-700 dark:text-red-300' : ''}>
            Length {secs(endMs - startMs)} s{durationMs ? ` of ${secs(durationMs)} s` : ''}
          </span>
        </div>
        {result.problems.length > 0 && (
          <ul role="alert" className="list-disc rounded-md bg-red-50 p-3 pl-7 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
            {result.problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
      </div>
    </section>
  );
}
