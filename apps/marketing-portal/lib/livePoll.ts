// Adaptive polling for live pages (Today). Source: .review/objective-workflow-ux.md section 6.2.
// The rules are plain functions (tested in node); `useLivePoll` is the hook that uses them.
//
// 304: the Today API answers an unchanged list with 304. The browser sends If-None-Match by itself (ETag + no-cache)
// and hands the page a normal 200, so the page cannot see the 304. It compares `version` instead and keeps the old
// object when it is the same, which means no re-render.
// shortcut: no manual If-None-Match header. API Gateway CORS allows only authorization and content-type, so a
// custom header would fail the preflight. Upgrade: add it to allow_headers in infra/terraform/apigw.tf.

import { useCallback, useEffect, useRef, useState } from 'react';

export const FAST_MS = 10_000;
export const NORMAL_MS = 30_000;
export const BACKOFF_MS = 60_000;
/** A post due within this long (or one that is firing) makes the page poll fast. */
export const DUE_SOON_MS = 30 * 60_000;
/** One extra fetch this long after a post's time, even in slow mode, so the result shows when expected. */
export const SETTLE_MS = 10_000;
/** After this many failures in a row, slow down to BACKOFF_MS. */
export const BACKOFF_AFTER = 3;
/** After this many failures in a row (or when the browser is offline), the screen says it is not live. */
export const LOST_AFTER = 2;

export type DelayInput = { visible: boolean; errors: number; fast: boolean; fastMs?: number; slowMs?: number };

/** Milliseconds to wait before the next fetch, or null to wait for the tab to come back (hidden tab: no polling). */
export function pollDelay({ visible, errors, fast, fastMs = FAST_MS, slowMs = NORMAL_MS }: DelayInput): number | null {
  if (!visible) return null;
  if (errors >= BACKOFF_AFTER) return Math.max(BACKOFF_MS, slowMs);
  return fast ? fastMs : slowMs;
}

/** +/- 20% so five phones do not hit the API together. `rand` is 0 up to (not including) 1. */
export function jitter(ms: number, rand = Math.random()): number {
  return Math.round(ms * (0.8 + 0.4 * rand));
}

/** True when the screen must not be trusted: two failures in a row, or the browser says it is offline. */
export function connectionLost(errors: number, online: boolean): boolean {
  return !online || errors >= LOST_AFTER;
}

type TimedRow = { state: string; scheduled_at: string };
const live = (r: TimedRow) => r.state === 'scheduled' || r.state === 'firing';

/** Fast polling: a post is firing, or one is due within 30 minutes (a late one that has not fired counts too). */
export function wantsFast(rows: TimedRow[], now: number): boolean {
  return rows.some((r) => live(r) && (r.state === 'firing' || Date.parse(r.scheduled_at) <= now + DUE_SOON_MS));
}

/** When to make the one extra fetch: the soonest `scheduled_at + 10 s` still ahead of now. Null when none. */
export function settleAt(rows: TimedRow[], now: number): number | null {
  let best: number | null = null;
  for (const r of rows) {
    if (!live(r)) continue;
    const t = Date.parse(r.scheduled_at) + SETTLE_MS;
    if (Number.isFinite(t) && t > now && (best === null || t < best)) best = t;
  }
  return best;
}

/** Keep the old object when the version did not change, so React skips the re-render. */
export function keepIfSame<T extends object>(prev: T | null, next: T): T {
  const v = (next as { version?: unknown }).version;
  return prev && typeof v === 'string' && (prev as { version?: unknown }).version === v ? prev : next;
}

export type LivePollOptions = {
  /** Poll fast (10 s) instead of normal. */
  fast?: boolean;
  fastMs?: number;
  slowMs?: number;
  /** Epoch ms for one extra fetch (see settleAt). */
  extraAt?: number | null;
};

export type LivePoll<T> = {
  data: T | null;
  /** Message of the last failure, null after a success. */
  error: string | null;
  /** Epoch ms of the last success. */
  lastOkAt: number | null;
  lost: boolean;
  loading: boolean;
  refresh: () => void;
};

/**
 * Runs `fetcher` now and then again by the rules above. Hidden tab: stops, and fetches once when it is visible again.
 * Also fetches on focus and when the browser comes back online. Unmount cancels everything.
 */
export function useLivePoll<T extends object>(fetcher: () => Promise<T>, opts: LivePollOptions = {}): LivePoll<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [errors, setErrors] = useState(0);
  const [online, setOnline] = useState(true);
  const [loading, setLoading] = useState(true);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const errorsRef = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flying = useRef(false);
  const alive = useRef(true);
  const runRef = useRef<() => void>(() => undefined);
  const planRef = useRef<() => void>(() => undefined);

  const plan = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const o = optsRef.current;
    const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const delay = pollDelay({ visible, errors: errorsRef.current, fast: !!o.fast, fastMs: o.fastMs, slowMs: o.slowMs });
    if (delay === null || !alive.current) return;
    timer.current = setTimeout(() => runRef.current(), jitter(delay));
  }, []);
  planRef.current = plan;

  const run = useCallback(async () => {
    if (flying.current || !alive.current) return;
    flying.current = true;
    try {
      const next = await fetcherRef.current();
      if (!alive.current) return;
      errorsRef.current = 0;
      setErrors(0);
      setError(null);
      setLastOkAt(Date.now());
      setData((prev) => keepIfSame(prev, next));
    } catch (e) {
      if (!alive.current) return;
      errorsRef.current += 1;
      setErrors(errorsRef.current);
      setError((e as { message?: string } | null)?.message || 'Could not refresh.');
    } finally {
      flying.current = false;
      if (alive.current) {
        setLoading(false);
        planRef.current();
      }
    }
  }, []);
  runRef.current = () => void run();

  // Start, and react to the tab, focus and the network.
  useEffect(() => {
    alive.current = true;
    void run();
    const again = () => { if (document.visibilityState !== 'hidden') void run(); };
    const goOnline = () => { setOnline(true); again(); };
    const goOffline = () => setOnline(false);
    setOnline(typeof navigator === 'undefined' || navigator.onLine !== false);
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [run]);

  // A new speed applies at once, not after the next fetch.
  useEffect(() => {
    if (!flying.current) plan();
  }, [plan, opts.fast, opts.fastMs, opts.slowMs]);

  // The one extra fetch after a post's time.
  const extraAt = opts.extraAt ?? null;
  useEffect(() => {
    if (extraAt === null) return;
    const t = setTimeout(() => void run(), Math.max(0, extraAt - Date.now()));
    return () => clearTimeout(t);
  }, [extraAt, run]);

  return { data, error, lastOkAt, lost: connectionLost(errors, online), loading, refresh: () => void run() };
}
