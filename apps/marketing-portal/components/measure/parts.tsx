'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Wait from '../Wait';
import NotFound from '../NotFound';
import { Sparkline, TrendChart } from './TrendChart';
import { useApi } from '../Shell';
import { ApiError } from '../../lib/api';
import { helpFor } from '../../lib/metricHelp';
import { setParams as setUrlParams, URL_EVENT } from '../../lib/deeplink';
import {
  barPct, deltaChip, loadPhase, previousRange, qs, shownScope, SLOW_MS, QUALITY, trapFocusIndex,
  type Banner, type Card, type Crumb, type Range, type Scope, type Shown, type Trend, type Unit,
} from '../../lib/measure';

// Same box in every state: one centered column, so the page does not jump when data arrives.
// minmax(0,1fr) lets the column shrink below its content, and overflow-wrap:anywhere lets a long title, id or URL break: no sideways scroll at 320 px.
export { Sparkline, TrendChart };
export type { Line } from './TrendChart';
export const PAGE = 'mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] content-start gap-6 p-4 [overflow-wrap:anywhere]';
export const CARD = 'rounded-lg border border-neutral-200 p-3 dark:border-neutral-800';

/** Query-string values of the page, read after mount (the pages are static files). null until then. */
export function useParams(): { params: URLSearchParams | null; set: (k: string, v: string | null) => void; setMany: (c: Record<string, string | null>) => void } {
  const [params, setParams] = useState<URLSearchParams | null>(null);
  useEffect(() => {
    // Re-read on Back/Forward and on URL changes made anywhere on the page.
    const read = () => setParams(new URLSearchParams(window.location.search));
    read();
    window.addEventListener('popstate', read);
    window.addEventListener(URL_EVENT, read);
    return () => { window.removeEventListener('popstate', read); window.removeEventListener(URL_EVENT, read); };
  }, []);
  // One history entry per change, so Back steps through range and chip changes.
  const setMany = useCallback((c: Record<string, string | null>) => setUrlParams(c, 'push'), []);
  const set = useCallback((k: string, v: string | null) => setUrlParams({ [k]: v }, 'push'), []);
  return { params, set, setMany };
}

/**
 * Runs `fn` when `key` changes. Shows a skeleton of height `minH` for the first 3 s, then the shared Wait notice.
 * When it reloads (a chip was tapped) the old numbers stay on screen, dimmed, so nothing jumps.
 */
export function Load<T>({ fn, deps, minH = 'min-h-40', label, children, onError }: {
  fn: () => Promise<T>; deps: string; minH?: string; label: string; children: (data: T) => React.ReactNode;
  /** Return a node to show instead of the retry notice (for example Not found on a 404). Return null for the default. */
  onError?: (e: ApiError) => React.ReactNode;
}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const [tries, setTries] = useState(0);
  const latest = useRef(fn);
  latest.current = fn;

  useEffect(() => {
    let live = true;
    setLoading(true); setError(null); setApiError(null); setSlow(false);
    const timer = setTimeout(() => live && setSlow(true), SLOW_MS);
    latest.current()
      .then((d) => live && setData(d))
      .catch((e) => { if (!live) return; setApiError(e instanceof ApiError ? e : null); setError(e instanceof ApiError ? e.message : 'Could not load the numbers.'); })
      .finally(() => { clearTimeout(timer); if (live) { setLoading(false); setSlow(false); } });
    return () => { live = false; clearTimeout(timer); };
  }, [deps, tries]);

  const phase = loadPhase({ hasData: data !== null, loading, error, slow });
  const custom = phase === 'error' && apiError && onError ? onError(apiError) : null;
  if (custom) return <div className={minH}>{custom}</div>;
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
    <nav aria-label="Where you are" className="flex min-h-11 flex-wrap items-center gap-1 text-sm text-neutral-600 dark:text-neutral-400">
      {items.map((c, i) => (
        <span key={i} className="flex min-w-0 max-w-full items-center gap-1">
          {i > 0 && <span aria-hidden>›</span>}
          {c.href ? <Link href={c.href} title={c.label} className="inline-flex min-h-11 max-w-[40vw] items-center truncate underline sm:max-w-xs">{c.label}</Link> : <span title={c.label} className="line-clamp-2 min-w-0 break-words font-medium text-neutral-900 dark:text-neutral-100">{c.label}</span>}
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

const CHIP_TONE = { good: 'text-green-800 dark:text-green-300', bad: 'text-red-800 dark:text-red-300', grey: 'text-neutral-500' } as const;

export function KpiCard({ card, basis, settling = false }: { card: Card; basis?: string; settling?: boolean }) {
  const v = shownScope(card.current, card.unit);
  const chip = deltaChip(card.delta);
  const q = card.current.basis ?? basis;
  return (
    <div className={`${CARD} grid min-h-40 content-between gap-1`}>
      <div>
        <p className="flex items-start justify-between gap-1 text-sm text-neutral-600 dark:text-neutral-400"><span>{card.label}</span><InfoButton metric={card.metric} label={card.label} /></p>
        <Value s={v} className="text-2xl font-semibold" />
        {v.na && v.note && <p className="text-xs text-neutral-600 dark:text-neutral-400">{v.note}</p>}
        {/* one reserved line, so "settling" appearing does not move anything */}
        <p className="min-h-4 text-xs text-neutral-500">
          {!v.na && q ? (q === 'reach' ? 'by reach' : q === 'views' ? 'by views' : q) : ''}
          {!v.na && settling && <span className="text-amber-800 dark:text-amber-300">{q ? ' · ' : ''}settling</span>}
        </p>
      </div>
      <div>
        <p title={card.delta ? 'Compared with the days just before' : undefined} className={`text-xs font-medium ${CHIP_TONE[chip.tone]}`}>{chip.arrow} {chip.text}{card.delta && chip.tone !== 'grey' ? ' vs before' : ''}</p>
        <Sparkline values={card.sparkline.map((p) => p.value)} />
      </div>
    </div>
  );
}

/**
 * Range chips for a page: 7, 28, 90 days or a custom From and To. The choice lives in the URL (`days`, or `from` and `to`).
 * `flight` adds a first chip for the page's own default (a campaign's flight dates), shown when none of those are in the URL.
 */
export function RangeControls({ params, set, setMany, range, days, custom, today, flight }: {
  params: URLSearchParams; set: (k: string, v: string | null) => void; setMany: (c: Record<string, string | null>) => void; range: Range; days: number; custom: boolean; today: string; flight?: boolean;
}) {
  const none = flight && !params.has('days') && !params.has('from') && !params.has('to');
  const options = [...(flight ? [{ value: 'flight', label: 'Flight' }] : []), { value: '7', label: '7 days' }, { value: '28', label: '28 days' }, { value: '90', label: '90 days' }, { value: 'custom', label: 'Custom' }];
  const input = 'min-h-11 min-w-0 rounded-lg border border-neutral-300 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900';
  return (
    <div className="grid gap-3">
      <Chips label="Days" value={none ? 'flight' : custom ? 'custom' : String(days)} options={options} onPick={(v) => {
        if (v === 'custom') { setMany({ from: range.from, to: range.to, days: null }); return; }
        setMany({ from: null, to: null, days: v === 'flight' ? null : flight ? v : v === '28' ? null : v });
      }} />
      {custom && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex min-w-0 items-center gap-1">From <input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && set('from', e.target.value)} className={input} /></label>
          <label className="flex min-w-0 items-center gap-1">To <input type="date" value={range.to} min={range.from} max={today} onChange={(e) => e.target.value && set('to', e.target.value)} className={input} /></label>
        </div>
      )}
      {params.has('from') && !custom && <p role="status" className="text-sm text-amber-800 dark:text-amber-300">That date range is not valid (it must end today or earlier and cover at most a year), so the last {days} days are shown.</p>}
    </div>
  );
}

/**
 * The trend chart with its metric chips and a "previous period" toggle. When the toggle is on, a second request for the days
 * before the range draws a dashed line. If that request fails the chart still shows, with a note. Days with no number stay gaps.
 */
export function TrendSection({ metrics, metric, onMetric, range, platform, campaignId, compare, onCompare, settle, title, info }: {
  metrics: { value: string; label: string }[]; metric: string; onMetric: (v: string) => void; range: Range; platform?: string; campaignId?: string;
  compare: boolean; onCompare: (on: boolean) => void; settle: boolean; title?: React.ReactNode; info?: React.ReactNode;
}) {
  const api = useApi();
  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
  const grain = days > 28 ? 'week' : 'day';
  const prev = previousRange(range);
  const q = (r: Range) => qs({ metric, from: r.from, to: r.to, platform, campaign_id: campaignId, grain, split: platform ? '' : 'platform' });
  const label = metrics.find((m) => m.value === metric)?.label ?? metric;
  return (
    <section aria-label="Trend">
      <H2>{title ?? 'Trend'} <InfoButton metric={metric} label={label} />{info}</H2>
      <Chips label="Metric" value={metric} options={metrics} onPick={onMetric} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={compare} onChange={(e) => onCompare(e.target.checked)} className="size-5" />
        Show the days before (dashed line)
      </label>
      <div className="mt-1">
        <Load
          label="Loading the trend" deps={`${q(range)}|${compare ? q(prev) : ''}`} minH="min-h-60"
          fn={async () => {
            const cur = await api.measureTrend(q(range));
            if (!compare) return { cur, prev: null as Trend | null, failed: false };
            try { return { cur, prev: await api.measureTrend(q(prev)), failed: false }; } catch { return { cur, prev: null as Trend | null, failed: true }; }
          }}
        >
          {({ cur, prev: p, failed }) => (cur.empty ? <Empty title="No numbers yet" /> : (
            <>
              <TrendChart series={cur.series} previous={p && !p.empty ? p.series : undefined} unit={cur.unit} grain={cur.grain} settle={settle ? (cur.grain === 'day' ? 3 : 1) : 0} />
              {compare && failed && <p role="status" className="text-xs text-amber-800 dark:text-amber-300">The days before could not be loaded, so only these days are shown.</p>}
              {compare && !failed && p && p.empty && <p className="text-xs text-neutral-600 dark:text-neutral-400">No numbers for the days before ({prev.from} to {prev.to}).</p>}
              {compare && p && !p.empty && <p className="text-xs text-neutral-600 dark:text-neutral-400">Solid line: {range.from} to {range.to}. Dashed line: {prev.from} to {prev.to}. A gap means the number is not available, not 0.</p>}
            </>
          ))}
        </Load>
      </div>
    </section>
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
            <span className="flex justify-between gap-2 text-sm"><span className="min-w-0 break-words" title={r.label}>{r.label}</span><Value s={s} className="font-medium" /></span>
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

/** The Not found (404, or 400 for a malformed ID) or No access (403) screen for a Measure object, else null so Load shows its retry notice. */
export function notFoundFor(what: string, id: string, e: { status: number }): React.ReactNode {
  if (e.status !== 404 && e.status !== 400 && e.status !== 403) return null;
  return <NotFound what={what} id={id} kind={e.status === 403 ? 'forbidden' : 'not_found'} backHref="/measure/" backLabel="Back to Measure" />;
}

export const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="mb-2 text-base font-semibold">{children}</h2>;

/** The "i" button for a metric: opens a sheet with what it means, why it matters and how to influence it. Nothing shows for an unknown metric. */
export function InfoButton({ metric, label }: { metric: string; label: string }) {
  const help = helpFor(metric);
  const [open, setOpen] = useState(false);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); btn.current?.focus(); }, []);
  if (!help) return null;
  return (
    <>
      <button
        ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={`About ${label}`} onClick={() => setOpen(true)}
        className="relative inline-grid size-5 shrink-0 place-items-center rounded-full border border-neutral-400 text-xs font-semibold leading-none text-neutral-700 before:absolute before:-inset-3 before:content-[''] dark:border-neutral-500 dark:text-neutral-300"
      >
        <span aria-hidden>i</span>
      </button>
      {open && typeof document !== 'undefined' && createPortal(<InfoSheet id={id} label={label} help={help} onClose={close} />, document.body)}
    </>
  );
}

function InfoSheet({ id, label, help, onClose }: { id: string; label: string; help: NonNullable<ReturnType<typeof helpFor>>; onClose: () => void }) {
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
  const parts: [string, string][] = [['What it means', help.means], ['Why it matters', help.matters], ['How to influence it', help.influence]];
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
      </div>
    </div>
  );
}

/** A metric name with its info icon, for column headers and tile titles. */
export function MetricLabel({ metric, label }: { metric: string; label: string }) {
  return <span className="inline-flex items-center gap-1">{label}<InfoButton metric={metric} label={label} /></span>;
}
