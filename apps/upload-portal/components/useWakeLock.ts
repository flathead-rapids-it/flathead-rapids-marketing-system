import { useEffect } from 'react';

type Sentinel = { release: () => Promise<void> };

/** Keeps the screen on while `active`. Does nothing where the browser lacks the API. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    const wakeLock = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<Sentinel> } }).wakeLock;
    if (!active || !wakeLock) return;
    let sentinel: Sentinel | null = null;
    let cancelled = false;

    const acquire = async () => {
      if (cancelled || sentinel || document.visibilityState !== 'visible') return;
      try {
        const s = await wakeLock.request('screen');
        if (cancelled) void s.release().catch(() => {});
        else sentinel = s;
      } catch {
        // Denied (low battery, unsupported context): carry on without it.
      }
    };
    // The browser drops the lock whenever the page is hidden, so ask again on return.
    const onVisible = () => {
      sentinel = null;
      if (document.visibilityState === 'visible') void acquire();
    };
    document.addEventListener('visibilitychange', onVisible);
    void acquire();
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => {});
    };
  }, [active]);
}
