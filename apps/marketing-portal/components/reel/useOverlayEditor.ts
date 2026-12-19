'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { setParams } from '../../lib/deeplink';
import { duplicateOverlay, fitOverlay, makeOverlay, overlayName, overlaysForLength, parseOverlayView, recallLogoSpot, rememberLogoSpot, type NewOverlay, type Overlay } from '../../lib/reel-overlays';

const store = (): Storage | null => {
  try { return window.localStorage; } catch { return null; }
};

/**
 * The state of the stamp tray, the overlay lane and the overlay panel for one Reel.
 * `list` is live (drawn at once while a finger drags); `onCommit` gets the settled list a moment after the last change, so the page above
 * is not rebuilt at 60 Hz. The address holds `?panel=stamps&overlay=<id>`, so a reload or a shared link opens the same panel.
 */
export function useOverlayEditor({ initial, totalMs, headMs, onCommit, seek }: {
  initial: Overlay[];
  /** Reel length in ms. */
  totalMs: number;
  headMs: number;
  onCommit: (list: Overlay[]) => void;
  seek: (ms: number) => void;
}) {
  const [list, setList] = useState<Overlay[]>(initial);
  const listRef = useRef(list);
  listRef.current = list;
  const view0 = useRef(typeof window === 'undefined' ? { panel: false, overlay: null as string | null } : parseOverlayView(window.location.search));
  const [selectedId, setSelectedId] = useState<string | null>(() => (view0.current.overlay && initial.some((o) => o.id === view0.current.overlay) ? view0.current.overlay : null));
  const [trayOpen, setTrayOpen] = useState(() => view0.current.panel && !view0.current.overlay);
  const [missing, setMissing] = useState<string | null>(() => (view0.current.overlay && !initial.some((o) => o.id === view0.current.overlay) ? view0.current.overlay : null));
  const [removed, setRemoved] = useState<{ o: Overlay; at: number } | null>(null);
  const [notice, setNotice] = useState('');
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const totalRef = useRef(totalMs);
  totalRef.current = totalMs;

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (dirty.current) { dirty.current = false; commit.current(listRef.current); }
  }, []);
  const change = useCallback((next: Overlay[]) => {
    listRef.current = next;
    setList(next);
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 250);
  }, [flush]);
  useEffect(() => flush, [flush]);

  // The Reel got shorter (cuts moved): pull overlays inside it, and say so when one is lost.
  useEffect(() => {
    if (!totalMs) return;
    const cur = listRef.current;
    if (!cur.some((o) => o.end_ms > totalMs)) return;
    const r = overlaysForLength(cur, totalMs);
    if (r.dropped) setNotice(`The Reel got shorter, so ${r.dropped} overlay${r.dropped === 1 ? '' : 's'} that started after the end ${r.dropped === 1 ? 'was' : 'were'} removed.`);
    change(r.list);
    if (selectedId && !r.list.some((o) => o.id === selectedId)) setSelectedId(null);
  }, [totalMs]); // eslint-disable-line react-hooks/exhaustive-deps -- runs when the length changes

  const select = useCallback((id: string | null, opts: { seek?: boolean } = {}) => {
    setSelectedId(id);
    setMissing(null);
    if (id) {
      setTrayOpen(false);
      setParams({ panel: 'stamps', overlay: id });
      const o = listRef.current.find((x) => x.id === id);
      if (o && opts.seek) seek(Math.min(o.end_ms - 1, Math.max(o.start_ms + 1, headMs)));
    } else setParams({ overlay: null, panel: trayOpen ? 'stamps' : null });
  }, [seek, headMs, trayOpen]);

  const openTray = useCallback(() => { setTrayOpen(true); setSelectedId(null); setMissing(null); setParams({ panel: 'stamps', overlay: null }); }, []);
  const closeTray = useCallback(() => { setTrayOpen(false); if (!selectedId) setParams({ panel: null }); }, [selectedId]);

  const add = useCallback((pick: NewOverlay) => {
    const cur = listRef.current;
    const o = makeOverlay(pick, headMs, totalRef.current, cur.length, recallLogoSpot(store()));
    if (!o) { setNotice(cur.length >= 20 ? 'A Reel can have at most 20 overlays. Remove one to add another.' : 'The Reel is too short for an overlay.'); return null; }
    setNotice('');
    change([...cur, o]);
    setRemoved(null);
    setSelectedId(o.id);
    setTrayOpen(false);
    setParams({ panel: 'stamps', overlay: o.id });
    if (o.kind === 'logo') seek(o.start_ms + 1);
    else seek(Math.max(o.start_ms + 1, Math.min(headMs, o.end_ms - 1)));
    return o;
  }, [headMs, change, seek]);

  const update = useCallback((o: Overlay) => {
    const f = fitOverlay(o, totalRef.current);
    change(listRef.current.map((x) => (x.id === f.id ? f : x)));
    if (f.kind === 'logo') rememberLogoSpot(store(), f);
  }, [change]);

  const remove = useCallback((id: string) => {
    const cur = listRef.current;
    const at = cur.findIndex((o) => o.id === id);
    if (at < 0) return;
    setRemoved({ o: cur[at], at });
    change(cur.filter((o) => o.id !== id));
    setSelectedId(null);
    setParams({ overlay: null, panel: null });
  }, [change]);

  const undoRemove = useCallback(() => {
    if (!removed) return;
    const cur = listRef.current;
    const next = [...cur];
    next.splice(Math.min(removed.at, next.length), 0, removed.o);
    change(next);
    setSelectedId(removed.o.id);
    setParams({ panel: 'stamps', overlay: removed.o.id });
    setRemoved(null);
  }, [removed, change]);

  const duplicate = useCallback((id: string) => {
    const cur = listRef.current;
    const o = cur.find((x) => x.id === id);
    if (!o) return;
    if (cur.length >= 20) { setNotice('A Reel can have at most 20 overlays. Remove one to add another.'); return; }
    const d = duplicateOverlay(o, totalRef.current);
    change([...cur, d]);
    setSelectedId(d.id);
    setParams({ panel: 'stamps', overlay: d.id });
  }, [change]);

  // A removal bar that nobody used goes away by itself.
  useEffect(() => {
    if (!removed) return;
    const t = setTimeout(() => setRemoved(null), 12000);
    return () => clearTimeout(t);
  }, [removed]);

  const clearMissing = useCallback(() => { setMissing(null); setParams({ overlay: null, panel: null }); }, []);

  const selected = useMemo(() => list.find((o) => o.id === selectedId) ?? null, [list, selectedId]);
  return { list, selected, selectedId, trayOpen, missing, removed: removed ? { name: overlayName(removed.o) } : null, notice, full: list.length >= 20, openTray, closeTray, select, add, update, remove, undoRemove, duplicate, clearMissing, flush, headMs, totalMs, seek };
}

export type OverlayEditorState = ReturnType<typeof useOverlayEditor>;
