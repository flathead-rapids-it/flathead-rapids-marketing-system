'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { frameAt, VIDEO_LAYER, type Plan } from '@frys/reel-plan';
import ReelStage, { type ReelStageHandle } from './ReelStage';
import OverlayHandles from './reel/OverlayHandles';
import { useVideoOverlays } from './reel/VideoOverlays';
import { useLook } from './reel/LookRow';
import Wait from './Wait';
import { beatFramesOf } from './ReelPreviewPane';
import { FPS } from '../lib/preview/clock';
import type { Frame, Source } from '../lib/preview/draw';
import { SLOW_WAIT_MS, cropFrame, videoSync, type CropBox } from '../lib/preview/video';

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';
const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;

/**
 * The video Reel as it will look: the source video in the 9:16 crop with the plan's cuts and speed changes, and the chosen song as the clock.
 * A hidden <video> (muted) is the picture source; the canvas of ReelStage draws it. While playing, the video plays by itself at the speed of the plan
 * and is moved only when it drifts; paused, it is moved to the exact frame. The song is never re-seeked in place (see ReelStage).
 * The preview is not the file: the file is made at the last step. Original sound is not played here.
 */
export default function ReelVideoStage({ videoUrl, crop, plan, beatMs, audioUrl, songOffsetMs, volume, onHead, onPlaying }: {
  videoUrl: string;
  /** The 9:16 box in source pixels. */
  crop: CropBox;
  /** reel-plan/1 of kind video. */
  plan: object;
  beatMs: number | null;
  audioUrl: string | null;
  songOffsetMs: number;
  /** 0 to 1. */
  volume: number;
  onHead?: (ms: number) => void;
  onPlaying?: (playing: boolean) => void;
}) {
  const stage = useRef<ReelStageHandle>(null);
  const vo = useVideoOverlays();
  const look = useLook();
  const video = useRef<HTMLVideoElement>(null);
  const lastSeek = useRef<number | null>(null);
  const [tries, setTries] = useState(0);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const [slow, setSlow] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [ms, setMs] = useState(0);

  const p = plan as Plan;
  const total = p.total_frames;
  const totalMs = Math.round((total * 1000) / FPS);
  const bf = beatFramesOf(beatMs);

  // The Wait notice appears only when the video has made the person wait more than 3 s.
  useEffect(() => {
    if (!busy || failed) return setSlow(false);
    const t = setTimeout(() => setSlow(true), SLOW_WAIT_MS);
    return () => clearTimeout(t);
  }, [busy, failed]);

  const frame = useMemo(() => (size ? (n: number) => cropFrame(frameAt(p, n, { beatFrames: bf, beatMs: beatMs ?? undefined }), crop, size.w, size.h) : () => ({ layers: [], flash: 0 })), [p, bf, beatMs, crop, size]);
  const sources = useMemo<Record<string, Source | undefined>>(() => (size && video.current ? { [VIDEO_LAYER]: video.current as unknown as Source } : {}), [size]);

  const sync = useCallback((f: Frame, isPlaying: boolean) => {
    const v = video.current;
    if (!v || f.source_ms == null || v.readyState < 1) return;
    const out = videoSync({ nowMs: v.currentTime * 1000, targetMs: f.source_ms, speed: f.speed ?? 1, playing: isPlaying, seeking: v.seeking, lastSeekAt: lastSeek.current, at: performance.now() });
    if (v.playbackRate !== out.rate) v.playbackRate = out.rate;
    if (out.seekToMs != null) {
      lastSeek.current = performance.now();
      v.currentTime = Math.min(out.seekToMs / 1000, v.duration || out.seekToMs / 1000);
    }
    if (out.play && v.paused) void v.play().catch(() => undefined);
    if (!out.play && !v.paused) v.pause();
  }, []);

  const onTime = useCallback((t: number) => { setMs(t); onHead?.(t); }, [onHead]);
  // The overlay editor above moves this stage and learns where it is.
  const reg = vo?.registerSeek;
  useEffect(() => { reg?.((t) => stage.current?.seek(t)); return () => reg?.(null); }, [reg]);
  const rep = vo?.reportHead;
  useEffect(() => { rep?.(ms); }, [rep, ms]);
  const onPlay = useCallback((v: boolean) => {
    setPlaying(v);
    if (!v) video.current?.pause();
    onPlaying?.(v);
  }, [onPlaying]);

  return (
    <div className="grid w-full max-w-64 content-start gap-2">
      <div className="relative mx-auto w-44 md:w-64">
        {/* A hidden element still decodes; display:none would not in every browser. */}
        <video
          key={`${videoUrl}|${tries}`}
          ref={video}
          src={videoUrl}
          muted
          playsInline
          preload="auto"
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none absolute size-px opacity-0"
          onLoadedData={(e) => {
            const v = e.currentTarget;
            v.width = v.videoWidth;
            v.height = v.videoHeight;
            setSize({ w: v.videoWidth, h: v.videoHeight });
            setBusy(false);
            setFailed(false);
          }}
          onError={() => { setFailed(true); setBusy(false); }}
          onSeeking={() => setBusy(true)}
          onSeeked={() => { setBusy(false); stage.current?.redraw(); }}
          onWaiting={() => setBusy(true)}
          onPlaying={() => setBusy(false)}
          onCanPlay={() => setBusy(false)}
        />
        <ReelStage
          ref={stage}
          frameAt={frame}
          totalFrames={total}
          photos={sources}
          audioUrl={audioUrl}
          songOffsetMs={songOffsetMs}
          volume={volume}
          overlays={vo?.ed.list}
          overlayArt={vo?.art}
          look={look}
          width={540}
          beforeDraw={sync}
          onTime={onTime}
          onPlayingChange={onPlay}
        />
        {vo && <OverlayHandles overlays={vo.ed.list} selectedId={vo.ed.selectedId} headMs={ms} art={vo.art} totalMs={vo.ed.totalMs} onSelect={(id) => vo.ed.select(id, { seek: true })} onChange={vo.ed.update} />}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className={`${btn} min-w-24`} disabled={!size} onClick={() => (playing ? stage.current?.pause() : void stage.current?.play())}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <input
          type="range"
          aria-label="Position in the Reel"
          min={0}
          max={Math.max(1, totalMs)}
          step={10}
          value={Math.min(ms, totalMs)}
          disabled={!size}
          onChange={(e) => stage.current?.seek(Number(e.target.value))}
          className="h-11 min-w-0 flex-1"
        />
        <span className="w-16 text-right text-xs tabular-nums">{mmss(ms)}</span>
      </div>
      <Wait active={slow} message="Loading the video" usually="Long videos can take a little while." error={failed ? 'This browser could not load the video.' : null} onRetry={() => { setFailed(false); setBusy(true); setSize(null); setTries((n) => n + 1); }} scroll={false} />
      <p className="text-xs text-neutral-600 dark:text-neutral-400">Preview with the song and your speed changes. The final file is made in the last step. Tap the picture to play.</p>
    </div>
  );
}
