'use client';

import { BPM_BANDS, MOOD_LABEL, TRACK_MOODS, type BpmBand, type Filter } from '../lib/music-filter';

const chip = (on: boolean) =>
  `min-h-11 rounded-full border px-4 text-sm ${on ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`;

/**
 * Mood and BPM chips. A chip is a toggle: tap again to clear. 44 px tall, wraps on a phone.
 * `unchecked` shows the note that the moods are a guess until they were checked against real tracks.
 */
export default function MusicFilters({ value, onChange, unchecked }: { value: Filter; onChange: (f: Filter) => void; unchecked: boolean }) {
  return (
    <div className="grid min-w-0 gap-2">
      <div role="group" aria-label="Mood" className="flex flex-wrap gap-2">
        {TRACK_MOODS.map((m) => (
          <button key={m} type="button" aria-pressed={value.mood === m} className={chip(value.mood === m)} onClick={() => onChange({ ...value, mood: value.mood === m ? null : m })}>
            {MOOD_LABEL[m]}
          </button>
        ))}
      </div>
      <div role="group" aria-label="Tempo" className="flex flex-wrap gap-2">
        {(Object.keys(BPM_BANDS) as BpmBand[]).map((b) => (
          <button key={b} type="button" aria-pressed={value.band === b} className={chip(value.band === b)} onClick={() => onChange({ ...value, band: value.band === b ? null : b })}>
            {BPM_BANDS[b].label}
          </button>
        ))}
      </div>
      {unchecked && <p className="break-words text-xs text-neutral-600 dark:text-neutral-400">Moods are a first guess from the sound and are not checked yet. Tempo (BPM) is found by the computer and may be half or double the real beat.</p>}
    </div>
  );
}
