'use client';

import { BusyButton } from './ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from './Shell';
import { useAuth } from './AuthProvider';
import LibraryStatsBar from './LibraryStatsBar';
import LibraryFilterForm from './LibraryFilters';
import LibrarySearch from './LibrarySearch';
import LibrarySort from './LibrarySort';
import LibraryGrid from './LibraryGrid';
import LibraryDetail from './LibraryDetail';
import LibraryViews from './LibraryViews';
import LibraryCollections from './LibraryCollections';
import LibraryBulkSlot from './LibraryBulkSlot';
import { LibraryProvider, useShortcuts } from './LibraryContext';
import NotFound from './NotFound';
import StartHere, { LibraryEmpty, useStartHere } from './StartHere';
import { emptyKind } from '../lib/startHere';
import Wait from './Wait';
import { useQueryParam } from './useQueryParam';
import { setParams } from '../lib/deeplink';
import { useScrollLock } from './useScrollLock';
import { useHeldAssets } from './useHeldAssets';
import { SHORTCUT_HELP, type ShortcutHandlers } from '../lib/shortcuts';
import { ApiError, type Asset, type LibraryFacets } from '../lib/api';
import { useLibraryPeople } from './faces/useLibraryPeople';
import { NO_FILTERS, filtersFromSearch, filtersToParams, appendUnique, canHidePhoto, canManageHidden, toQuery, toSearchQuery, type LibraryFilters } from '../lib/library';

/** The Library page: it owns the filters, the list, paging and the address bar. The parts live in Library*.tsx. */
export default function Library() {
  return (
    <LibraryProvider>
      <LibraryPage />
    </LibraryProvider>
  );
}

function LibraryPage() {
  const api = useApi();
  const { account } = useAuth();
  const canHide = canHidePhoto(account);
  const admin = canManageHidden(account);
  const [draft, setDraft] = useState<LibraryFilters>(NO_FILTERS);
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const { withPeople, chipsFor } = useLibraryPeople(api, filters);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [open, setOpen] = useState<Asset | null>(null);
  // The open item lives in the address bar as ?asset=<id>, so reload, Back and a shared link all land on it.
  const [assetId, setAssetId] = useQueryParam('asset');
  const [missing, setMissing] = useState<'not_found' | 'forbidden' | null>(null);
  // Filters are read from the address bar once, before the first load.
  const [urlReady, setUrlReady] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [help, setHelp] = useState(false);
  // "Loading…" gets a spinner only after 3 s, so a quick load does not flash.
  const [slow, setSlow] = useState(false);
  // True when the API has no /library/search yet (404). The page then uses GET /assets for one release.
  const [legacy, setLegacy] = useState(false);
  const [facets, setFacets] = useState<LibraryFacets | null>(null);
  // First-run card. Read after mount (storage is a browser thing), so the first paint never shows it.
  const tips = useStartHere('library', account?.localAccountId);
  const sentinel = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  // Each first-page load gets a number. An answer for an older number is dropped (the filter changed meanwhile).
  const run = useRef(0);

  /** One page, from the search API, or from GET /assets when the API is older than this page. */
  const fetchPage = useCallback(
    async (cursor?: string | null) => {
      if (!legacy) {
        try {
          return await api.librarySearch(toSearchQuery(await withPeople(filters), cursor));
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          setLegacy(true);
        }
      }
      return api.assets(toQuery(await withPeople(filters), cursor));
    },
    [api, filters, legacy, withPeople]
  );

  /** First page for the current filters. Replaces the list and starts the cursor over. */
  const load = useCallback(async () => {
    const mine = ++run.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    try {
      const res = await fetchPage();
      if (mine !== run.current) return;
      setAssets(res.data);
      setNextCursor(res.next_cursor ?? null);
    } catch (e) {
      if (mine !== run.current) return;
      setError(e instanceof ApiError ? e.message : 'Could not load the library.');
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, [fetchPage]);

  useEffect(() => {
    const f = filtersFromSearch(window.location.search, admin);
    setDraft(f);
    setFilters(f);
    setUrlReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (urlReady) void load();
  }, [load, urlReady]);

  useEffect(() => {
    if (!loading) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [loading]);

  // Facets (counts, popular tags, which sorts are ready) are asked for only while the filter form is on screen:
  // the sheet on a phone, always on a wide screen. A failure is quiet.
  useEffect(() => {
    if (!urlReady || legacy) return;
    const wide = typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 768px)').matches;
    if (!sheet && !wide) return;
    let live = true;
    withPeople(filters).then((f2) => api.libraryFacets(toSearchQuery(f2))).then((f) => live && setFacets(f)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api, filters, sheet, urlReady, legacy, version, withPeople]);

  // Keeps the panel in step with ?asset=: looks in the loaded list first, then asks the API (a link to an older photo).
  useEffect(() => {
    if (!assetId) {
      setOpen(null);
      setMissing(null);
      return;
    }
    if (open?.id === assetId) return;
    const hit = assets.find((a) => a.id === assetId);
    if (hit) {
      setMissing(null);
      setOpen(hit);
      return;
    }
    if (loading || !urlReady) return;
    let live = true;
    api
      .asset(assetId)
      .then((a) => live && (setMissing(null), setOpen(a)))
      .catch((e) => live && (setOpen(null), setMissing(e instanceof ApiError && e.status === 403 ? 'forbidden' : 'not_found')));
    return () => {
      live = false;
    };
  }, [assetId, assets, loading, urlReady, open?.id, api]);

  /** The next page, appended. Does nothing while a load is running or at the end. */
  const loadMore = useCallback(async () => {
    if (!nextCursor || loading || loadingMore) return;
    const mine = run.current;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await fetchPage(nextCursor);
      if (mine !== run.current) return;
      setAssets((have) => appendUnique(have, res.data));
      setNextCursor(res.next_cursor ?? null);
    } catch (e) {
      if (mine !== run.current) return;
      setError(e instanceof ApiError ? e.message : 'Could not load more.');
    } finally {
      if (mine === run.current) setLoadingMore(false);
    }
  }, [fetchPage, nextCursor, loading, loadingMore]);

  // Loads the next page by itself when the bottom of the list comes near. After an error it waits for the button.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !nextCursor || error || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [nextCursor, error, loadMore, assets.length]);

  useScrollLock(!!open || sheet || help);

  // Focus goes back to the tile that opened the panel.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const from = opener.current;
    return () => {
      if (from?.isConnected) from.focus();
    };
  }, [open]);

  const close = useCallback(() => {
    setAssetId(null, 'push');
    setOpen(null);
  }, [setAssetId]);

  useEffect(() => {
    if (!open && !help) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (help) setHelp(false);
      else close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, help, close]);

  // Delete with Undo: the panel closes at once, the API call comes after the 8 s hold.
  const closeForHold = useCallback(() => {
    setAssetId(null, 'replace');
    setOpen(null);
  }, [setAssetId]);
  const gone = useCallback((id: string) => {
    setAssets((have) => have.filter((x) => x.id !== id));
    setVersion((v) => v + 1);
  }, []);
  const { shown, hold } = useHeldAssets(api, assets, closeForHold, gone);

  const apply = useCallback((f: LibraryFilters) => {
    setDraft(f);
    setFilters(f);
    setSheet(false);
    setParams(filtersToParams(f), 'replace');
  }, []);

  // Search and sort apply at once and keep the other filters the person has already applied.
  const patch = useCallback((p: Partial<LibraryFilters>) => apply({ ...filters, ...p }), [apply, filters]);
  const onSearch = useCallback((q: string) => patch({ q }), [patch]);

  // A tag, rating or flag was saved in the panel: the grid and the open photo take the new values.
  const onUpdated = useCallback((id: string, p: Partial<Asset>) => {
    setAssets((have) => have.map((a) => (a.id === id ? { ...a, ...p } : a)));
    setOpen((o) => (o && o.id === id ? { ...o, ...p } : o));
  }, []);

  // Arrow keys move through the loaded list while a photo is open. Rate and flag keys are registered by the detail panel (U2).
  const handlers = useMemo<ShortcutHandlers>(() => {
    const step = (by: number) => {
      if (!open) return;
      const next = shown[shown.findIndex((a) => a.id === open.id) + by];
      if (next) {
        setOpen(next);
        setAssetId(next.id, 'replace');
      }
    };
    return {
      search: () => searchBox.current?.focus(),
      help: () => setHelp((h) => !h),
      next: () => step(1),
      previous: () => step(-1),
    };
  }, [open, shown, setAssetId]);
  useShortcuts(handlers);

  const chips = chipsFor(apply);
  const viewQuery = useMemo(() => new URLSearchParams(Object.entries(filtersToParams(filters)).filter(([, v]) => v) as [string, string][]).toString(), [filters]);

  return (
    <main className="flex min-h-0 flex-1 flex-col md:flex-row">
      <LibraryFilterForm draft={draft} setDraft={setDraft} sheet={sheet} setSheet={setSheet} admin={admin} facets={facets} onApply={apply} />

      {sheet && <div aria-hidden="true" className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setSheet(false)} />}

      <section aria-label="Results" className="min-w-0 flex-1 scroll-pb-[calc(var(--tabbar-space)+4.5rem)] overflow-y-auto p-4">
        <div className="mb-3 md:hidden">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-xl font-semibold">Library</h1>
            <button type="button" onClick={() => setSheet(true)} className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium dark:border-neutral-700">
              Filters{chips.length ? ` (${chips.length})` : ''}
            </button>
          </div>
        </div>
        {!legacy && (
          <div className="mb-3 grid gap-2 md:grid-cols-[1fr_16rem]">
            <LibrarySearch ref={searchBox} value={filters.q} onSearch={onSearch} />
            <LibrarySort filters={filters} ready={facets?.sorts_ready ?? null} onChange={patch} />
          </div>
        )}
        {legacy && <p className="mb-3 rounded-md bg-neutral-100 p-3 text-sm dark:bg-neutral-900">Search and sorting are off while the Library service updates. Reload in a minute.</p>}
        {chips.length > 0 && (
          <ul aria-label="Active filters" className="mb-3 flex flex-wrap gap-2">
            {chips.map((c) => (
              <li key={c.key}>
                <button type="button" onClick={c.remove} aria-label={`Remove filter ${c.label}`} className="min-h-11 max-w-full truncate rounded-full bg-neutral-100 px-4 text-sm dark:bg-neutral-900">
                  {c.label} <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <LibraryCollections collection={filters.collection} onPick={(id) => patch({ collection: id ?? '' })} refreshKey={version} />
        <LibraryViews query={viewQuery} admin={admin} onLoad={(query) => apply({ ...filtersFromSearch(`?${query}`, admin) })} />
        {tips.shown && !loading && !error && (
          <StartHere title="Start here" lines={['Tap a photo to open it, add tags and give it a rating.', 'Use Search and Filters to find a photo.', 'Press and hold a photo to select many.']} onDismiss={tips.dismiss} />
        )}
        {assetId && missing && <div className="mb-4"><NotFound what="asset" id={assetId} kind={missing} backHref="/library/" backLabel="Back to Library" /></div>}
        <LibraryStatsBar admin={admin} refreshKey={version} />
        <p aria-live="polite" className="mb-3 text-sm text-neutral-600 dark:text-neutral-400">
          {loading ? 'Loading…' : `${shown.length} shown${nextCursor ? ', more below' : ''}`}
        </p>
        <Wait active={loading && slow && assets.length === 0} message="Loading the library" scroll={false} className="mb-3" />
        {error && <Wait active={false} message="" error={error} onRetry={() => void (assets.length && nextCursor ? loadMore() : load())} scroll={false} className="mb-3" />}

        <LibraryGrid
          assets={shown}
          dateBy={filters.dateBy}
          hiddenView={filters.hidden}
          onOpen={(a, el) => {
            opener.current = el;
            setOpen(a);
            setAssetId(a.id, 'push');
          }}
        />

        {nextCursor && (
          <div ref={sentinel} className="mt-4 flex justify-center">
            <BusyButton variant="secondary" busy={loadingMore} busyLabel="Loading…" disabled={loading} onClick={() => void loadMore()} className="px-6">Load more</BusyButton>
          </div>
        )}
        {!loading && !nextCursor && shown.length === 0 && !error && <LibraryEmpty kind={emptyKind(filters)} onClear={() => apply(NO_FILTERS)} />}
        <p className="mt-4 hidden text-xs text-neutral-500 md:block">
          Press <kbd>?</kbd> for keyboard shortcuts.
        </p>
        {!tips.shown && (
          <button type="button" onClick={tips.again} className="mt-2 min-h-11 text-xs text-neutral-500 underline">
            Show tips again
          </button>
        )}
      </section>

      <LibraryBulkSlot
        assets={shown}
        canHide={canHide}
        hiddenView={filters.hidden}
        collection={filters.collection}
        onChanged={() => {
          setVersion((v) => v + 1);
          void load();
        }}
      />

      {open && (
        <LibraryDetail
          key={open.id}
          asset={open}
          hiddenView={filters.hidden}
          admin={admin}
          canHide={canHide}
          api={api}
          onClose={close}
          onUpdated={onUpdated}
          onOpenAsset={(id) => setAssetId(id, 'push')}
          onHold={hold}
          onDone={async () => {
            close();
            setVersion((v) => v + 1);
            await load();
          }}
        />
      )}

      {help && (
        <div role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 md:items-center" onClick={() => setHelp(false)}>
          <div className="w-full max-w-md rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:rounded-2xl dark:bg-neutral-950" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Keyboard shortcuts</h2>
              <button type="button" onClick={() => setHelp(false)} className="min-h-11 px-3 font-medium underline" autoFocus>
                Close
              </button>
            </div>
            <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-sm">
              {SHORTCUT_HELP.map((s) => (
                <div key={s.keys} className="contents">
                  <dt className="font-mono">{s.keys}</dt>
                  <dd>{s.does}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </main>
  );
}
