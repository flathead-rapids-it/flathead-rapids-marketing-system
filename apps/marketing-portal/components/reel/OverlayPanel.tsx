'use client';

import { useEffect, useState } from 'react';
import { drawableText } from '@frys/reel-plan';
import IdChip from '../IdChip';
import { secondary as btn } from '../ui';
import { COLOR_HEX, aspectOf, type OverlayArt } from '../../lib/preview/overlays';
import {
  COLOR_LABEL, FONT_LABEL, MAX_OVERLAY_TEXT, MIN_OVERLAY_MS, MIN_WIDTH, TEXT_COLORS, TEXT_FONTS, fitOverlay, moveIntoSafe, overlayName, safeWarning, type Overlay,
} from '../../lib/reel-overlays';

const field = 'min-h-11 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900';
const secs = (ms: number) => String(Math.round(ms / 10) / 100);

/** A number box that accepts typing and commits on Enter or when it loses focus, so half-typed values never reach the Reel. */
function Num({ label, value, min, max, step = 0.1, unit = 's', onCommit }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onCommit: (v: number) => void }) {
  const [t, setT] = useState(String(value));
  useEffect(() => setT(String(value)), [value]);
  const done = () => {
    const n = Number(t);
    if (t.trim() === '' || !Number.isFinite(n)) return setT(String(value));
    const v = Math.min(max, Math.max(min, n));
    setT(String(v));
    if (v !== value) onCommit(v);
  };
  return (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <span className="flex items-center gap-1">
        <input type="number" inputMode="decimal" min={min} max={max} step={step} value={t} onChange={(e) => setT(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') done(); }} className={`${field} w-full min-w-0`} />
        <span aria-hidden className="text-neutral-600 dark:text-neutral-400">{unit}</span>
      </span>
    </label>
  );
}

const nudge = 0.01;

/**
 * The panel for one selected overlay: its ID, what it shows, size, turn, place, in and out times, fade, Duplicate and Delete.
 * Everything a drag does has a number box, a slider or a button here.
 */
export default function OverlayPanel({ o, art, totalMs, onChange, onDuplicate, onDelete, onClose, compact = false }: {
  o: Overlay;
  art: OverlayArt;
  totalMs: number;
  onChange: (o: Overlay) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClose: () => void;
  /** Phone: a short sheet under the picture, so the picture stays in view. */
  compact?: boolean;
}) {
  const set = (p: Partial<Overlay>) => onChange(fitOverlay({ ...o, ...p }, totalMs));
  const aspect = aspectOf(o, art);
  const warn = safeWarning(o, aspect);
  const len = o.end_ms - o.start_ms;
  const frame = o.kind === 'frame';
  const kindLabel = { stamp: 'Stamp', text: 'Text', logo: 'Logo', frame: 'Frame' }[o.kind];
  return (
    <section aria-label={`${kindLabel}: ${overlayName(o)}`} data-testid="overlay-panel" className={`grid gap-3 rounded-xl border-2 border-amber-500 bg-white p-3 dark:bg-neutral-950 ${compact ? 'max-h-[45dvh] overflow-y-auto overscroll-contain' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="min-w-0 truncate text-base font-semibold">{kindLabel}: {overlayName(o)}</h3>
          <IdChip id={o.id} label="Overlay ID" />
        </div>
        <button type="button" className={`${btn} bg-brand px-4 text-white`} onClick={onClose}>Done</button>
      </div>

      {warn && (
        <div role="alert" className="grid gap-2 rounded-md bg-amber-50 p-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <p>{warn}</p>
          <button type="button" className={btn} onClick={() => onChange(fitOverlay(moveIntoSafe(o, aspect), totalMs))}>Move into safe area</button>
        </div>
      )}

      {o.kind === 'text' && o.style && (
        <div className="grid gap-2">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Text <span className="font-normal text-neutral-600 dark:text-neutral-400">({[...(o.text ?? '')].length} of {MAX_OVERLAY_TEXT})</span></span>
            <input type="text" value={o.text ?? ''} maxLength={MAX_OVERLAY_TEXT * 2} onChange={(e) => set({ text: drawableText(e.target.value) })} className={field} />
            <span className="text-xs text-neutral-600 dark:text-neutral-400">Letters, numbers and common punctuation. Emoji and other scripts cannot be drawn.</span>
          </label>
          {!(o.text ?? '').trim() && <p className="text-sm text-red-700 dark:text-red-300">Type some text, or delete this one. A Reel cannot be made with empty text.</p>}
          <fieldset className="grid gap-1">
            <legend className="text-sm font-medium">Font</legend>
            <div className="grid grid-cols-3 gap-1">
              {TEXT_FONTS.map((f) => (
                <button key={f} type="button" aria-pressed={o.style!.font === f} onClick={() => set({ style: { ...o.style!, font: f } })} className={`${btn} px-1 text-sm ${o.style!.font === f ? 'border-brand bg-brand/10 ring-2 ring-brand' : ''}`}>{FONT_LABEL[f]}</button>
              ))}
            </div>
          </fieldset>
          <fieldset className="grid gap-1">
            <legend className="text-sm font-medium">Colour</legend>
            <div className="grid grid-cols-6 gap-1">
              {TEXT_COLORS.map((c) => (
                <button key={c} type="button" aria-pressed={o.style!.color === c} aria-label={COLOR_LABEL[c]} title={COLOR_LABEL[c]} onClick={() => set({ style: { ...o.style!, color: c } })} className={`min-h-11 rounded-lg border-2 ${o.style!.color === c ? 'border-brand ring-2 ring-brand' : 'border-neutral-300 dark:border-neutral-600'}`} style={{ background: COLOR_HEX[c] }} />
              ))}
            </div>
          </fieldset>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={o.style.outline} onChange={(e) => set({ style: { ...o.style!, outline: e.target.checked } })} className="size-5" />
            <span>Outline</span>
          </label>
        </div>
      )}

      {!frame && (
        <div className="grid gap-2">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Size: {Math.round(o.width * 100)}% of the width</span>
            <input type="range" min={Math.round(MIN_WIDTH * 100)} max={100} value={Math.round(o.width * 100)} onChange={(e) => set({ width: Number(e.target.value) / 100 })} className="h-11 w-full" />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Turn: {Math.round(o.rotation)}°</span>
            <span className="flex items-center gap-2">
              <input type="range" min={-180} max={180} value={Math.round(o.rotation)} onChange={(e) => set({ rotation: Number(e.target.value) })} className="h-11 w-full min-w-0 flex-1" />
              <button type="button" className={btn} onClick={() => set({ rotation: 0 })} disabled={o.rotation === 0}>Straight</button>
            </span>
          </label>
          <div className="grid gap-1">
            <span className="text-sm font-medium">Move</span>
            <div className="grid grid-cols-4 gap-1">
              <button type="button" className={btn} onClick={() => set({ x: o.x - nudge })} aria-label="Move left">←</button>
              <button type="button" className={btn} onClick={() => set({ y: o.y - nudge })} aria-label="Move up">↑</button>
              <button type="button" className={btn} onClick={() => set({ y: o.y + nudge })} aria-label="Move down">↓</button>
              <button type="button" className={btn} onClick={() => set({ x: o.x + nudge })} aria-label="Move right">→</button>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Num label="Shows from (seconds)" unit="s" value={Number(secs(o.start_ms))} min={0} max={Number(secs(o.end_ms - MIN_OVERLAY_MS))} onCommit={(v) => set({ start_ms: Math.round(v * 1000) })} />
        <Num label="Hides at (seconds)" unit="s" value={Number(secs(o.end_ms))} min={Number(secs(o.start_ms + MIN_OVERLAY_MS))} max={Number(secs(totalMs))} onCommit={(v) => set({ end_ms: Math.round(v * 1000) })} />
      </div>
      <label className="grid gap-1 text-sm">
        <span className="font-medium">Fade in and out: {o.fade_ms === 0 ? 'none' : `${secs(o.fade_ms)} s`}</span>
        <input type="range" min={0} max={Math.floor(len / 2)} step={50} value={o.fade_ms} onChange={(e) => set({ fade_ms: Number(e.target.value) })} className="h-11 w-full" />
      </label>

      {!frame && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={o.motion === 'pop-in'} onChange={(e) => set({ motion: e.target.checked ? 'pop-in' : 'none' })} className="size-5" />
          <span>Pop in <span className="text-neutral-600 dark:text-neutral-400">(grows in with a small bounce)</span></span>
        </label>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} onClick={onDuplicate}>Duplicate</button>
        <button type="button" className={`${btn} border-red-700 text-red-800 dark:text-red-300`} onClick={onDelete}>Delete</button>
      </div>
    </section>
  );
}
