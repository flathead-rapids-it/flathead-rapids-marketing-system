'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../Shell';
import Wait from '../Wait';
import IdChip from '../IdChip';
import { useQueryParam } from '../useQueryParam';
import { BusyButton, input, msg, secondary } from '../ui';
import { setParams } from '../../lib/deeplink';
import ReelCard from './ReelCard';
import type { ReelRenderSummary } from '../../lib/api';
import { badgesFor, CHANNEL_NAME, reelTitle, tileReason } from '../../lib/reel-library';
import { CLOSE_PICKER, PICK_FILTERS, PICK_PARAM, PICK_VALUE, isPickOpen, joinPages, mergeFresh, parsePickFilter, pickQueries, pickerEmpty, pickerRows, selectable, usedInLabel, type PickFilter } from '../../lib/reel-picker';
import { reelLength } from '../../lib/reels';

const PAGE = 20;
/** How often tiles that are still making are refreshed. */
const POLL_MS = 5_000;
const SEARCH_MS = 300;

type Api = ReturnType<typeof useApi>;
/**
 * One page for a chip, asking Studio to filter (status, archived, q). Making needs two calls, so
 * it has no older pages: shortcut: Making Reels are few; add a joint cursor if that changes.
 */
async function loadPage(api: Api, filter: PickFilter, q: string, before: string | null) {
  const qs = pickQueries(filter, q);
  if (qs.length > 1) {
    const pages = await Promise.all(qs.map((o) => api.reelRenders(PAGE, before, o)));
    return { data: joinPages(pages.map((p) => p.data)), next: null as string | null };
  }
  const r = await api.reelRenders(PAGE, before, qs[0]);
  return { data: r.data, next: r.next_cursor ?? null };
}

export type ReelPickerProps = {
  /** The Reel already on the post. Its tile says "Attached". */
  value?: string | null;
  /** Called with the chosen, ready Reel. Return a promise: the button shows a spinner until it settles. A throw is shown under the bar and the picker stays open. */
  onUse: (r: ReelRenderSummary) => void | Promise<void>;
  /** Where "Make a new Reel" goes. Omit to hide the tile. */
  makeHref?: string;
  /** A line shown above "Use this Reel" for the chosen Reel (for example "Already in another post"). Null for none. Not blocking. */
  warn?: (r: ReelRenderSummary) => string | null;
  /** Button text. Default "Use this Reel". */
  useLabel?: string;
  /** Spinner text while onUse runs. Default "Adding…". */
  busyLabel?: string;
  /** Tailwind classes for the sticky bar's `bottom` offset. Default sits above the phone tab bar. */
  barClass?: string;
};

/**
 * A poster grid of every Reel, to pick one from. Search and filter live in the address (?rq, ?rf).
 * Only a ready Reel can be chosen; the others say why on the tile. Choosing marks the tile; "Use this Reel" calls onUse.
 * The screen that opens it owns ?pick=reel (see useReelPickOpen) and passes the Reel to onUse.
 */
export default function ReelPicker({ value = null, onUse, makeHref, warn, useLabel = 'Use this Reel', busyLabel = 'Adding…', barClass = 'bottom-[var(--tabbar-h)] md:bottom-0' }: ReelPickerProps) {
  const api = useApi();
  const [rows, setRows] = useState<ReelRenderSummary[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [using, setUsing] = useState(false);
  const [useError, setUseError] = useState<string | null>(null);

  const [qParam, setQParam, qReady] = useQueryParam('rq');
  const [filterParam, setFilterParam] = useQueryParam('rf');
  const filter = parsePickFilter(filterParam);
  const [text, setText] = useState('');
  const [serverQ, setServerQ] = useState('');
  const seeded = useRef(false);
  useEffect(() => {
    if (!qReady || seeded.current) return;
    seeded.current = true;
    setText(qParam ?? '');
    setServerQ((qParam ?? '').trim());
  }, [qReady, qParam]);
  useEffect(() => {
    if (!seeded.current) return;
    const t = setTimeout(() => {
      setServerQ(text.trim());
      setQParam(text.trim() || null);
    }, SEARCH_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const qRef = useRef(serverQ);
  qRef.current = serverQ;
  const filterRef = useRef(filter);
  filterRef.current = filter;

  // First page. Old tiles stay on screen while a new search loads.
  useEffect(() => {
    if (!qReady) return;
    let live = true;
    setError(null);
    setRefreshing(true);
    loadPage(api, filter, serverQ, null)
      .then((r) => {
        if (!live) return;
        setRows(r.data);
        setCursor(r.next);
      })
      .catch((e) => live && setError(msg(e, 'Could not load the Reels.')))
      .finally(() => live && setRefreshing(false));
    return () => {
      live = false;
    };
  }, [api, qReady, serverQ, filter, tries]);

  // Tiles that are still making update on their own and become pickable without a reload.
  const anyMaking = !!rows?.some((r) => r.status !== 'complete' && r.status !== 'failed');
  useEffect(() => {
    if (!anyMaking) return;
    let live = true;
    const id = setInterval(() => {
      loadPage(api, filterRef.current, qRef.current, null)
        .then((r) => live && setRows((cur) => mergeFresh(cur ?? [], r.data)))
        .catch(() => { /* the next tick tries again */ });
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [api, anyMaking]);

  async function more() {
    setLoadingMore(true);
    setMoreError(null);
    try {
      const r = await loadPage(api, filter, serverQ, cursor);
      setRows((cur) => [...(cur ?? []), ...r.data.filter((n) => !(cur ?? []).some((c) => c.id === n.id))]);
      setCursor(r.next);
    } catch (e) {
      setMoreError(msg(e, 'Could not load more Reels.'));
    } finally {
      setLoadingMore(false);
    }
  }

  const shown = pickerRows(rows ?? [], filter, text);
  const empty = rows ? pickerEmpty(rows.length, shown.length, !!cursor, !!text.trim()) : null;
  const current = (rows ?? []).find((r) => r.id === chosen) ?? null;
  const ok = !!current && selectable(current);

  async function use() {
    if (!current || !ok) return;
    setUsing(true);
    setUseError(null);
    try {
      await onUse(current);
    } catch (e) {
      setUseError((e instanceof Error && e.message) || 'Could not use this Reel.');
    } finally {
      setUsing(false);
    }
  }

  const posted = current ? badgesFor(current).published.map((c) => CHANNEL_NAME[c]) : [];
  const warning = current && ok ? warn?.(current) ?? null : null;

  return (
    <section aria-label="Choose a Reel" className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 flex-1 basis-56">
          <span className="sr-only">Search Reels by name, music or ID</span>
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name, music or ID" className={`${input} w-full`} />
        </label>
        {makeHref && <Link href={makeHref} className={`${secondary} px-3`}>+ Make a new Reel</Link>}
      </div>
      <div role="group" aria-label="Filter Reels" className="flex flex-wrap gap-2">
        {PICK_FILTERS.map((f) => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilterParam(f.id === 'all' ? null : f.id)} className={`${secondary} px-3 text-sm ${filter === f.id ? 'border-neutral-900 dark:border-neutral-100' : ''}`}>
            {f.label}
          </button>
        ))}
      </div>
      {error && !rows && <Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} />}
      {error && rows && <Wait active={false} message="" error={error} onRetry={() => setTries((n) => n + 1)} scroll={false} />}
      {!rows && !error && <Wait active message="Loading your Reels" usually="This takes a few seconds." scroll={false} />}
      {rows && refreshing && <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">Updating…</p>}
      {rows && rows.length === 0 && !cursor && !error && (
        <div className="grid justify-items-start gap-3 rounded-lg border border-dashed border-neutral-300 p-4 dark:border-neutral-700">
          <p>No Reels yet.</p>
          {makeHref && <Link href={makeHref} className={`${secondary} px-3`}>Make a Reel</Link>}
        </div>
      )}
      {empty && !(rows && rows.length === 0 && !cursor) && <p className="text-neutral-600 dark:text-neutral-400">{empty}</p>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
        {shown.map((r) => {
          const can = selectable(r);
          const reason = tileReason(r);
          const attached = r.id === value;
          const on = r.id === chosen;
          return (
            <li key={r.id} className="grid content-start gap-1">
              <button
                type="button"
                aria-pressed={on}
                aria-disabled={!can || undefined}
                aria-label={`${reelTitle(r)}${can ? '' : `. ${reason}`}`}
                onClick={() => can && setChosen(on ? null : r.id)}
                className={`grid gap-1 rounded-lg border-2 p-2 text-left text-sm ${on ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'} ${can ? 'hover:border-neutral-500' : 'cursor-not-allowed opacity-60'}`}
              >
                <ReelCard r={r} states usedIn />
                {attached && <span className="text-xs font-medium">✓ Attached now</span>}
                {on && <span className="text-xs font-medium">✓ Chosen</span>}
                {reason && <span className="text-xs text-neutral-700 dark:text-neutral-300">{reason}</span>}
              </button>
              <IdChip id={r.id} label="Reel ID" />
            </li>
          );
        })}
      </ul>
      {moreError && <Wait active={false} message="" error={moreError} onRetry={() => void more()} scroll={false} />}
      {cursor && <BusyButton variant="secondary" className="justify-self-start" busy={loadingMore} busyLabel="Loading older Reels…" onClick={() => void more()}>Show older Reels</BusyButton>}
      <div className={`sticky ${barClass} z-10 -mx-4 grid gap-2 border-t border-neutral-200 bg-white/95 px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950/95`} data-pick-bar>
        {current && ok ? (
          <div className="min-w-0 text-sm">
            <p className="truncate font-medium">{reelTitle(current)}{current.duration_ms ? ` · ${reelLength(current.duration_ms)}` : ''}</p>
            <p className="flex flex-wrap items-center gap-x-3 text-neutral-700 dark:text-neutral-300">
              {usedInLabel(current.used_in) && <span>{usedInLabel(current.used_in)}</span>}
              {posted.length > 0 && <span>Posted on {posted.join(' and ')}</span>}
              <Link href={`/reels/view/?id=${encodeURIComponent(current.id)}`} className="min-h-11 content-center underline">Open Reel</Link>
            </p>
          </div>
        ) : (
          <p className="text-sm text-neutral-700 dark:text-neutral-300">Tap a ready Reel to choose it.</p>
        )}
        {warning && <p className="text-sm text-amber-800 dark:text-amber-300">{warning}</p>}
        {useError && <p role="alert" className="text-sm text-red-800 dark:text-red-300">{useError}</p>}
        <BusyButton busy={using} busyLabel={busyLabel} disabled={!ok} onClick={() => void use()}>{useLabel}</BusyButton>
      </div>
    </section>
  );
}

/** Is the picker open (?pick=reel)? Opening pushes a history entry, so Back closes the picker first. Closing removes ?pick and the picker's own ?rq and ?rf. */
export function useReelPickOpen(): [boolean, (open: boolean) => void] {
  const [v, set] = useQueryParam(PICK_PARAM);
  const setOpen = useCallback((open: boolean) => (open ? set(PICK_VALUE, 'push') : setParams(CLOSE_PICKER, 'replace')), [set]);
  return [isPickOpen(v), setOpen];
}

/** The picker as a full-screen sheet (phone and desktop). Escape or Close calls onClose; focus returns to the button that opened it. */
export function ReelPickerDialog({ onClose, ...props }: ReelPickerProps & { onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, []);
  return (
    <div role="dialog" aria-modal="true" aria-label="Choose a Reel" className="fixed inset-0 z-[60] overflow-y-auto bg-white p-4 dark:bg-neutral-950">
      <div className="grid gap-3">
        <header className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Choose a Reel</h2>
          <button ref={closeRef} type="button" onClick={onClose} className={`${secondary} px-4`}>Close</button>
        </header>
        <ReelPicker barClass="bottom-0" {...props} />
      </div>
    </div>
  );
}
