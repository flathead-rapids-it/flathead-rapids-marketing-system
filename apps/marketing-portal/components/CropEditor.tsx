/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import { ApiError, type Variant } from '../lib/api';
import { PRESET_LABEL, aspectOf, clampRect, moveRect, nudge, pointToSource, rectToBox, resizeRect, revealEditor, sameRect, toCropInput, toRect, type Corner, type Rect, type View } from '../lib/crop';

type Drag = { kind: 'move' } | { kind: 'resize'; corner: Corner };

const CORNERS: { c: Corner; cls: string; cursor: string }[] = [
  { c: 'nw', cls: '-left-3 -top-3', cursor: 'nwse-resize' },
  { c: 'ne', cls: '-right-3 -top-3', cursor: 'nesw-resize' },
  { c: 'sw', cls: '-left-3 -bottom-3', cursor: 'nesw-resize' },
  { c: 'se', cls: '-right-3 -bottom-3', cursor: 'nwse-resize' },
];

/**
 * Drag, resize or nudge a crop over the original photo. The rectangle keeps the preset's shape.
 * Save sends it to Asset Studio. "Reset to auto" asks Asset Studio to pick the crop again.
 */
export default function CropEditor({
  variant,
  imageUrl,
  onSaved,
  onClose,
}: {
  variant: Variant;
  imageUrl: string;
  onSaved: (v: Variant) => void;
  onClose: () => void;
}) {
  const api = useApi();
  const rootRef = useRef<HTMLDivElement>(null);
  const ar = aspectOf(variant.width, variant.height);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [rect, setRect] = useState<Rect>(toRect(variant));
  const [saved, setSaved] = useState<Rect>(toRect(variant));
  const [source, setSource] = useState<Variant['focus_source']>(variant.focus_source);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const drag = useRef<{ d: Drag; start: Rect; px: number; py: number; view: View } | null>(null);
  // Where the photo is drawn now (fractional px). The image has no border, padding or letterbox.
  const viewOf = (): View | null => {
    const b = img.current?.getBoundingClientRect();
    return b && b.width > 0 && b.height > 0 ? { left: b.left, top: b.top, width: b.width, height: b.height } : null;
  };

  // Keep the saved crop valid once the real image size is known.
  useEffect(() => {
    if (!size) return;
    setRect((r) => clampRect(r, size.w, size.h, ar));
  }, [size, ar]);

  const dirty = !sameRect(rect, saved);

  function onPointerDown(e: React.PointerEvent, d: Drag) {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const view = viewOf();
    if (view) drag.current = { d, start: rect, px: e.clientX, py: e.clientY, view };
  }

  function onPointerMove(e: React.PointerEvent) {
    const g = drag.current;
    if (!g || !size) return;
    // Same scale as the overlay: source px per display px, from the real (fractional) drawn size.
    const a = pointToSource(g.view, size, g.px, g.py);
    const b = pointToSource(g.view, size, e.clientX, e.clientY);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (g.d.kind === 'move') {
      setRect(moveRect(g.start, dx, dy, size.w, size.h));
      return;
    }
    // The dragged corner's start position plus the pointer movement.
    const c = g.d.corner;
    const cx = c === 'ne' || c === 'se' ? g.start.x + g.start.w : g.start.x;
    const cy = c === 'sw' || c === 'se' ? g.start.y + g.start.h : g.start.y;
    setRect(resizeRect(g.start, c, cx + dx, cy + dy, size.w, size.h, ar));
  }

  const onPointerUp = () => {
    drag.current = null;
  };

  function onKeyDown(e: React.KeyboardEvent) {
    if (!size) return;
    const next = nudge(rect, e.key, e.shiftKey, size.w, size.h, ar);
    if (next) {
      e.preventDefault();
      setRect(next);
    }
  }

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const v = await api.cropVariant(variant.id, toCropInput(rect));
      setSaved(toRect(v));
      setRect(toRect(v));
      setSource(v.focus_source);
      onSaved(v);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the crop.');
    } finally {
      setBusy(null);
    }
  }

  async function resetToAuto() {
    setBusy('reset');
    setError(null);
    try {
      const res = await api.autoVariants(variant.asset_id, variant.preset);
      const v = res.data.find((x) => x.preset === variant.preset);
      if (!v) throw new ApiError('Asset Studio did not return this size.', 500);
      setSaved(toRect(v));
      setRect(toRect(v));
      setSource(v.focus_source);
      onSaved(v);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reset the crop.');
    } finally {
      setBusy(null);
    }
  }

  // Opening the editor (it is keyed by variant) scrolls it into view and focuses it, so it does not open unseen below the fold.
  useEffect(() => {
    if (rootRef.current) revealEditor(rootRef.current, window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }, []);

  // The overlay comes from the same rect that is saved, through rectToBox (a 100x100 view gives percents).
  const shown = size ? rectToBox({ width: 100, height: 100 }, size, rect) : null;

  return (
    <div ref={rootRef} tabIndex={-1} aria-label={`Crop editor: ${PRESET_LABEL[variant.preset]}`} role="group" className="grid scroll-mt-4 gap-3 outline-none">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Crop: {PRESET_LABEL[variant.preset]}</h3>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${source === 'manual' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100' : 'bg-neutral-100 dark:bg-neutral-900'}`}>
          {source === 'manual' ? '✎ Manual crop' : '✦ Auto crop'}
        </span>
        {dirty && <span className="text-xs text-neutral-500">Not saved</span>}
      </div>

      {/* w-fit + justify-self-start: the box must be exactly the photo's size. As a grid item it would
          stretch to the full column width, and the overlay's % left/width would then be measured
          against that wider box, so the drawn box came out wider than the saved crop. */}
      <div className="relative w-fit max-w-full select-none self-start justify-self-start overflow-hidden rounded-lg bg-neutral-100 dark:bg-neutral-900" style={{ touchAction: 'none' }}>
        <img
          ref={img}
          src={imageUrl}
          alt="Original photo"
          draggable={false}
          onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          className="block max-h-[60dvh] w-auto max-w-full"
        />
        {size && (
          <div
            role="group"
            tabIndex={0}
            aria-label={`Crop area, ${rect.w} by ${rect.h} pixels at ${rect.x}, ${rect.y}. Arrow keys move it. Plus and minus resize it. Shift for bigger steps.`}
            onKeyDown={onKeyDown}
            onPointerDown={(e) => onPointerDown(e, { kind: 'move' })}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            className="absolute cursor-move border-2 border-white outline-2 outline-brand focus-visible:outline-4"
            style={{
              left: `${shown!.x}%`,
              top: `${shown!.y}%`,
              width: `${shown!.w}%`,
              height: `${shown!.h}%`,
              boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)',
            }}
          >
            {CORNERS.map(({ c, cls, cursor }) => (
              <span
                key={c}
                aria-hidden
                onPointerDown={(e) => onPointerDown(e, { kind: 'resize', corner: c })}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                className={`absolute size-6 rounded-full border-2 border-white bg-brand ${cls}`}
                style={{ cursor }}
              />
            ))}
          </div>
        )}
      </div>

      <p className="font-mono text-xs" data-testid="crop-numbers">
        Crop in photo pixels: x {rect.x}, y {rect.y}, width {rect.w}, height {rect.h} (photo is {size ? `${size.w} × ${size.h}` : '…'})
      </p>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">Drag the box or its corners. With the box selected: arrow keys move it, + and − resize it, Shift for bigger steps.</p>
      {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={save} disabled={!dirty || busy !== null} className="min-h-11 rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-40">
          {busy === 'save' ? 'Saving…' : 'Save crop'}
        </button>
        <button type="button" onClick={resetToAuto} disabled={busy !== null} className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium disabled:opacity-40 dark:border-neutral-700">
          {busy === 'reset' ? 'Resetting…' : 'Reset to auto'}
        </button>
        <button type="button" onClick={onClose} className="min-h-11 px-3 font-medium underline">
          Done
        </button>
      </div>
    </div>
  );
}
