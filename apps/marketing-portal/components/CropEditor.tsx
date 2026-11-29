/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useRef, useState } from 'react';
import { useApi } from './Shell';
import { ApiError, type Variant } from '../lib/api';
import { PRESET_LABEL, aspectOf, clampRect, moveRect, nudge, resizeRect, sameRect, toCropInput, toRect, type Corner, type Rect } from '../lib/crop';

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
  const ar = aspectOf(variant.width, variant.height);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [rect, setRect] = useState<Rect>(toRect(variant));
  const [saved, setSaved] = useState<Rect>(toRect(variant));
  const [source, setSource] = useState<Variant['focus_source']>(variant.focus_source);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ d: Drag; start: Rect; px: number; py: number } | null>(null);

  // Keep the saved crop valid once the real image size is known.
  useEffect(() => {
    if (!size) return;
    setRect((r) => clampRect(r, size.w, size.h, ar));
  }, [size, ar]);

  const scale = () => (size && box.current ? size.w / box.current.clientWidth : 1);
  const dirty = !sameRect(rect, saved);

  function onPointerDown(e: React.PointerEvent, d: Drag) {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { d, start: rect, px: e.clientX, py: e.clientY };
  }

  function onPointerMove(e: React.PointerEvent) {
    const g = drag.current;
    if (!g || !size || !box.current) return;
    const k = scale();
    const dx = (e.clientX - g.px) * k;
    const dy = (e.clientY - g.py) * k;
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
      const res = await api.autoVariants(variant.asset_id);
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

  const pct = (v: number, total: number) => `${(v / total) * 100}%`;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Crop: {PRESET_LABEL[variant.preset]}</h3>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${source === 'manual' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100' : 'bg-neutral-100 dark:bg-neutral-900'}`}>
          {source === 'manual' ? '✎ Manual crop' : '✦ Auto crop'}
        </span>
        {dirty && <span className="text-xs text-neutral-500">Not saved</span>}
      </div>

      <div ref={box} className="relative select-none self-start overflow-hidden rounded-lg bg-neutral-100 dark:bg-neutral-900" style={{ touchAction: 'none' }}>
        <img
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
              left: pct(rect.x, size.w),
              top: pct(rect.y, size.h),
              width: pct(rect.w, size.w),
              height: pct(rect.h, size.h),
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
