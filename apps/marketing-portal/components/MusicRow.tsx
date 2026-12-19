'use client';

/* eslint-disable @next/next/no-img-element -- Meta cover links; Next image optimizing needs a server */
import { BusyButton } from './ui';
import type { AudioTrack } from '../lib/api';
import { bpmLabel, moodLabel, type TrackInfo } from '../lib/music-filter';
import { trackLength } from '../lib/reels';

/**
 * One track. The title wraps (two lines), and when the row is too narrow the Play and Use buttons drop to a second line
 * instead of pushing the page wider.
 */
export function MusicRow({ t, info, on, busy = false, busyKind, disabled = false, error, picked, onToggle, onPick }: { t: AudioTrack; info?: TrackInfo; on: boolean; busy?: boolean; busyKind?: 'play' | 'use'; disabled?: boolean; error?: string; picked: boolean; onToggle: () => void; onPick: () => void }) {
  return (
    <li className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border p-2 ${picked ? 'border-brand bg-brand/5' : 'border-neutral-200 dark:border-neutral-800'}`}>
      {t.cover_url ? <img src={t.cover_url} alt="" className="size-12 shrink-0 rounded object-cover" /> : <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded bg-neutral-100 dark:bg-neutral-900">♪</span>}
      <span className="min-w-0 flex-1 basis-32 text-sm">
        <span className="line-clamp-2 break-words font-medium">{t.title ?? 'Untitled'}</span>
        <span className="block truncate text-xs text-neutral-600 dark:text-neutral-400">{[t.artist, trackLength(t.duration_ms)].filter(Boolean).join(' · ')}</span>
        {info && info.bpm !== null && <span className="block break-words text-xs text-neutral-600 dark:text-neutral-400">{[bpmLabel(info), moodLabel(info)].join(' · ')}</span>}
      </span>
      <button
        type="button"
        disabled={busy || disabled || (!t.preview_url && !info)}
        aria-busy={(busy && busyKind === 'play') || undefined}
        onClick={onToggle}
        aria-pressed={on}
        aria-label={`${on ? 'Pause' : 'Play'} ${t.title ?? 'track'}`}
        className="flex size-11 shrink-0 items-center justify-center rounded-full border border-neutral-300 text-lg disabled:opacity-40 dark:border-neutral-700"
      >
        {busy && busyKind === 'play' ? <Spin /> : on ? '❚❚' : '▶'}
      </button>
      <BusyButton variant={picked ? 'primary' : 'secondary'} busy={busy && busyKind === 'use'} busyLabel="Loading…" disabled={busy || disabled} onClick={onPick} aria-pressed={picked} className="min-w-28 shrink-0">
        {picked ? 'Picked ✓' : 'Use'}
      </BusyButton>
      {error && <p id={`music-err-${t.audio_id}`} role="alert" className="basis-full text-sm text-red-700 dark:text-red-300">{error}</p>}
    </li>
  );
}

function Spin() {
  return <span aria-hidden className="inline-block size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />;
}
