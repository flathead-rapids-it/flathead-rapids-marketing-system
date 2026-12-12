'use client';

/* eslint-disable @next/next/no-img-element -- Meta cover links; Next image optimizing needs a server */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import Wait from './Wait';
import { MOOD_RULE_CHECKED } from '@frys/reel-plan';
import MusicFilters from './MusicFilters';
import { ApiError, type AudioTrack, type CatalogRow } from '../lib/api';
import { bpmLabel, filterActive, filterCatalog, filterView, moodLabel, trackInfo, type CatalogState, type Filter, type TrackInfo } from '../lib/music-filter';
import { audioErrorText, trackLength } from '../lib/reels';

/**
 * Search box, Trending list and a play button per row. One track plays at a time.
 * The preview links come from Meta and last about 1.5 days; they are never saved.
 */
export default function MusicPicker({ selectedId, onPick, disabled = false, initial, onState }: {
  selectedId: string | null;
  onPick: (t: AudioTrack) => void;
  /** The caller is saving the pick: rows cannot be tapped again. */
  disabled?: boolean;
  /** Optional start state (search text and chips), e.g. from the address. The planner passes none. */
  initial?: { q?: string; filter?: Filter };
  /** Optional: told when the search text or a chip changes, so the caller can keep it in the address. */
  onState?: (s: { q: string; filter: Filter }) => void;
}) {
  const api = useApi();
  const [typed, setTyped] = useState(initial?.q ?? '');
  const [q, setQ] = useState((initial?.q ?? '').trim());
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const run = useRef(0);
  const [catalog, setCatalog] = useState<CatalogRow[]>([]);
  const [catalogState, setCatalogState] = useState<CatalogState>('loading');
  const [filter, setFilter] = useState<Filter>(initial?.filter ?? { mood: null, band: null });
  const [busy, setBusy] = useState<{ id: string; kind: 'play' | 'use' } | null>(null);

  useEffect(() => onState?.({ q, filter }), [q, filter]); // eslint-disable-line react-hooks/exhaustive-deps -- onState is a setter that changes every render

  // Load the analyzed catalog when the picker opens, so a chip tapped early shows a wait, not "no match".
  const loadCatalog = useCallback(() => {
    setCatalogState('loading');
    api.audioCatalog().then((c) => { setCatalog(c.data); setCatalogState('ready'); }).catch(() => setCatalogState('failed'));
  }, [api]);
  useEffect(() => loadCatalog(), [loadCatalog]);

  // Search 400 ms after the last key. An empty box shows Trending.
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 400);
    return () => clearTimeout(t);
  }, [typed]);

  const load = useCallback(async () => {
    const mine = ++run.current;
    setLoading(true);
    setError(null);
    try {
      const r = await api.audioSearch(q);
      if (mine === run.current) setTracks(r.data);
      // The search just added rows to our catalog. A failure here is not shown: the list works without the badges.
      api.audioCatalog().then((c) => { if (mine === run.current) { setCatalog(c.data); setCatalogState('ready'); } }).catch(() => undefined);
    } catch (e) {
      if (mine === run.current) {
        setTracks([]);
        setError(e instanceof ApiError ? audioErrorText(e.status, e.message) : 'Could not load music.');
      }
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, [api, q]);
  useEffect(() => void load(), [load]);

  // Stop the sound when the picker goes away.
  useEffect(() => () => audio.current?.pause(), []);

  /** A catalog row has no preview link (we never store one): ask for a fresh one from Meta. */
  async function withLink(t: AudioTrack, kind: 'play' | 'use'): Promise<AudioTrack | null> {
    if (t.preview_url) return t;
    setBusy({ id: t.audio_id, kind });
    try {
      return await api.audioTrack(t.audio_id);
    } catch (e) {
      setRowError({ id: t.audio_id, text: e instanceof ApiError ? audioErrorText(e.status, e.message) : 'Could not load this track.' });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function toggle(t0: AudioTrack) {
    setRowError(null);
    const t = playing === t0.audio_id ? t0 : await withLink(t0, 'play');
    if (!t || !t.preview_url) return;
    if (!audio.current) {
      audio.current = new Audio();
      audio.current.addEventListener('ended', () => setPlaying(null));
      audio.current.addEventListener('error', () => {
        setPlaying(null);
        setRowError({ id: t.audio_id, text: 'This preview would not play. Try another track.' });
      });
    }
    const a = audio.current;
    if (playing === t.audio_id) {
      a.pause();
      setPlaying(null);
      return;
    }
    a.pause(); // only one track at a time
    a.src = t.preview_url;
    setPlaying(t.audio_id);
    a.play().catch(() => {
      setPlaying(null);
      setRowError({ id: t.audio_id, text: 'This preview would not play. Try another track.' });
    });
  }

  const info = new Map<string, TrackInfo>(catalog.map((r) => [r.audio_id, trackInfo(r)]));
  const filtering = filterActive(filter);
  const view = filtering ? filterView(catalogState, filterCatalog(catalog, filter, q).length) : 'list';
  const shown: AudioTrack[] = filtering
    ? filterCatalog(catalog, filter, q).map((r) => ({ audio_id: r.audio_id, title: r.title, artist: r.artist, duration_ms: r.duration_ms, cover_url: null, preview_url: null }))
    : tracks;

  return (
    <section aria-label="Music" className="grid min-w-0 max-w-full gap-3">
      <label className="grid gap-1 text-sm">
        Search music
        <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Song or artist" maxLength={100} className="min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
      </label>
      <MusicFilters value={filter} onChange={setFilter} unchecked={!MOOD_RULE_CHECKED} />
      <h2 className="text-sm font-semibold">{filtering ? 'Tracks we already analyzed' : q ? `Results for “${q}”` : 'Trending'}</h2>
      <p className="break-words text-xs text-neutral-600 dark:text-neutral-400">Facebook gets no Meta music. Preview is approximate: Instagram cannot preview a Reel with attached audio.</p>
      <Wait
        active={filtering ? view === 'loading' : loading}
        message={filtering ? 'Loading the analyzed tracks' : q ? 'Searching for music' : 'Loading the music'}
        usually="This takes a few seconds."
        error={filtering ? (view === 'failed' ? 'Could not load the analyzed tracks.' : null) : error}
        onRetry={filtering ? loadCatalog : () => void load()}
        scroll={false}
        reserve
      />
      {view === 'empty' && <p className="text-sm text-neutral-600 dark:text-neutral-400">No analyzed track matches. Only tracks someone already searched for and opened are here. Clear the filter and search to add more.</p>}
      {!filtering && !loading && !error && tracks.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">No tracks found.</p>}
      <ul aria-busy={loading && !filtering} className={`grid min-w-0 gap-2 ${loading && !filtering ? 'pointer-events-none opacity-50' : ''}`}>
        {shown.map((t) => (
          <MusicRow
            key={t.audio_id}
            t={t}
            info={info.get(t.audio_id)}
            on={playing === t.audio_id}
            busy={busy?.id === t.audio_id}
            busyKind={busy?.kind}
            disabled={disabled}
            error={rowError?.id === t.audio_id ? rowError.text : undefined}
            picked={selectedId === t.audio_id}
            onToggle={() => void toggle(t)}
            onPick={() => void withLink(t, 'use').then((full) => full && onPick(full))}
          />
        ))}
      </ul>
    </section>
  );
}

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
      <button
        type="button"
        disabled={busy || disabled}
        aria-busy={(busy && busyKind === 'use') || undefined}
        onClick={onPick}
        aria-pressed={picked}
        className={`min-h-11 min-w-24 shrink-0 rounded-lg px-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${picked ? 'bg-brand text-white' : 'border border-neutral-300 dark:border-neutral-700'}`}
      >
        {busy && busyKind === 'use' ? <span className="inline-flex items-center gap-2"><Spin />Loading…</span> : picked ? 'Picked ✓' : 'Use'}
      </button>
      {error && <p id={`music-err-${t.audio_id}`} role="alert" className="basis-full text-sm text-red-700 dark:text-red-300">{error}</p>}
    </li>
  );
}

function Spin() {
  return <span aria-hidden className="inline-block size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />;
}
