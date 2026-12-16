'use client';

import { useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import Media from './Media';
import Wait from './Wait';
import { BusyButton, secondary } from './ui';
import DensityToggle from './DensityToggle';
import { useReelDensity } from './useReelDensity';
import { REEL_GRID } from '../lib/reel-pick-flow';
import { useReveal } from './useReveal';
import { REVEAL_MARGIN } from '../lib/scroll';
import IdChip from './IdChip';
import CopyLink from './CopyLink';
import { ApiError, type Asset, type PhotoSuggestions } from '../lib/api';
import { readParam, setParams } from '../lib/deeplink';
import { DEFAULT_SUGGEST, SHOT_LABEL, SUGGEST_MOODS, derivedCount, droppedNote, fewPhotosNote, paceText, parseMood, parseManualCount, type SuggestPace } from '../lib/reel-suggest';
import { STYLE_LABEL } from '../lib/reels';
import { shortPaceLine, usedText } from '../lib/picked-photos';
import { MAX_PHOTOS, MIN_PHOTOS } from '../lib/reels';

const btn = secondary;

/** Photos shown in this browser session, newest last. They are sent as `avoid` so the next press moves on. */
const RECENT_KEY = 'reel-suggest-recent';
function readRecent(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(-40) : [];
  } catch {
    return [];
  }
}
function writeRecent(ids: string[]) {
  try {
    sessionStorage.setItem(RECENT_KEY, JSON.stringify([...readRecent().filter((x) => !ids.includes(x)), ...ids].slice(-40)));
  } catch {
    /* storage off: the server still draws a new set each time */
  }
}

/**
 * "Suggest photos": pick a mood, get an ordered set from the Library, look at it, remove what you do not want, then use it.
 * It only suggests; the person approves with the Use button. Every press gives a new set (server seed + recent photos list).
 * Mood and count live in the address (?photo_mood=, ?photo_count=), so a link opens the same box.
 */
export default function ReelSuggest({ onUse, pace, lengthMs, current = [] }: { onUse: (assets: Asset[]) => void; /** The photos already picked by hand (for the Replace warning and Undo). Optional. */ current?: Asset[]; /** The song's pace (style, tempo, length), or null when there is no song or the mood style switch is off. */ pace: SuggestPace | null; /** Reel length to size for when there is no song pace. */ lengthMs: number }) {
  const api = useApi();
  const [mood, setMood] = useState<string | null>(null);
  // null = follow the pace (song mood, length). A number = the person chose it.
  const [manual, setManual] = useState<number | null>(null);
  const [result, setResult] = useState<PhotoSuggestions | null>(null);
  const [kept, setKept] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [using, setUsing] = useState(false);
  const [used, setUsed] = useState<{ n: number; replaced: Asset[]; ids: string } | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [resultAt, setResultAt] = useState(0);
  const [density, setDensity] = useReelDensity();
  const resultHead = useRef<HTMLHeadingElement>(null);
  // A click brought a new set: show it. A click used it: show the strip that holds the photos.
  useReveal(resultHead, resultAt, { block: 'start' });
  // Undo puts the old set back. Once the person adds or removes a photo by hand it would drop those edits, so it goes away.
  const currentIds = current.map((a) => a.id).join(',');
  useEffect(() => { if (used && used.ids !== currentIds) setUsed(null); }, [used, currentIds]);
  const [error, setError] = useState<string | null>(null);
  const [useError, setUseError] = useState<string | null>(null);
  const run = useRef(0);

  // Open with what the address says.
  useEffect(() => {
    const q = window.location.search;
    setMood(parseMood(readParam(q, 'photo_mood')));
    setManual(parseManualCount(readParam(q, 'photo_count')));
  }, []);

  function chooseMood(m: string) {
    setMood(m);
    setParams({ photo_mood: m });
  }
  function chooseCount(n: number | null) {
    setManual(n);
    setParams({ photo_count: n === null ? null : String(n) });
  }
  const derived = derivedCount(pace, parseMood(mood), lengthMs);
  const count = manual ?? derived?.count ?? DEFAULT_SUGGEST;

  async function suggest() {
    const m = parseMood(mood);
    if (!m) return;
    const mine = ++run.current;
    setBusy(true);
    setError(null);
    setUsed(null);
    try {
      const r = (await api.suggestPhotos({ mood: m, count, avoid: readRecent() })).data;
      if (mine !== run.current) return;
      writeRecent(r.picks.map((p) => p.asset_id));
      setResult(r);
      setKept(r.picks.map((p) => p.asset_id));
      setRemoved([]);
      setResultAt((n) => n + 1);
    } catch (e) {
      if (mine === run.current) setError(e instanceof ApiError ? e.message : 'Could not suggest photos.');
    } finally {
      if (mine === run.current) setBusy(false);
    }
  }

  async function use() {
    if (!result) return;
    setUsing(true);
    setUseError(null);
    try {
      const assets = await Promise.all(kept.map((id) => api.asset(id)));
      const replaced = current;
      onUse(assets);
      setUsed({ n: assets.length, replaced, ids: assets.map((a) => a.id).join(',') });
    } catch (e) {
      setUseError(e instanceof ApiError ? e.message : 'Could not open one of the photos.');
    } finally {
      setUsing(false);
    }
  }

  const shown = result ? result.picks.filter((p) => kept.includes(p.asset_id)) : [];
  const note = result ? droppedNote(result.dropped) : null;
  const few = result && derived ? fewPhotosNote(result.picks.length, count, derived.style) : null;

  return (
    <section aria-label="Suggest photos" className="grid w-full gap-3 rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
      <h2 className="text-base font-semibold">Suggest photos</h2>
      <p className="text-sm text-neutral-700 dark:text-neutral-300">Pick a mood and the maker chooses and orders photos from the Library. Press again for a different set.</p>
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-sm font-medium">Mood</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {SUGGEST_MOODS.map((m) => (
            <label key={m.id} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border-2 px-3 py-2 text-sm ${mood === m.id ? 'border-brand' : 'border-neutral-300 dark:border-neutral-700'}`}>
              <input type="radio" name="photo-mood" value={m.id} checked={mood === m.id} onChange={() => chooseMood(m.id)} className="size-5" />
              <span><span className="font-medium">{m.label}</span> <span className="text-neutral-600 dark:text-neutral-400">{m.hint}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="grid gap-1 text-sm">
        How many photos: {count}
        <input type="range" min={MIN_PHOTOS} max={MAX_PHOTOS} value={count} onChange={(e) => chooseCount(Number(e.target.value))} className="h-11 w-full" />
      </label>
      {derived && (
        <div className="grid gap-1 text-sm text-neutral-700 dark:text-neutral-300" role="note">
          <p>{shortPaceLine(derived.wanted, derived.holdMs)}.</p>
          <details>
            <summary className="min-h-11 cursor-pointer py-2">Why this number?</summary>
            <p>
            {pace ? `Song pace (${STYLE_LABEL[derived.style]}): ` : `${STYLE_LABEL[derived.style]} pace (no song pace yet): `}
            {paceText(derived.style, derived.bpm)}. For {Math.round((derived.wanted * derived.holdMs) / 1000)} s that is {derived.wanted} {derived.wanted === 1 ? 'photo' : 'photos'}
            {derived.repeats ? `. A Reel uses at most ${MAX_PHOTOS} different photos, so ${MAX_PHOTOS} are asked for and the Reel shows them again, never twice in a row.` : '.'}
            </p>
          </details>
          {manual !== null && manual !== derived.count && (
            <button type="button" className={`${btn} justify-self-start text-sm`} onClick={() => chooseCount(null)}>
              Use the pace&apos;s number ({derived.count})
            </button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <BusyButton variant={result ? 'secondary' : 'primary'} busy={busy} busyLabel="Choosing photos…" disabled={!parseMood(mood)} aria-describedby={parseMood(mood) ? undefined : 'suggest-why'} onClick={() => void suggest()}>
          {result ? 'Suggest again' : 'Suggest photos'}
        </BusyButton>
        {!parseMood(mood) && <span id="suggest-why" className="text-sm text-neutral-700 dark:text-neutral-300">Pick a mood first.</span>}
        <CopyLink params={{ step: 'media', photo_mood: mood, photo_count: manual === null ? null : String(manual) }} />
      </div>

      <Wait active={busy} message="Choosing photos" usually="This takes a few seconds." error={error} onRetry={() => void suggest()} />

      {result && !busy && (
        <>
          <div className={`flex min-h-11 flex-wrap items-center justify-between gap-2 ${REVEAL_MARGIN}`}>
            <h3 ref={resultHead} tabIndex={-1} className="text-sm font-semibold">Suggested: {shown.length} {shown.length === 1 ? 'photo' : 'photos'}</h3>
            <BusyButton busy={using} busyLabel="Opening photos…" disabled={shown.length < MIN_PHOTOS} onClick={() => void use()}>
              {`Use ${shown.length} photos`}
            </BusyButton>
          </div>
          {current.length > 0 && <p className="text-sm text-neutral-700 dark:text-neutral-300">This replaces the {current.length} {current.length === 1 ? 'photo' : 'photos'} you picked.</p>}
          {shown.length < MIN_PHOTOS && <p className="text-sm">A Reel needs at least {MIN_PHOTOS} photos.</p>}
          {useError && <p role="alert" className="text-sm text-red-800 dark:text-red-200">{useError}</p>}
          {used !== null && (
            <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
              {usedText(used.n, used.replaced.length)}
              {used.replaced.length > 0 && <button type="button" className={`${btn} text-sm`} onClick={() => { onUse(used.replaced); setUsed(null); }}>Undo</button>}
            </p>
          )}
          {result.warnings.map((w) => (
            <p key={w} role="status" className="text-sm">{w}</p>
          ))}
          {note && <p className="text-sm text-neutral-700 dark:text-neutral-300">{note}</p>}
          {few && <p role="status" className="text-sm font-medium">{few}</p>}
          {shown.length === 0 && <p className="text-sm">No photos to show. Try another mood, or finish scanning and measuring the Library first.</p>}
          {removed.length > 0 && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              Removed {removed.length}.
              <button type="button" className={`${btn} text-sm`} onClick={() => { setKept(result.picks.map((p) => p.asset_id)); setRemoved([]); }}>Put back</button>
            </p>
          )}
          <div className="flex justify-end"><DensityToggle value={density} onChange={setDensity} /></div>
          <ol aria-label="Suggested photos in order" className={`grid gap-2 ${REEL_GRID[density]}`}>
            {shown.map((p, i) => (
              <li key={p.asset_id} className="grid content-start gap-1 rounded-lg border border-neutral-300 p-1 dark:border-neutral-700">
                <div className="relative">
                  <Media url={p.thumb_url} mime="image/jpeg" alt={p.name ?? 'Suggested photo'} thumb className="aspect-[3/4] w-full" />
                  <span className="absolute top-1 left-1 flex size-6 items-center justify-center rounded-full bg-brand text-xs font-semibold text-white">{i + 1}</span>
                </div>
                <p className="truncate text-xs">{p.name ?? 'Photo'}</p>
                <ul className="flex flex-wrap gap-1 text-xs" aria-label="Why this photo">
                  <li className="rounded bg-neutral-100 px-1.5 py-0.5 font-medium dark:bg-neutral-800">{SHOT_LABEL[p.shot] ?? p.shot}</li>
                  {p.role === 'hero' && <li className="rounded bg-neutral-100 px-1.5 py-0.5 dark:bg-neutral-800">{i === 0 ? 'Opener' : 'Closer'}</li>}
                  {p.reasons.map((r) => (
                    <li key={r} className="rounded bg-neutral-100 px-1.5 py-0.5 dark:bg-neutral-800">{r}</li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-center gap-1">
                  <IdChip id={p.asset_id} label="Photo ID" />
                  <button type="button" className={`${btn} text-sm`} onClick={() => { setKept((k) => k.filter((x) => x !== p.asset_id)); setRemoved((x) => [...x, p.asset_id]); }} aria-label={`Remove ${p.name ?? 'photo'} ${i + 1} from the set`}>
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
