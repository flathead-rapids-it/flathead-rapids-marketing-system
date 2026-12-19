'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { helpFor, type Term } from '../lib/glossary';
import { trapFocusIndex } from '../lib/measure';

/**
 * THE info icon, used for every metric term on every page (Objectives, Measure, Posts, Reels, Library).
 * Tap or click or Enter opens a sheet with the full glossary entry. On a desktop, hover or keyboard focus shows a short tip first.
 * Nothing renders for a term the glossary does not know.
 */
export function InfoIcon({ metric, label }: { metric: string; label: string }) {
  const help = helpFor(metric);
  const [open, setOpen] = useState(false);
  const [tip, setTip] = useState<DOMRect | null>(null);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); btn.current?.focus(); }, []);
  const showTip = () => { if (btn.current) setTip(btn.current.getBoundingClientRect()); };
  useEffect(() => {
    if (!tip) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setTip(null); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [tip]);
  if (!help) return null;
  return (
    <>
      <button
        ref={btn} type="button" data-info-icon={metric} aria-haspopup="dialog" aria-expanded={open} aria-label={`About ${label}`}
        aria-describedby={tip ? `${id}-tip` : undefined}
        onClick={() => { setTip(null); setOpen(true); }}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') showTip(); }}
        onPointerLeave={() => setTip(null)}
        onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) showTip(); }}
        onBlur={() => setTip(null)}
        className="relative inline-grid size-11 shrink-0 place-items-center text-xs font-semibold leading-none text-neutral-700 -m-[14px] dark:text-neutral-300"
      >
        <span aria-hidden className="grid size-5 place-items-center rounded-full border border-neutral-400 dark:border-neutral-500">i</span>
      </button>
      {tip && !open && typeof document !== 'undefined' && createPortal(<Tip id={`${id}-tip`} at={tip} help={help} label={label} />, document.body)}
      {open && typeof document !== 'undefined' && createPortal(<InfoSheet id={id} label={label} help={help} onClose={close} />, document.body)}
    </>
  );
}

function Tip({ id, at, help, label }: { id: string; at: DOMRect; help: Term; label: string }) {
  const width = 288;
  const left = Math.max(8, Math.min(at.left + at.width / 2 - width / 2, window.innerWidth - width - 8));
  const below = at.bottom + 8;
  return (
    <div id={id} role="tooltip" style={{ left, top: below, width }} className="pointer-events-none fixed z-50 rounded-lg bg-neutral-900 p-2 text-xs text-white shadow-lg [overflow-wrap:anywhere] dark:bg-neutral-100 dark:text-neutral-900">
      <p className="font-semibold">{label}</p>
      <p>{help.means}</p>
      <p className="mt-1 opacity-80">Press Enter or click for more.</p>
    </div>
  );
}

function InfoSheet({ id, label, help, onClose }: { id: string; label: string; help: Term; onClose: () => void }) {
  const closeBtn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab') return;
      // Keep Tab inside the sheet: it wraps from the last control to the first and back.
      const items = [...(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])];
      e.preventDefault();
      items[trapFocusIndex(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey)]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const parts: [string, string][] = [['What it means', help.means], ['Why it matters', help.matters], ['How to influence it', help.influence], ['Where it comes from', help.platforms]];
  if (help.note) parts.push(['Differences between platforms', help.note]);
  return (
    <div className="fixed inset-0 z-50 grid items-end sm:place-items-center" role="presentation">
      <button type="button" tabIndex={-1} aria-label="Close" onClick={onClose} className="absolute inset-0 bg-black/40" />
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} className="relative max-h-[85vh] w-full overflow-y-auto rounded-t-xl bg-white p-4 text-neutral-900 shadow-xl [overflow-wrap:anywhere] sm:max-w-md sm:rounded-xl dark:bg-neutral-900 dark:text-neutral-100">
        <div className="mb-2 flex items-start justify-between gap-2">
          <h2 id={`${id}-t`} className="text-base font-semibold">{label}</h2>
          <button ref={closeBtn} type="button" onClick={onClose} className="min-h-11 shrink-0 rounded-lg border border-neutral-300 px-4 text-sm dark:border-neutral-700">Close</button>
        </div>
        <dl className="grid gap-3 text-sm">
          {parts.map(([k, v]) => <div key={k}><dt className="font-medium">{k}</dt><dd className="text-neutral-700 dark:text-neutral-300">{v}</dd></div>)}
        </dl>
        <p className="mt-3 text-xs text-neutral-600 dark:text-neutral-400">
          Checked against Meta&apos;s documentation: {help.check}. {help.checkNote}
          {help.source.map((u, i) => <span key={u}>{i === 0 ? ' Source: ' : ', '}<a href={u} target="_blank" rel="noreferrer" className="underline">{new URL(u).hostname}{new URL(u).pathname.split('/').filter(Boolean).slice(-1)[0] ? ` / ${new URL(u).pathname.split('/').filter(Boolean).slice(-1)[0]}` : ''}</a></span>)}
        </p>
      </div>
    </div>
  );
}

/** A metric name with its info icon, for column headers, tile titles and form labels. */
export function MetricLabel({ metric, label }: { metric: string; label: string }) {
  return <span className="inline-flex items-center gap-1">{label}<InfoIcon metric={metric} label={label} /></span>;
}
