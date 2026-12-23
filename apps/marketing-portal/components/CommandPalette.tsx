'use client';

// Ctrl/Cmd+K command palette, "g then letter" jumps and the "?" sheet (UX PR-4). Desktop only: it never opens under 768 px.
// Open state is not in the URL on purpose: it is a short-lived dialog, not a view someone would share.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { NavItem } from '../lib/nav';
import { buildCommands, goStep, idTargets, isPaletteKey, isSheetKey, matchCommands, type Command, type GoState } from '../lib/commands';
import { copyText } from '../lib/deeplink';
import { openFeedback } from '../lib/feedback';
import ShortcutsSheet from './ShortcutsSheet';
import { useOverlayKeys } from './useOverlayKeys';
import { useScrollLock } from './useScrollLock';
import { OPEN_SHORTCUTS_EVENT } from './shortcutsEvent';


const isDesktop = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches;

type Row = { key: string; label: string; hint?: string; run: () => void };

function Palette({ nav, onClose, onSheet }: { nav: NavItem[]; onClose: () => void; onSheet: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [byId, setById] = useState(false);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  useScrollLock(true);

  const go = useCallback((href: string) => { onClose(); router.push(href); }, [onClose, router]);

  const rows: Row[] = useMemo(() => {
    if (byId) {
      return idTargets(query, nav).map((t) => ({ key: t.href, label: `Open as: ${t.label}`, run: () => go(t.href) }));
    }
    return matchCommands(buildCommands(nav), query).map((c: Command) => ({
      key: c.id,
      label: c.label,
      hint: c.hint,
      run: () => {
        if (c.type === 'go') go(c.href);
        else if (c.type === 'open-by-id') { setById(true); setQuery(''); setActive(0); }
        else if (c.type === 'shortcuts') { onClose(); onSheet(); }
        else if (c.type === 'feedback') { onClose(); openFeedback(); }
        else void copyText(window.location.href).then((ok) => { setNote(ok ? 'Link copied.' : 'Could not copy the link.'); if (ok) setTimeout(onClose, 600); });
      },
    }));
  }, [byId, query, nav, go, onClose, onSheet]);

  const state = useRef({ rows, active });
  state.current = { rows, active };
  useOverlayKeys(box, onClose, (e) => {
    const { rows: r, active: a } = state.current;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(r.length ? (a + 1) % r.length : 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(r.length ? (a - 1 + r.length) % r.length : 0); }
    else if (e.key === 'Enter') { e.preventDefault(); r[a]?.run(); }
    else if (e.key === 'Backspace' && byId && query === '') { e.preventDefault(); setById(false); }
  });
  useEffect(() => input.current?.focus(), []);

  const empty = byId ? (query.trim() ? 'No match. An ID is 4 to 64 letters, digits, - or _.' : 'Paste an ID, then pick what it is.') : 'No match';
  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/50 pt-[15dvh]" onClick={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg overflow-hidden rounded-xl bg-white shadow-xl dark:bg-neutral-900"
      >
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
          aria-label={byId ? 'Paste an ID' : 'Type a command'}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setActive(0); setNote(''); }}
          placeholder={byId ? 'Paste an ID…' : 'Type a command or page…'}
          className="min-h-12 w-full border-b border-neutral-200 bg-transparent px-4 outline-none dark:border-neutral-700"
        />
        <ul id={listId} role="listbox" aria-label="Commands" className="max-h-80 overflow-y-auto p-1">
          {rows.map((r, i) => (
            <li
              key={r.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={r.run}
              className={`flex min-h-11 cursor-pointer items-center justify-between rounded-md px-3 ${i === active ? 'bg-brand text-white' : ''}`}
            >
              <span>{r.label}</span>
              {r.hint && <kbd className="font-mono text-xs opacity-80">{r.hint}</kbd>}
            </li>
          ))}
          {rows.length === 0 && <li role="presentation" className="px-3 py-3 text-sm text-neutral-600 dark:text-neutral-400">{empty}</li>}
        </ul>
        <p role="status" className="px-4 pb-2 text-xs text-neutral-600 dark:text-neutral-400">{note || 'Up and down to choose, Enter to run, Esc to close.'}</p>
      </div>
    </div>
  );
}

/** Mounts the keys and the two dialogs. Render it once, inside the signed-in shell. */
export default function CommandPalette({ nav, path }: { nav: NavItem[]; path: string | null }) {
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [sheet, setSheet] = useState(false);
  const overlay = palette || sheet;
  const goState = useRef<GoState>({ pendingAt: null });
  const live = useRef({ nav, path, overlay });
  live.current = { nav, path, overlay };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isDesktop()) return;
      const { nav: n, path: p, overlay: open } = live.current;
      if (isPaletteKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSheet(false);
        setPalette(!open || sheet ? true : false);
        return;
      }
      if (open) return; // the open dialog has its own key handler
      if (isSheetKey(e, p)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSheet(true);
        return;
      }
      const r = goStep(goState.current, e, Date.now(), n);
      goState.current = r.state;
      if (r.consumed) {
        e.preventDefault();
        e.stopImmediatePropagation(); // the letter after "g" must not also reach a page key such as R or P
      }
      if (r.href) router.push(r.href);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [router, sheet]);

  useEffect(() => {
    const open = () => { if (isDesktop()) setSheet(true); };
    window.addEventListener(OPEN_SHORTCUTS_EVENT, open);
    return () => window.removeEventListener(OPEN_SHORTCUTS_EVENT, open);
  }, []);

  const closePalette = useCallback(() => setPalette(false), []);
  const closeSheet = useCallback(() => setSheet(false), []);
  const openSheet = useCallback(() => setSheet(true), []);
  return (
    <>
      {palette && <Palette nav={nav} onClose={closePalette} onSheet={openSheet} />}
      {sheet && <ShortcutsSheet path={path} onClose={closeSheet} />}
    </>
  );
}
