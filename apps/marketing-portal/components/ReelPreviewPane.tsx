'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useCallback, useMemo, useRef, useState } from 'react';
import { frameAt, type Plan } from '@frys/reel-plan';
import ReelStage, { type ReelStageHandle } from './ReelStage';
import ReelCropEditor from './ReelCropEditor';
import { useStagePhotos } from './useStagePhotos';
import { FPS } from '../lib/preview/clock';
import type { Rect } from '../lib/crop';
import type { Crop, Photo } from '../lib/reels';

const btn = 'min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700';

/** Beat length in output frames, as the render computes it. Without a beat the render default (15) is used. */
export const beatFramesOf = (beatMs: number | null | undefined) => (beatMs && beatMs > 0 ? Math.max(1, Math.round((beatMs * FPS) / 1000)) : 15);

const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;

/**
 * The 9:16 picture of the Reel, with the song as the clock: play, scrub, pick a photo to see it and set its crop.
 * Pinned at the top of the screen on a phone; beside the controls from `md` up. The picture is a preview: the file is made at the last step.
 */
export default function ReelPreviewPane({
  photos, startsMs, plan, beatMs, crops, onCrop, audioUrl, songOffsetMs, volume, onHead, onPlaying,
}: {
  /** In play order. */
  photos: Photo[];
  /** Where each photo's cut is, in Reel ms (same order). */
  startsMs: number[];
  /** reel-plan/1 of the Reel as it is now. Null while there is none. */
  plan: object | null;
  beatMs: number | null;
  crops: Record<string, Crop>;
  /** Null puts the photo back on its Story crop. */
  onCrop: (variantId: string, crop: Crop | null) => void;
  audioUrl: string | null;
  songOffsetMs: number;
  /** 0 to 1. */
  volume: number;
  onHead?: (ms: number) => void;
  onPlaying?: (playing: boolean) => void;
}) {
  const stage = useRef<ReelStageHandle>(null);
  const [playing, setPlaying] = useState(false);
  const [ms, setMs] = useState(0);
  const [sel, setSel] = useState(0);
  const [editing, setEditing] = useState(false);
  const { photos: sources, failed } = useStagePhotos(photos, crops);

  const p = plan as Plan | null;
  const total = p?.total_frames ?? 0;
  const totalMs = Math.round((total * 1000) / FPS);
  const bf = beatFramesOf(beatMs);
  const frame = useMemo(() => (p && p.clips.length ? (n: number) => frameAt(p, n, { beatFrames: bf }) : () => ({ layers: [], flash: 0 })), [p, bf]);

  const onTime = useCallback((t: number) => { setMs(t); onHead?.(t); }, [onHead]);
  const onPlay = useCallback((v: boolean) => { setPlaying(v); onPlaying?.(v); }, [onPlaying]);

  const cur = photos[Math.min(sel, photos.length - 1)];
  const canCrop = !!cur?.originalUrl && !!cur.storyCrop;
  const custom = (id: string) => !!crops[id];

  return (
    <div className="grid content-start gap-3 md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] md:items-start">
      <div className="sticky top-0 z-10 grid gap-2 bg-white/95 py-2 md:static dark:bg-neutral-950/95">
        <div className="mx-auto w-full max-w-[11rem] md:max-w-none">
          {total > 0 ? (
            <ReelStage
              ref={stage}
              frameAt={frame}
              totalFrames={total}
              photos={sources}
              audioUrl={audioUrl}
              songOffsetMs={songOffsetMs}
              volume={volume}
              width={540}
              onTime={onTime}
              onPlayingChange={onPlay}
            />
          ) : (
            <div className="grid aspect-[9/16] w-full place-items-center rounded-lg bg-neutral-900 p-3 text-center text-sm text-white">Pick photos to see the Reel here.</div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={`${btn} min-w-24`} disabled={!total} onClick={() => (playing ? stage.current?.pause() : void stage.current?.play())}>
            {playing ? 'Pause' : 'Play'}
          </button>
          <input
            type="range"
            aria-label="Position in the Reel"
            min={0}
            max={Math.max(1, totalMs)}
            step={10}
            value={Math.min(ms, totalMs)}
            disabled={!total}
            onChange={(e) => stage.current?.seek(Number(e.target.value))}
            className="h-11 min-w-0 flex-1"
          />
          <span className="w-16 text-right text-xs tabular-nums">{mmss(ms)}</span>
        </div>
      </div>

      <div className="grid content-start gap-3">
        <p className="text-xs text-neutral-600 dark:text-neutral-400">Preview. It shows the 9:16 picture with your crops. The final file is made in the last step. Tap the picture to play.</p>
        {failed.length > 0 && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{failed.length} photo{failed.length === 1 ? '' : 's'} could not be shown in the preview. The final Reel is not affected.</p>}
        <ol aria-label="Photos in the Reel" className="flex gap-2 overflow-x-auto pb-1">
          {photos.map((ph, i) => (
            <li key={ph.variantId} className="shrink-0">
              <button
                type="button"
                aria-pressed={i === sel}
                aria-label={`Photo ${i + 1}: ${ph.name}${custom(ph.variantId) ? ', custom crop' : ''}`}
                onClick={() => { setSel(i); stage.current?.seek(startsMs[i] ?? 0); }}
                className={`relative block h-20 w-[45px] overflow-hidden rounded border-2 ${i === sel ? 'border-brand' : 'border-transparent'}`}
              >
                {ph.thumbUrl ? <img src={ph.thumbUrl} alt="" className="size-full object-cover" /> : <span className="block size-full bg-neutral-200 dark:bg-neutral-800" />}
                {custom(ph.variantId) && <span className="absolute inset-x-0 bottom-0 bg-amber-500 text-center text-[10px] font-semibold text-black">Crop</span>}
              </button>
            </li>
          ))}
        </ol>
        {cur && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 truncate text-sm font-medium">Photo {Math.min(sel, photos.length - 1) + 1}: {cur.name}</span>
            <button type="button" className={btn} disabled={!canCrop} onClick={() => { stage.current?.pause(); setEditing(true); }}>Crop</button>
            {custom(cur.variantId) && <button type="button" className={btn} onClick={() => onCrop(cur.variantId, null)}>Reset to Story crop</button>}
            {!canCrop && <span className="text-xs text-neutral-600 dark:text-neutral-400">The full photo is not available, so the crop cannot be changed here.</span>}
          </div>
        )}
        {editing && cur?.originalUrl && cur.storyCrop && (
          <ReelCropEditor
            imageUrl={cur.originalUrl}
            crop={crops[cur.variantId] ?? cur.storyCrop}
            storyCrop={cur.storyCrop}
            onDone={(r: Rect) => { onCrop(cur.variantId, r); setEditing(false); stage.current?.seek(startsMs[sel] ?? 0); }}
            onCancel={() => setEditing(false)}
          />
        )}
      </div>
    </div>
  );
}
