'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
import { useEffect, useRef, useState } from 'react';
import type { SlotInfo } from './slots';
import type { VariantFiles } from './model';
import type { PreviewMusic } from './source';
import { muted } from './parts';
import { secondary } from '../ui';

export const MUSIC_TAG = 'Preview only. This music is not usable in paid ads.';

/** What the preview says about sound, in one place (tested). */
export function soundNote(slot: SlotInfo, music: PreviewMusic): { tag: string | null; line: string } {
  if (slot.kind !== 'video') return { tag: null, line: 'A picture has no sound.' };
  if (!music) return { tag: null, line: 'This creative has no music. The ad file is silent.' };
  if (!music.url) return { tag: MUSIC_TAG, line: `${music.title}: no preview copy of the music yet. The ad file is silent.` };
  return { tag: MUSIC_TAG, line: `Playing ${music.title}. The ad file you download is silent.` };
}

/**
 * THE preview. One player per page. The Reel always plays with its own music, so the music plays here too,
 * tagged "not usable in paid ads". The ad file itself is silent: the video element is muted and a separate audio element plays the music in step with it.
 * `safe` draws the channel's safe boxes over the picture.
 */
export default function Preview({ slot, files, music, safe }: { slot: SlotInfo; files: VariantFiles | null; music: PreviewMusic; safe: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const [musicOn, setMusicOn] = useState(true);
  const [broken, setBroken] = useState(false);
  const note = soundNote(slot, music);
  const hasMusic = slot.kind === 'video' && !!music?.url;

  useEffect(() => {
    const v = video.current;
    const a = audio.current;
    if (!v || !a) return;
    const sync = () => {
      if (Number.isFinite(a.duration) && a.duration > 0) a.currentTime = v.currentTime % a.duration;
    };
    const play = () => { sync(); if (musicOn) void a.play().catch(() => {}); };
    const pause = () => a.pause();
    v.addEventListener('play', play);
    v.addEventListener('pause', pause);
    v.addEventListener('seeked', sync);
    v.addEventListener('ended', pause);
    return () => {
      v.removeEventListener('play', play);
      v.removeEventListener('pause', pause);
      v.removeEventListener('seeked', sync);
      v.removeEventListener('ended', pause);
    };
  }, [musicOn, files?.url]);

  useEffect(() => {
    const a = audio.current;
    const v = video.current;
    if (!a) return;
    if (!musicOn) a.pause();
    else if (v && !v.paused) void a.play().catch(() => {});
  }, [musicOn]);

  const frame = { aspectRatio: `${slot.w} / ${slot.h}` };
  return (
    <div className="grid gap-2">
      <div className="mx-auto w-full" style={{ maxWidth: `calc(70dvh * ${slot.w / slot.h})` }}>
        <div className="relative w-full overflow-hidden rounded-lg bg-neutral-900" style={frame}>
          {slot.kind === 'video' && files?.url && !broken && (
            <video ref={video} src={files.url} poster={files.poster_url ?? undefined} muted loop playsInline controls preload="metadata" onError={() => setBroken(true)} className="absolute inset-0 size-full object-contain" />
          )}
          {slot.kind === 'image' && files?.url && !broken && <img src={files.url} alt={slot.label} onError={() => setBroken(true)} className="absolute inset-0 size-full object-contain" />}
          {(!files?.url || broken) && (
            <div className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-neutral-300">
              {broken ? 'The file did not load.' : files?.url === null ? 'No file yet.' : 'Loading the file…'}
            </div>
          )}
          {safe &&
            slot.safe.map((b, i) => (
              <div
                key={i}
                aria-hidden
                data-testid="safe-box"
                className="pointer-events-none absolute border-2 border-dashed border-amber-300"
                style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
              />
            ))}
        </div>
      </div>
      {safe && slot.safe.length === 0 && <p className={`text-sm ${muted}`}>This size has no safe zone to draw.</p>}
      {hasMusic && <audio ref={audio} src={music!.url!} loop preload="auto" />}
      {note.tag && (
        <p role="note" className="inline-flex w-fit max-w-full items-center rounded-md bg-amber-100 px-3 py-1.5 text-sm font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          {note.tag}
        </p>
      )}
      <p className={`text-sm ${muted}`}>{note.line}</p>
      {hasMusic && (
        <button type="button" aria-pressed={musicOn} onClick={() => setMusicOn((x) => !x)} className={`${secondary} w-fit text-sm`}>
          {musicOn ? 'Music on' : 'Music off'}
        </button>
      )}
    </div>
  );
}
