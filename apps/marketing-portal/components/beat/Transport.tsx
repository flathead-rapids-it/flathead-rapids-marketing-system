'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../Shell';
import { beatTimesReel, beatsCrossed } from '../../lib/beat-plan';
import { audioTimeFor, driftLevel, driftMs, driftText, resyncTarget } from '../../lib/reels';

type Props = {
  /** The song. Without one there is no sound, but the playhead and the click track still run. */
  trackId: string | null;
  /** Beat times in the preview file (ms). */
  beatsMs: number[];
  /** Where Reel time 0 sits in the preview file. */
  offsetMs: number;
  /** Length of the Reel in ms. Play stops here. */
  totalMs: number;
  /** Beat indexes that are bar starts. They get a higher click. */
  downbeats: number[];
  /** The playhead in Reel ms, for the timeline to draw. */
  onHead: (ms: number) => void;
  /** The current playhead, so the scrub bar and the play button start from it. */
  head: number;
  onPlaying?: (playing: boolean) => void;
};

/**
 * Play, a scrub bar and a click-track switch for the beat timeline.
 * The playhead runs on one clock (started after the song has begun); the song follows it and is moved only when it drifts over 120 ms, never while it is seeking, and not twice within 500 ms.
 * The click track plays one short tick on each beat the playhead passes. It is approximate (one screen frame, about 16 ms).
 */
export default function Transport({ trackId, beatsMs, offsetMs, totalMs, downbeats, onHead, head, onPlaying }: Props) {
  const api = useApi();
  const [playing, setPlaying] = useState(false);
  const [click, setClick] = useState(false);
  const [note, setNote] = useState('');
  const [drift, setDrift] = useState<number | null>(null);
  const lastSeek = useRef(0);
  const lastShown = useRef(0);
  const audio = useRef<HTMLAudioElement>(null);
  const ctx = useRef<AudioContext | null>(null);
  const run = useRef({ wall: 0, from: 0, last: 0 });
  const raf = useRef(0);
  const [src, setSrc] = useState<string | null>(null);
  const clickRef = useRef(click);
  clickRef.current = click;

  const times = useRef<number[]>([]);
  times.current = beatTimesReel(beatsMs, offsetMs);
  const downs = useRef<Set<number>>(new Set());
  downs.current = new Set(downbeats);

  const tick = useCallback((high: boolean) => {
    const c = ctx.current;
    if (!c) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.value = high ? 1500 : 1000;
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.4, c.currentTime + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.05);
    o.connect(g).connect(c.destination);
    o.start();
    o.stop(c.currentTime + 0.06);
  }, []);

  const stop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    audio.current?.pause();
    setPlaying(false);
    setDrift(null);
  }, []);

  const frame = useCallback(() => {
    const r = run.current;
    const now = r.from + (performance.now() - r.wall);
    if (now >= totalMs) {
      onHead(totalMs);
      return stop();
    }
    if (clickRef.current) for (const i of beatsCrossed(r.last, now, times.current)) tick(downs.current.has(i));
    r.last = now;
    const a = audio.current;
    if (a && src && !a.paused) {
      const t = performance.now();
      const to = resyncTarget({ audioSec: a.currentTime, videoSec: now / 1000, offsetMs, busy: a.seeking || a.readyState < 2, lastSeekAt: lastSeek.current, now: t });
      if (to != null) {
        lastSeek.current = t;
        a.currentTime = to;
      }
      if (t - lastShown.current > 250) {
        lastShown.current = t;
        setDrift(driftMs(a.currentTime, now / 1000, offsetMs));
      }
    }
    onHead(now);
    raf.current = requestAnimationFrame(frame);
  }, [totalMs, onHead, stop, tick, src, offsetMs]);

  async function play() {
    if (clickRef.current && !ctx.current) ctx.current = new AudioContext();
    if (ctx.current?.state === 'suspended') void ctx.current.resume();
    const start = head >= totalMs ? 0 : head;
    run.current = { wall: performance.now(), from: start, last: start };
    setNote('');
    let url = src;
    if (!url && trackId) {
      // The preview link lasts about 1.5 days, so ask for a fresh one the first time.
      try {
        url = (await api.audioTrack(trackId)).preview_url;
        setSrc(url);
        if (!url) setNote('This song has no preview, so you only see the playhead.');
      } catch {
        setNote('The song preview could not be loaded, so you only see the playhead.');
      }
      run.current = { wall: performance.now(), from: start, last: start };
    }
    const a = audio.current;
    if (a && url) {
      if (a.getAttribute('src') !== url) {
        a.src = url;
        a.load();
        await new Promise<void>((done) => {
          a.addEventListener('loadedmetadata', () => done(), { once: true });
          setTimeout(done, 4000);
        });
        run.current = { wall: performance.now(), from: start, last: start };
      }
      a.currentTime = audioTimeFor(start / 1000, offsetMs);
      lastSeek.current = performance.now();
      try {
        await a.play();
        // Start the clock only now, from where the song really is, so the first frames do not look drifted.
        const want = audioTimeFor(start / 1000, offsetMs);
        const from = Math.abs(a.currentTime - want) < 0.3 && start / 1000 + offsetMs / 1000 >= 0 ? a.currentTime * 1000 - offsetMs : start;
        run.current = { wall: performance.now(), from, last: from };
      } catch {
        setNote('The song preview would not play, so you only see the playhead.');
        run.current = { wall: performance.now(), from: start, last: start };
      }
    }
    setPlaying(true);
    raf.current = requestAnimationFrame(frame);
  }

  // The frame callback changes when props change; restart the loop with the new one while playing.
  useEffect(() => {
    if (!playing) return;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, frame]);

  useEffect(() => stop, [stop]);
  useEffect(() => onPlaying?.(playing), [playing, onPlaying]);

  function seek(ms: number) {
    const v = Math.max(0, Math.min(totalMs, ms));
    run.current = { wall: performance.now(), from: v, last: v };
    if (audio.current && src) {
      lastSeek.current = performance.now();
      audio.current.currentTime = audioTimeFor(v / 1000, offsetMs);
    }
    onHead(v);
  }

  function toggleClick(on: boolean) {
    setClick(on);
    if (on && !ctx.current) ctx.current = new AudioContext();
    if (on) void ctx.current?.resume();
  }

  const b = 'min-h-11 min-w-11 rounded-lg border border-neutral-300 px-3 font-medium dark:border-neutral-700';
  return (
    <div role="group" aria-label="Play the timeline" className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => (playing ? stop() : void play())} className={`${b} bg-brand text-white`}>{playing ? 'Pause' : 'Play'}</button>
      <button type="button" aria-label="Back to the start" onClick={() => seek(0)} className={b}>⏮</button>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={click} onChange={(e) => toggleClick(e.target.checked)} className="size-5" /> Click track
      </label>
      <input
        type="range"
        aria-label="Playhead"
        aria-valuetext={`${(head / 1000).toFixed(1)} seconds`}
        min={0}
        max={Math.max(1, Math.round(totalMs))}
        step={10}
        value={Math.min(head, totalMs)}
        onChange={(e) => seek(Number(e.target.value))}
        className="h-11 min-w-32 flex-1"
      />
      <span className="w-20 text-right text-sm tabular-nums">{(head / 1000).toFixed(1)} / {(totalMs / 1000).toFixed(1)} s</span>
      {drift != null && <DriftBadge ms={drift} />}
      <audio ref={audio} preload="auto" />
      {note && <p role="status" className="basis-full text-sm text-amber-900 dark:text-amber-100">{note}</p>}
      <p className="basis-full text-xs text-neutral-600 dark:text-neutral-400">Approximate: the song and clicks can be off by a fraction of a second. Instagram cannot preview attached music.</p>
    </div>
  );
}

/** Song against picture: green within 40 ms, amber to 120 ms, red beyond. Words as well as colour. */
export function DriftBadge({ ms }: { ms: number }) {
  const l = driftLevel(ms);
  const cls = l === 'good' ? 'border-green-700 text-green-800 dark:text-green-300' : l === 'ok' ? 'border-amber-700 text-amber-900 dark:text-amber-200' : 'border-red-700 text-red-800 dark:text-red-300';
  return (
    <span role="status" aria-label={`Song sync ${driftText(ms)}`} data-testid="drift" className={`rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums ${cls}`}>
      Sync {l === 'good' ? 'good' : l === 'ok' ? 'close' : 'off'} · {driftText(ms)}
    </span>
  );
}
