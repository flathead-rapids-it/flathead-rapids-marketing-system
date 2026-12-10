import { getNetwork, isOnline, resetNetworkForTests, startNetworkWatch, subscribeNetwork } from '../lib/network';

const g = globalThis as unknown as Record<string, unknown>;
let win: EventTarget;
let nav: { onLine: boolean; connection?: { effectiveType: string; addEventListener: (t: string, l: () => void) => void } };
let connListener: (() => void) | null;

beforeEach(() => {
  resetNetworkForTests();
  connListener = null;
  win = new EventTarget();
  nav = { onLine: true, connection: { effectiveType: '4g', addEventListener: (_t, l) => (connListener = l) } };
  Object.defineProperty(g, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(g, 'navigator', { value: nav, configurable: true, writable: true });
});

afterEach(() => {
  delete g.window;
  delete g.navigator;
});

describe('lib/network', () => {
  it('goes offline on the offline event and online on the online event', () => {
    startNetworkWatch();
    expect(isOnline()).toBe(true);
    win.dispatchEvent(new Event('offline'));
    expect(isOnline()).toBe(false);
    win.dispatchEvent(new Event('online'));
    expect(isOnline()).toBe(true);
  });

  it('starts offline when navigator says so', () => {
    nav.onLine = false;
    startNetworkWatch();
    expect(getNetwork().online).toBe(false);
  });

  it('flags a slow connection and tells subscribers once per change', () => {
    startNetworkWatch();
    const seen = jest.fn();
    subscribeNetwork(seen);
    nav.connection!.effectiveType = '2g';
    connListener!();
    expect(getNetwork().slow).toBe(true);
    connListener!();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a window (server render)', () => {
    delete g.window;
    startNetworkWatch();
    expect(getNetwork()).toEqual({ online: true, slow: false });
  });
});
