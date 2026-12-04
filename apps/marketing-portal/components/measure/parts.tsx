'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import Wait from '../Wait';
import { ApiError } from '../../lib/api';
import {
  barPct, deltaChip, linePath, loadPhase, platformName, shownScope, SLOW_MS, QUALITY,
  type Banner, type Card, type Crumb, type Scope, type Shown, type Unit,
} from '../../lib/measure';

// Same box in every state: one centered column, so the page does not jump when data arrives.
export const PAGE = 'mx-auto grid w-full max-w-3xl content-start gap-6 p-4';
export const CARD = 'rounded-lg border border-neutral-200 p-3 dark:border-neutral-800';
const LINE_COLORS = ['#2563eb', '#db2777', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];

/** Query-string values of the page, read after mount (the pages are static files). null until then. */
export function useParams(): { params: URLSearchParams | null; set: (k: string, v: string | null) => void } {
  const [params, setParams] = useState<URLSearchParams | null>(null);
  useEffect(() => setParams(new URLSearchParams(window.location.search)), []);
  const set = useCallback((k: string, v: string | null) => {
    setParams((p) => {
      const n = new URLSearchParams(p ?? undefined);
      if (v === null || v === '') n.delete(k); else n.set(k, v);
      window.history.replaceState(null, '', `${window.location.pathname}${n.toString() ? `?${n}` : ''}`);
      return n;
    });
  }, []);
  return { params, set };
}

/**
 * Runs `fn` when `key` changes. Shows a skeleton of height `minH` for the first 3 s, then the shared Wait notice.
 * When it reloads (a chip was tapped) the old numbers stay on screen, dimmed, so nothing jumps.
 */
export function Load<T>({ fn, deps, minH = 'min-h-40', label, children }: {
  fn: () => Promise<T>; deps: string; minH?: string; label: string; children: (data: T) => React.ReactNode;
}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const [tries, setTries] = useState(0);
  const latest = useRef(fn);
  latest.current = fn;

  useEffect(() => {
    let live = true;
    setLoading(true); setError(null); setSlow(false);
    const timer = setTimeout(() => live && setSlow(true), SLOW_MS);
    latest.current()
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : 'Could not load the numbers.'))
      .finally(() => { clearTimeout(timer); if (live) { setLoading(false); setSlow(false); } });
    return () => { live = false; clearTimeout(timer); };
  }, [deps, tries]);

  const phase = loadPhase({ hasData: data !== null, loading, error, slow });
  if (phase === 'error') return <div className={minH}><Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} scroll={false} /></div>;
  if (phase === 'skeleton' || phase === 'wait') {
    return (
      <div className={`grid content-start gap-2 ${minH}`} aria-busy="true">
        {phase === 'wait' ? <Wait active message={label} usually="Usually about 2 s." scroll={false} /> : <div className="min-h-12" />}
        <div className="h-full min-h-24 rounded-lg bg-neutral-100 motion-safe:animate-pulse dark:bg-neutral-900" />
      </div>
    );
  }
  return (
    <div className={`${minH} ${phase === 'ready' ? '' : 'opacity-60'}`} aria-busy={phase !== 'ready'}>
      {phase === 'refreshing_slow' && <Wait active message={label} usually="Usually about 2 s." scroll={false} className="mb-2" />}
      {children(data as T)}
    </div>
  );
}

export function Chips<T extends string | number>({ label, value, options, onPick }: {
  label: string; value: T; options: { value: T; label: string }[]; onPick: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={String(o.value)} type="button" aria-pressed={o.value === value} onClick={() => onPick(o.value)}
          className={`min-h-11 rounded-full border px-4 text-sm ${o.value === value ? 'border-brand bg-brand font-semibold text-white' : 'border-neutral-300 dark:border-neutral-700'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Crumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Where you are" className="flex min-h-6 flex-wrap items-center gap-1 text-sm text-neutral-600 dark:text-neutral-400">
      {items.map((c, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1">
          {i > 0 && <span aria-hidden>›</span>}
          {c.href ? <Link href={c.href} className="min-h-6 underline">{c.label}</Link> : <span className="truncate font-medium text-neutral-900 dark:text-neutral-100">{c.label}</span>}
        </span>
      ))}
    </nav>
  );
}

export function Banners({ items }: { items: Banner[] }) {
  return (
    <>
      {items.map((b, i) => (
        <p key={i} role={b.tone === 'warn' ? 'alert' : 'status'} className={`rounded-md p-3 text-sm ${b.tone === 'warn' ? 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100' : 'bg-neutral-100 dark:bg-neutral-900'}`}>{b.text}</p>
      ))}
    </>
  );
}

/** A value, or "—" with its reason. The reason is visible text, not only a tooltip, so a phone can read it. */
export function Value({ s, className = '', showNote = false }: { s: Shown; className?: string; showNote?: boolean }) {
  return (
    <span className={className}>
      <span className={s.na ? 'text-neutral-500' : ''} aria-label={s.na ? 'Not available' : undefined}>{s.text}</span>
      {s.na && showNote && s.note && <span className="block text-xs font-normal text-neutral-600 dark:text-neutral-400">{s.note}</span>}
    </span>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="grid min-h-24 content-center gap-1 rounded-lg border border-dashed border-neutral-300 p-4 text-sm dark:border-neutral-700">
      <p className="font-medium">{title}</p>
      {children && <p className="text-neutral-600 dark:text-neutral-400">{children}</p>}
    </div>
  );
}

export function Sparkline({ values, w = 120, h = 32 }: { values: (number | null)[]; w?: number; h?: number }) {
  const d = linePath(values, w, h);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} role="img" aria-label={d ? 'Last days, trend line' : 'No trend yet'} preserveAspectRatio="none" className="text-brand">
      {d ? <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /> : <line x1="0" x2={w} y1={h - 2} y2={h - 2} stroke="currentColor" strokeOpacity="0.2" strokeDasharray="3 3" />}
    </svg>
  );
}

const CHIP_TONE = { good: 'text-green-800 dark:text-green-300', bad: 'text-red-800 dark:text-red-300', grey: 'text-neutral-500' } as const;

export function KpiCard({ card, basis, settling = false }: { card: Card; basis?: string; settling?: boolean }) {
  const v = shownScope(card.current, card.unit);
  const chip = deltaChip(card.delta);
  const q = card.current.basis ?? basis;
  return (
    <div className={`${CARD} grid min-h-40 content-between gap-1`}>
      <div>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">{card.label}</p>
        <Value s={v} className="text-2xl font-semibold" />
        {v.na && v.note && <p className="text-xs text-neutral-600 dark:text-neutral-400">{v.note}</p>}
        {/* one reserved line, so "settling" appearing does not move anything */}
        <p className="min-h-4 text-xs text-neutral-500">
          {!v.na && q ? (q === 'reach' ? 'by reach' : q === 'views' ? 'by views' : q) : ''}
          {!v.na && settling && <span className="text-amber-800 dark:text-amber-300">{q ? ' · ' : ''}settling</span>}
        </p>
      </div>
      <div>
        <p className={`text-xs font-medium ${CHIP_TONE[chip.tone]}`}>{chip.arrow} {chip.text}</p>
        <Sparkline values={card.sparkline.map((p) => p.value)} />
      </div>
    </div>
  );
}

/** Fixed-height line chart. A missing point breaks the line; it is never drawn as 0. */
export type Line = { key: string; points: { period: string; value: number | null }[] };
export function TrendChart({ series, unit, labels }: { series: Line[]; unit: Unit; labels?: Record<string, string> }) {
  const W = 320, H = 192;
  const all = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v !== null);
  const max = all.length ? Math.max(...all) : 0;
  const first = series[0]?.points[0]?.period, last = series[0]?.points.at(-1)?.period;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label="Trend over the chosen days" preserveAspectRatio="none">
        <line x1="0" x2={W} y1={H - 2} y2={H - 2} stroke="currentColor" strokeOpacity="0.2" />
        {series.map((s, i) => {
          const d = linePath(s.points.map((p) => p.value), W, H, 6, max);
          return d ? <path key={s.key} d={d} fill="none" stroke={LINE_COLORS[i % LINE_COLORS.length]} strokeWidth="2" vectorEffect="non-scaling-stroke" /> : null;
        })}
      </svg>
      <div className="flex justify-between text-xs text-neutral-600 dark:text-neutral-400">
        <span>{first ?? ''}</span>
        <span>{all.length ? `Highest ${shownScope({ value: max, availability: 'ok', n_ok: 1, n_na: 0, n_pending: 0 }, unit).text}` : 'No numbers in these days'}</span>
        <span>{last ?? ''}</span>
      </div>
      {series.length > 1 && (
        <ul className="mt-1 flex flex-wrap gap-3 text-xs">
          {series.map((s, i) => <li key={s.key} className="flex items-center gap-1"><span aria-hidden className="inline-block size-2 rounded-full" style={{ background: LINE_COLORS[i % LINE_COLORS.length] }} />{labels?.[s.key] ?? platformName(s.key)}</li>)}
        </ul>
      )}
    </div>
  );
}

/** One row per item with a bar. Rows with no number show "—" and no bar. */
export function BarRows({ rows, unit, onPick, hrefFor }: {
  rows: { key: string; label: string; scope: Scope | null; note?: string }[]; unit: Unit; onPick?: (key: string) => void; hrefFor?: (key: string) => string | null;
}) {
  const max = Math.max(0, ...rows.map((r) => r.scope?.value ?? 0));
  return (
    <ul className="grid gap-2">
      {rows.map((r) => {
        const s = shownScope(r.scope, unit);
        const pct = barPct(r.scope?.value ?? null, max);
        const inner = (
          <>
            <span className="flex justify-between gap-2 text-sm"><span className="truncate">{r.label}</span><Value s={s} className="font-medium" /></span>
            <span aria-hidden className="mt-1 block h-2 rounded bg-neutral-100 dark:bg-neutral-900">{pct !== null && <span className="block h-2 rounded bg-brand" style={{ width: `${pct}%` }} />}</span>
            {r.note && <span className="block text-xs text-neutral-600 dark:text-neutral-400">{r.note}</span>}
          </>
        );
        const href = hrefFor?.(r.key);
        return (
          <li key={r.key}>
            {href ? <Link href={href} className="block min-h-11 py-1">{inner}</Link>
              : onPick ? <button type="button" onClick={() => onPick(r.key)} className="block min-h-11 w-full py-1 text-left">{inner}</button>
              : <div className="min-h-11 py-1">{inner}</div>}
          </li>
        );
      })}
    </ul>
  );
}

export function QualityChip({ q }: { q: string | null | undefined }) {
  if (!q || !QUALITY[q]) return null;
  return <span className="rounded bg-neutral-100 px-1.5 text-xs dark:bg-neutral-900">{QUALITY[q]}</span>;
}

export const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="mb-2 text-base font-semibold">{children}</h2>;
