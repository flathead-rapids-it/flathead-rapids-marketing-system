// Online and slow-network state for the banner and for held actions (lib/toast.ts).
// shortcut: navigator.onLine can say "online" with no real network (and is unreliable on iOS Safari),
// so the UI says "looks offline" and never promises more. Upgrade: probe a cheap endpoint if this proves too weak.

export type NetworkState = { online: boolean; slow: boolean };

type Listener = () => void;
type ConnectionLike = { effectiveType?: string; addEventListener?: (t: string, l: () => void) => void };

let state: NetworkState = { online: true, slow: false };
const listeners = new Set<Listener>();
let started = false;

function connection(): ConnectionLike | undefined {
  return typeof navigator === 'undefined' ? undefined : (navigator as unknown as { connection?: ConnectionLike }).connection;
}

function set(next: NetworkState): void {
  if (next.online === state.online && next.slow === state.slow) return;
  state = next;
  listeners.forEach((l) => l());
}

function read(): NetworkState {
  const type = connection()?.effectiveType;
  return {
    online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    slow: type === 'slow-2g' || type === '2g',
  };
}

/** Start listening once (browser only). Safe to call again. */
export function startNetworkWatch(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  set(read());
  window.addEventListener('online', () => set({ ...state, online: true }));
  window.addEventListener('offline', () => set({ ...state, online: false }));
  connection()?.addEventListener?.('change', () => set({ ...state, slow: read().slow }));
}

export function getNetwork(): NetworkState {
  return state;
}

export function isOnline(): boolean {
  return state.online;
}

export function subscribeNetwork(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Test helper: reset module state. */
export function resetNetworkForTests(): void {
  state = { online: true, slow: false };
  listeners.clear();
  started = false;
}
