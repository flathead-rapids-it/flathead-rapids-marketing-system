'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, completeUpload, createSession, putToStorage, requestUpload } from '../lib/api';
import type { Identity } from '../lib/identity';
import { createSentStore } from '../lib/dupes';
import { UploadEngine, type Item } from '../lib/engine';
import { RateTracker, formatSpeed, formatTimeLeft, secondsLeft } from '../lib/eta';
import { clearUnsent, loadUnsent, saveUnsent, type UnsentFile } from '../lib/unsent';
import { createThumbQueue, makePreview } from '../lib/preview';
import { useAuth } from './AuthProvider';

const thumbs = createThumbQueue(makePreview);
const FLUSH_MS = 250; // progress state updates at about 4 per second

/** Resolves after `ms`, or sooner when the browser comes back online. */
const sleepOrOnline = (ms: number) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener('online', done);
  });

/** Resolves on the next `online` event. */
const waitOnline = () =>
  new Promise<void>((resolve) => window.addEventListener('online', () => resolve(), { once: true }));

const WELCOME_MS = 5000;
/** Files that still need sending: waiting, in flight or failed. */
const unsentOf = (items: Item[]): UnsentFile[] =>
  items.filter((i) => ['queued', 'uploading', 'finishing', 'error'].includes(i.status)).map((i) => ({ name: i.name, size: i.size }));

export type Stats = {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  totalBytes: number;
  sentBytes: number;
  timeLeft: string;
  speed: string;
};

export function useUploads(details: { event: string; note: string; identity: Identity | null; onRejected: () => void }) {
  const { getToken } = useAuth();
  const [items, setItems] = useState<Item[]>([]);
  const [wire, setWire] = useState(0);
  const [tick, setTick] = useState(0);
  const [welcomeBack, setWelcomeBack] = useState(false);
  const [lostFiles, setLostFiles] = useState<UnsentFile[]>([]);
  const [sessionMode, setSessionMode] = useState<'team' | 'screened' | null>(null);
  const detailsRef = useRef(details);
  const getTokenRef = useRef(getToken);
  detailsRef.current = details;
  getTokenRef.current = getToken;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tracker = useRef(new RateTracker());
  const engineRef = useRef<UploadEngine | null>(null);

  if (!engineRef.current && typeof window !== 'undefined') {
    const sent = createSentStore(window.localStorage);
    const auth = async () => (await getTokenRef.current()) ?? undefined;
    const flush = () => {
      timer.current = null;
      const e = engineRef.current!;
      const snap = e.snapshot();
      saveUnsent(window.sessionStorage, unsentOf(snap));
      setItems(snap);
      setWire(e.wireBytes);
    };
    engineRef.current = new UploadEngine({
      createSession: async () => {
        const metadata: Record<string, string> = {};
        const { event, note, identity, onRejected } = detailsRef.current;
        if (event.trim()) metadata.event = event.trim();
        if (note.trim()) metadata.note = note.trim();
        const token = await auth();
        let created;
        try {
          created = await createSession(metadata, token, identity ? { name: identity.name, verified_token: identity.token } : undefined);
        } catch (e) {
          // The saved proof no longer works (expired, or the server key changed): ask again.
          if (e instanceof ApiError && e.status === 401 && (e.code === 'VERIFY_REQUIRED' || e.code === 'NAME_REQUIRED')) onRejected();
          throw e;
        }
        setSessionMode(created.user_id ? 'team' : token ? 'screened' : null);
        return created.id;
      },
      requestUpload: async (id, file) => requestUpload(id, file, await auth()),
      put: putToStorage,
      complete: async (id, fileId) => completeUpload(id, fileId, await auth()),
      sleep: sleepOrOnline,
      isOnline: () => navigator.onLine,
      waitOnline,
      isSent: sent.has,
      markSent: sent.add,
      onChange: () => {
        if (!timer.current) timer.current = setTimeout(flush, FLUSH_MS);
      },
    });
  }
  const engine = engineRef.current;

  const busy = items.some((i) => i.status === 'queued' || i.status === 'uploading' || i.status === 'finishing');

  // After a reload the files are gone: say which ones were not sent.
  useEffect(() => setLostFiles(loadUnsent(window.sessionStorage)), []);

  // Coming back from a locked screen or another app: say so, retry what stalled or failed.
  // When the network returns, retry what failed while it was gone.
  useEffect(() => {
    if (!engine) return;
    let hiddenAt = 0;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (!hiddenAt) return;
      const hiddenMs = Date.now() - hiddenAt;
      hiddenAt = 0;
      if (!engine.busy && !engine.snapshot().some((i) => i.status === 'error' && i.retryable)) return;
      engine.resume(hiddenMs);
      setWelcomeBack(true);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => setWelcomeBack(false), WELCOME_MS);
    };
    const onOnline = () => void engine.autoRetry();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      clearTimeout(hideTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [engine]);

  // While busy, tick once a second so speed and time left stay fresh even when no bytes move.
  useEffect(() => {
    if (!busy) {
      tracker.current.reset();
      return;
    }
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [busy]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  useEffect(() => {
    if (busy) tracker.current.sample(Date.now(), wire);
  }, [busy, wire, tick]);

  const stats: Stats = useMemo(() => {
    let done = 0, failed = 0, skipped = 0, totalBytes = 0, sentBytes = 0;
    for (const i of items) {
      if (i.status === 'skipped') {
        skipped++;
        continue;
      }
      totalBytes += i.size;
      sentBytes += i.status === 'done' ? i.size : i.progress * i.size;
      if (i.status === 'done') done++;
      else if (i.status === 'error') failed++;
    }
    const rate = tracker.current.rate();
    return {
      total: items.length - skipped,
      done,
      failed,
      skipped,
      totalBytes,
      sentBytes,
      timeLeft: formatTimeLeft(secondsLeft(totalBytes - sentBytes, rate)),
      speed: formatSpeed(rate),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, tick]);

  const add = useCallback(
    (list: FileList | null) => {
      if (!engine || !list || list.length === 0) return;
      setLostFiles([]);
      const added = engine.add(Array.from(list));
      for (const it of added) {
        const file = engine.fileOf(it.id);
        if (file && (it.status === 'queued' || it.duplicate)) thumbs.add(file, it.mimeType, (url) => engine.setPreview(it.id, url));
      }
    },
    [engine]
  );

  return {
    items,
    stats,
    busy,
    sessionMode,
    welcomeBack,
    lostFiles,
    dismissLost: useCallback(() => {
      clearUnsent(window.sessionStorage);
      setLostFiles([]);
    }, []),
    add,
    retry: useCallback((id: string) => engine?.retry(id), [engine]),
    retryAll: useCallback(() => engine?.retryAll(), [engine]),
    dismiss: useCallback((id: string) => engine?.dismiss(id), [engine]),
    reset: useCallback(() => engine?.reset(), [engine]),
  };
}
