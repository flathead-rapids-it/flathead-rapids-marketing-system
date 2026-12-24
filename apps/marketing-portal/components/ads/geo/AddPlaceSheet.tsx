'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { KIND_LABEL, MAX_POSTAL_CODES, RADIUS_MAX_MI, RADIUS_MIN_MI, parsePostalCodes } from './geoState';
import { HOME_FIELD } from './geoFixtures';
import { MIN_QUERY, runSearch, type SearchState } from './search';
import type { GeoCandidate, GeoKind, GeoMode, GeoResolver, RuleBody } from './types';
import { GEO_KINDS } from './types';
import { primary, secondary } from '../../ui';
const btn = `${secondary} inline-flex items-center justify-center text-sm`;
const cta = `${primary} inline-flex items-center justify-center`;

const field = 'min-h-11 w-full min-w-0 rounded-md border border-neutral-300 bg-white px-3 text-base dark:border-neutral-700 dark:bg-neutral-900';
const muted = 'text-neutral-600 dark:text-neutral-400';

export function Spinner({ label }: { label: string }) {
  return (
    <p role="status" className={`flex items-center gap-2 text-sm ${muted}`}>
      <span aria-hidden="true" className="size-4 rounded-full border-2 border-neutral-300 border-t-brand motion-safe:animate-spin" />
      {label}
    </p>
  );
}

/**
 * Full-screen "Add a place" sheet. Tabs per kind. Search kinds ask the injected resolver; ZIP list takes pasted codes;
 * Radius takes a center (search or the home-field preset), a distance and a unit.
 * `onAdd` returns an error text when the rule is refused (repeat, conflict); the sheet then stays open and shows it.
 */
export default function AddPlaceSheet({
  kind, q, onKind, onQ, onClose, onAdd, resolver, initial,
}: {
  kind: GeoKind;
  q: string;
  onKind: (k: GeoKind) => void;
  onQ: (q: string) => void;
  onClose: () => void;
  onAdd: (body: RuleBody, mode: GeoMode) => string | undefined;
  resolver: GeoResolver;
  /** Test hook: start with this search state (effects do not run in a static render). */
  initial?: SearchState;
}) {
  const titleId = useId();
  const [mode, setMode] = useState<GeoMode>('include');
  const [search, setSearch] = useState<SearchState>(initial ?? { status: 'idle' });
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | undefined>();
  const [center, setCenter] = useState<{ label: string; lat: number; lng: number } | null>(null);
  const [dist, setDist] = useState('15');
  const [unit, setUnit] = useState<'mi' | 'km'>('mi');
  const [zips, setZips] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const searches = kind !== 'postal_list';

  // Focus goes into the sheet; the page behind is not scrollable while it is open.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    (inputRef.current ?? dialogRef.current)?.focus();
    return () => { document.body.style.overflow = overflow; prev?.focus?.(); };
  }, []);

  useEffect(() => {
    if (!searches) { setSearch({ status: 'idle' }); return; }
    if (q.trim().length < MIN_QUERY) { setSearch({ status: 'idle' }); return; }
    const ac = new AbortController();
    setSearch({ status: 'loading' });
    const t = setTimeout(() => {
      void runSearch(resolver, { text: q, kind }, ac.signal).then((s) => { if (s) setSearch(s); });
    }, 250);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q, kind, searches, resolver, retry]);

  const add = (body: RuleBody) => {
    const err = onAdd(body, mode);
    setError(err);
  };

  const pick = (c: GeoCandidate) => {
    if (kind === 'radius') {
      if (c.center) setCenter({ label: c.label, ...c.center });
      return;
    }
    add(c.body);
  };

  const dNum = Number(dist);
  const miVal = unit === 'mi' ? dNum : dNum / 1.609344;
  const radiusOk = center !== null && Number.isFinite(dNum) && dNum > 0 && miVal >= RADIUS_MIN_MI && miVal <= RADIUS_MAX_MI;
  const parsed = parsePostalCodes(zips);

  function onKey(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    if (e.key === 'Tab' && dialogRef.current) {
      const f = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])')];
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} ref={dialogRef} tabIndex={-1} onKeyDown={onKey}
      className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-white pb-[env(safe-area-inset-bottom)] dark:bg-neutral-950">
      <div className="flex items-center justify-between gap-2 border-b border-neutral-200 px-4 py-2 dark:border-neutral-800">
        <h2 id={titleId} className="text-lg font-semibold">Add a place</h2>
        <button type="button" onClick={onClose} className={btn}>Close</button>
      </div>

      <div className="flex flex-col gap-4 p-4">
        <div role="tablist" aria-label="Kind of place" className="flex gap-2 overflow-x-auto">
          {GEO_KINDS.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={k === kind} onClick={() => { setError(undefined); onKind(k); }}
              className={`${btn} shrink-0 ${k === kind ? 'ring-2 ring-brand' : ''}`}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>

        <fieldset className="flex flex-wrap gap-2">
          <legend className="mb-1 text-sm font-medium">This place is</legend>
          {(['include', 'exclude'] as const).map((m) => (
            <label key={m} className={`${btn} gap-2 ${mode === m ? 'ring-2 ring-brand' : ''}`}>
              <input type="radio" name="geo-mode" checked={mode === m} onChange={() => setMode(m)} className="size-4" />
              <span aria-hidden="true">{m === 'include' ? '✓' : '⊘'}</span>
              {m === 'include' ? 'Include' : 'Not these'}
            </label>
          ))}
        </fieldset>

        {kind === 'postal_list' ? (
          <div className="flex flex-col gap-2">
            <label htmlFor="geo-zips" className="text-sm font-medium">ZIP codes (United States)</label>
            <textarea id="geo-zips" value={zips} onChange={(e) => setZips(e.target.value)} rows={5} inputMode="numeric" aria-describedby="geo-zips-help"
              className={`${field} py-2`} />
            <p id="geo-zips-help" className={`text-sm ${muted}`}>Paste codes separated by spaces, commas or new lines. Up to {MAX_POSTAL_CODES}.</p>
            {parsed.bad.length > 0 && <p role="alert" className="text-sm text-red-800 dark:text-red-300">Not a ZIP code: {parsed.bad.slice(0, 5).join(', ')}{parsed.bad.length > 5 ? ` and ${parsed.bad.length - 5} more` : ''}.</p>}
            <button type="button" disabled={parsed.codes.length === 0 || parsed.bad.length > 0 || parsed.codes.length > MAX_POSTAL_CODES}
              onClick={() => add({ kind: 'postal_list', label: `${parsed.codes.length} ZIP code${parsed.codes.length === 1 ? '' : 's'}`, postal_list: { country: 'US', codes: parsed.codes } })}
              className={cta}>
              Add {parsed.codes.length || ''} ZIP code{parsed.codes.length === 1 ? '' : 's'}
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <label htmlFor="geo-q" className="text-sm font-medium">{kind === 'radius' ? 'Center of the circle: search a city' : `Search ${KIND_LABEL[kind].toLowerCase()}`}</label>
            <input id="geo-q" ref={inputRef} type="search" value={q} onChange={(e) => onQ(e.target.value)} autoComplete="off" enterKeyHint="search"
              aria-describedby="geo-q-help" className={field} />
            <p id="geo-q-help" className={`text-sm ${muted}`}>Type at least {MIN_QUERY} letters.</p>
            {kind === 'radius' && (
              <button type="button" onClick={() => setCenter(HOME_FIELD)} className={btn}>Use home field</button>
            )}
            <div aria-live="polite" className="flex flex-col gap-2">
              {search.status === 'loading' && <Spinner label="Searching…" />}
              {search.status === 'none' && <p className={`text-sm ${muted}`}>No place matches “{q.trim()}”. Check the spelling or try another tab.</p>}
              {search.status === 'error' && (
                <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-800 dark:text-red-300">
                  {search.message}
                  <button type="button" onClick={() => setRetry((n) => n + 1)} className={btn}>Try again</button>
                </p>
              )}
            </div>
            {search.status === 'ok' && (
              <ul className="flex flex-col gap-2">
                {search.hits.map((c) => (
                  <li key={c.key}>
                    <button type="button" onClick={() => pick(c)} className="flex min-h-11 w-full min-w-0 flex-col items-start rounded-lg border border-neutral-300 px-3 py-2 text-left dark:border-neutral-700">
                      <span className="break-words font-medium">{c.label}</span>
                      {c.detail && <span className={`break-words text-sm ${muted}`}>{c.detail}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {kind === 'radius' && (
          <div className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
            <p className="text-sm">{center ? <>Center: <strong className="break-words">{center.label}</strong></> : <span className={muted}>Pick a center first.</span>}</p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="geo-dist" className="text-sm font-medium">Distance</label>
                <input id="geo-dist" type="number" inputMode="decimal" min={1} step={1} value={dist} onChange={(e) => setDist(e.target.value)} className={`${field} w-28`} />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="geo-unit" className="text-sm font-medium">Unit</label>
                <select id="geo-unit" value={unit} onChange={(e) => setUnit(e.target.value as 'mi' | 'km')} className={`${field} w-24`}>
                  <option value="mi">miles</option>
                  <option value="km">km</option>
                </select>
              </div>
            </div>
            {center && !radiusOk && <p role="alert" className="text-sm text-red-800 dark:text-red-300">Distance must be {RADIUS_MIN_MI} to {RADIUS_MAX_MI} miles.</p>}
            <button type="button" disabled={!radiusOk} onClick={() => center && add({ kind: 'radius', label: `${dNum} ${unit} around ${center.label}`, radius: { lat: center.lat, lng: center.lng, distance: dNum, unit } })}
              className={cta}>
              Add circle
            </button>
          </div>
        )}

        {error && <p role="alert" className="text-sm text-red-800 dark:text-red-300">{error}</p>}
      </div>
    </div>
  );
}
