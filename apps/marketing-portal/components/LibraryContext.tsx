'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { runShortcut, type ShortcutHandlers } from '../lib/shortcuts';

/**
 * What the Library page shares with the parts that U2 (detail panel) and U3 (bulk bar) fill in:
 * the selection, and the keyboard shortcut registry. U1 owns this file so they never edit the page.
 */
type Ctx = {
  /** Selection mode on, and which photos are picked. U3 draws the checkboxes and the bar. */
  selecting: boolean;
  selected: ReadonlySet<string>;
  setSelecting: (on: boolean) => void;
  toggle: (id: string) => void;
  clear: () => void;
  /** Adds shortcut handlers while a component is mounted. Returns the remover. */
  register: (handlers: ShortcutHandlers) => () => void;
};

const LibraryCtx = createContext<Ctx | null>(null);

export function useLibraryContext(): Ctx {
  const c = useContext(LibraryCtx);
  if (!c) throw new Error('LibraryProvider is missing');
  return c;
}

/** Registers shortcut handlers for as long as the caller is mounted. Pass a stable or memoised object. */
export function useShortcuts(handlers: ShortcutHandlers) {
  const { register } = useLibraryContext();
  useEffect(() => register(handlers), [register, handlers]);
}

/** `initialSelected` starts in selection mode with those photos picked (tests render the bar this way). */
export function LibraryProvider({ children, initialSelected }: { children: ReactNode; initialSelected?: string[] }) {
  const [selecting, setSelectingState] = useState(!!initialSelected);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initialSelected));
  const layers = useRef<ShortcutHandlers[]>([]);

  const clear = useCallback(() => setSelected(new Set()), []);
  const setSelecting = useCallback((on: boolean) => {
    setSelectingState(on);
    if (!on) setSelected(new Set());
  }, []);
  const toggle = useCallback(
    (id: string) =>
      setSelected((have) => {
        const next = new Set(have);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    []
  );
  // The newest layer answers first, so the open detail panel wins over the page.
  const register = useCallback((h: ShortcutHandlers) => {
    layers.current = [...layers.current, h];
    return () => {
      layers.current = layers.current.filter((x) => x !== h);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      for (const h of [...layers.current].reverse()) {
        if (runShortcut({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, target: e.target as HTMLElement | null }, h)) {
          e.preventDefault();
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const value = useMemo(() => ({ selecting, selected, setSelecting, toggle, clear, register }), [selecting, selected, setSelecting, toggle, clear, register]);
  return <LibraryCtx.Provider value={value}>{children}</LibraryCtx.Provider>;
}
