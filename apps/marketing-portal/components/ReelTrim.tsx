'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Wait from './Wait';
import IdChip from './IdChip';
import VideoClipLane from './beat/VideoClipLane';
import { secondary } from './ui';
import OverlayCanvas from './reel/OverlayCanvas';
import OverlayDesk from './reel/OverlayDesk';
import OverlayHandles from './reel/OverlayHandles';
import { useVideoOverlays } from './reel/VideoOverlays';
import { useLook } from './reel/LookRow';
import { lookCss } from '../lib/reel-look';
import type { Asset } from '../lib/api';
import { MAX_REEL_MS, audioTimeFor, centeredCrop, resyncTarget, videoProblems, videoSetEnd, videoSetStart, type VideoWindow } from '../lib/reels';

export type TrimResult = { startMs: number; endMs: number; durationMs: number | null; crop: { x: number; y: number; w: number; h: number } | null; problems: string[] };

const secs = (ms: number) => (ms / 1000).toFixed(1);

/**
 * Start and end of a video Reel, in a 9:16 frame. The crop is centred; dragging the frame is not built yet.
 * The clip block (VideoClipLane) and the two sliders edit the same start and end. With a song, Play plays the song with the clip
 * (the video's own sound stays off); without one the player is silent.
 */
export default function ReelTrim({ asset, onResult, songUrl = null, songOffsetMs = 0, volume = 1, planned = false, stageRef }: { asset: Asset; onResult: (r: TrimResult) => void; /** A speed plan exists: its preview (with the song) takes this player's place, so there is one preview. `stageRef` gets the empty slot for it. */ planned?: boolean; stageRef?: (el: HTMLDivElement | null) => void; /** Preview link of the song, its start in the song (ms) and its volume 0 to 1. */ songUrl?: string | null; songOffsetMs?: number; volume?: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const lastSeekAt = useRef(0);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [headMs, setHeadMs] = useState(0);
  const vo = useVideoOverlays();
  const look = useLook();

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

  const seek = (ms: number) => {
    if (video.current) video.current.currentTime = ms / 1000;
    setHeadMs(ms);
  };
  // The overlay editor (video Reels) moves this player and learns where it is. Reel time is the video time minus the start.
  const reg = vo?.registerSeek;
  const startRef = useRef(startMs);
  startRef.current = startMs;
  useEffect(() => {
    if (planned) return;
    reg?.((ms) => seek(startRef.current + ms));
    return () => reg?.(null);
  }, [reg, planned]); // eslint-disable-line react-hooks/exhaustive-deps -- seek only uses refs and a setter
  const rep = vo?.reportHead;
  useEffect(() => { if (!planned) rep?.(Math.max(0, headMs - startMs)); }, [rep, planned, headMs, startMs]);
  const apply = (w: VideoWindow) => {
    setStartMs(w.startMs);
    setEndMs(w.endMs);
  };
  const setStart = (ms: number) => {
    const w = videoSetStart({ startMs, endMs }, ms, durationMs);
    apply(w);
    seek(w.startMs);
  };
  const setEnd = (ms: number) => apply(videoSetEnd({ startMs, endMs }, ms, durationMs));

  /** The song follows the video: Reel time is the video time minus the start. */
  const songTime = (videoMs: number) => audioTimeFor((videoMs - startMs) / 1000, songOffsetMs);
  function toggle() {
    const v = video.current;
    if (!v) return;
    if (playing) return v.pause();
    if (v.currentTime * 1000 < startMs || v.currentTime * 1000 >= endMs) v.currentTime = startMs / 1000;
    const a = audio.current;
    if (a && songUrl) {
      a.volume = Math.min(1, Math.max(0, volume));
      a.currentTime = songTime(v.currentTime * 1000);
      lastSeekAt.current = Date.now();
      void a.play().catch(() => undefined);
    }
    void v.play();
  }
  useEffect(() => {
    if (audio.current) audio.current.volume = Math.min(1, Math.max(0, volume));
  }, [volume]);
  useEffect(() => {
    if (playing) return;
    audio.current?.pause();
  }, [playing]);
  useEffect(() => {
    if (planned) video.current?.pause();
  }, [planned]);
  // The red line follows the video while it plays.
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const v = video.current;
      if (v) setHeadMs(v.currentTime * 1000);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing]);

  function onTime(v: HTMLVideoElement) {
    const ms = v.currentTime * 1000;
    if (ms >= endMs) {
      v.pause();
      return;
    }
    const a = audio.current;
    if (!a || !songUrl || a.paused) return;
    const to = resyncTarget({ audioSec: a.currentTime, videoSec: (ms - startMs) / 1000, offsetMs: songOffsetMs, busy: a.seeking || a.readyState < 2, lastSeekAt: lastSeekAt.current, now: Date.now() });
    if (to != null) {
      lastSeekAt.current = Date.now();
      a.currentTime = to;
    }
  }

  const sliderCls = 'h-11 w-full';
  return (
    <section aria-label="Trim the video" className="relative grid gap-3 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
      {asset.view_url && durationMs == null && !loadError && <div className="md:col-span-2"><Wait active message="Loading the video" usually="This takes a few seconds." scroll={false} /></div>}
      <div className={planned ? 'pointer-events-none absolute size-px overflow-hidden opacity-0' : 'relative mx-auto aspect-[9/16] w-full max-w-72 overflow-hidden rounded-lg bg-black'}>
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
            onTimeUpdate={(e) => onTime(e.currentTarget)}
            style={{ filter: lookCss(look) }}
            className="size-full object-cover"
          />
        ) : (
          <p className="p-4 text-sm text-white">No preview link for this video.</p>
        )}
        {vo && !planned && <OverlayCanvas overlays={vo.ed.list} art={vo.art} ms={Math.max(0, headMs - startMs)} />}
        {vo && !planned && <OverlayHandles overlays={vo.ed.list} selectedId={vo.ed.selectedId} headMs={Math.max(0, headMs - startMs)} art={vo.art} totalMs={vo.ed.totalMs} onSelect={(id) => vo.ed.select(id, { seek: true })} onChange={vo.ed.update} />}
        {songUrl && <audio ref={audio} src={songUrl} preload="auto" />}
      </div>
      {planned && <div ref={stageRef} data-testid="plan-preview-slot" className="mx-auto w-full max-w-72" />}
      <div className="grid content-start gap-3">
        {loadError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">This browser could not load the video.</p>}
        {planned ? (
          <p className="text-xs text-neutral-600 dark:text-neutral-400">The preview on the left plays your speed changes with the song. Change the trim and the speed changes are removed.</p>
        ) : (
          <>
            <button type="button" onClick={toggle} disabled={!durationMs} className={`${secondary} min-w-52 justify-self-start`}>
              {playing ? 'Pause' : 'Play the trimmed part'}
            </button>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              {songUrl ? 'The song plays with the video here. The video’s own sound is off.' : 'This player has no sound. To hear the song with your video, use Suggest speed changes below.'}
            </p>
          </>
        )}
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
          <IdChip id={asset.id} label="Video ID" />
        </div>
        {result.problems.length > 0 && (
          <ul role="alert" className="list-disc rounded-md bg-red-50 p-3 pl-7 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
            {result.problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        {vo && <OverlayDesk ed={vo.ed} art={vo.art} part="editor" />}
      </div>
      {durationMs != null && (
        <VideoClipLane durationMs={durationMs} win={{ startMs, endMs }} onChange={apply} onScrub={seek} onSeek={seek} headMs={headMs} videoUrl={asset.view_url} posterUrl={asset.poster_url ?? null} />
      )}
    </section>
  );
}
