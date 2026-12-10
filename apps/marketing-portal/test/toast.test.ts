import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ToastHost from '../components/Toast';
import NetworkBanner from '../components/NetworkBanner';
import {
  dismissToast,
  flushAll,
  getToasts,
  MAX_TOASTS,
  pauseToast,
  pushToast,
  resetToastsForTests,
  resumeToast,
  reverseToast,
  undoLatest,
  undoToast,
} from '../lib/toast';
import { resetNetworkForTests, startNetworkWatch } from '../lib/network';

const g = globalThis as unknown as Record<string, unknown>;

beforeEach(() => {
  jest.useFakeTimers();
  resetToastsForTests();
  resetNetworkForTests();
});
afterEach(() => {
  jest.useRealTimers();
  delete g.window;
  delete g.navigator;
});

describe('lib/toast', () => {
  it('runs onExpire once after 8 s', () => {
    const onExpire = jest.fn();
    pushToast({ text: 'x', ms: 8000, undo: { onUndo: jest.fn() }, onExpire });
    jest.advanceTimersByTime(7999);
    expect(onExpire).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    jest.advanceTimersByTime(20000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(getToasts()).toHaveLength(0);
  });

  it('Undo runs onUndo and cancels onExpire', () => {
    const onExpire = jest.fn();
    const onUndo = jest.fn();
    const id = pushToast({ text: 'x', undo: { onUndo }, onExpire });
    undoToast(id);
    undoToast(id);
    jest.advanceTimersByTime(60000);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('a 4th toast commits the oldest once and keeps three', () => {
    const first = jest.fn();
    pushToast({ text: '1', onExpire: first });
    for (let i = 2; i <= MAX_TOASTS + 1; i++) pushToast({ text: String(i) });
    expect(getToasts()).toHaveLength(MAX_TOASTS);
    expect(first).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60000);
    expect(first).toHaveBeenCalledTimes(1);
  });

  it('two held actions stay independent', () => {
    const a = jest.fn();
    const b = jest.fn();
    const ida = pushToast({ text: 'a', undo: { onUndo: jest.fn() }, onExpire: a });
    pushToast({ text: 'b', undo: { onUndo: jest.fn() }, onExpire: b });
    undoToast(ida);
    jest.advanceTimersByTime(8000);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('undoLatest undoes the newest toast with Undo', () => {
    const u1 = jest.fn();
    const u2 = jest.fn();
    pushToast({ text: '1', undo: { onUndo: u1 } });
    pushToast({ text: '2', undo: { onUndo: u2 } });
    pushToast({ text: 'plain' });
    expect(undoLatest()).toBe(true);
    expect(u2).toHaveBeenCalledTimes(1);
    expect(u1).not.toHaveBeenCalled();
  });

  it('pausing holds the timer and resuming finishes the rest', () => {
    const onExpire = jest.fn();
    const id = pushToast({ text: 'x', ms: 8000, undo: { onUndo: jest.fn() }, onExpire });
    jest.advanceTimersByTime(5000);
    pauseToast(id);
    jest.advanceTimersByTime(60000);
    expect(onExpire).not.toHaveBeenCalled();
    resumeToast(id);
    jest.advanceTimersByTime(2999);
    expect(onExpire).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it('flushAll and dismiss commit now, once', () => {
    const a = jest.fn();
    const b = jest.fn();
    pushToast({ text: 'a', onExpire: a });
    const idb = pushToast({ text: 'b', onExpire: b });
    dismissToast(idb);
    flushAll();
    jest.advanceTimersByTime(60000);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('a throwing or rejecting commit does not break the queue', async () => {
    pushToast({ text: 'a', onExpire: () => { throw new Error('boom'); } });
    pushToast({ text: 'b', onExpire: () => Promise.reject(new Error('no')) });
    jest.advanceTimersByTime(8000);
    await Promise.resolve();
    expect(getToasts()).toHaveLength(0);
  });

  it('skips the commit while offline and runs it when the network is back', () => {
    const win = new EventTarget();
    Object.defineProperty(g, 'window', { value: win, configurable: true, writable: true });
    Object.defineProperty(g, 'navigator', { value: { onLine: true }, configurable: true, writable: true });
    startNetworkWatch();
    win.dispatchEvent(new Event('offline'));
    const onExpire = jest.fn();
    pushToast({ text: 'x', undo: { onUndo: jest.fn() }, onExpire });
    jest.advanceTimersByTime(8000);
    expect(onExpire).not.toHaveBeenCalled();
    expect(getToasts()[0].waiting).toBe(true);
    win.dispatchEvent(new Event('online'));
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(getToasts()).toHaveLength(0);
  });

  it('Undo still works while the commit waits for the network', () => {
    const win = new EventTarget();
    Object.defineProperty(g, 'window', { value: win, configurable: true, writable: true });
    Object.defineProperty(g, 'navigator', { value: { onLine: true }, configurable: true, writable: true });
    startNetworkWatch();
    win.dispatchEvent(new Event('offline'));
    const onExpire = jest.fn();
    const onUndo = jest.fn();
    const id = pushToast({ text: 'x', undo: { onUndo }, onExpire });
    jest.advanceTimersByTime(8000);
    undoToast(id);
    win.dispatchEvent(new Event('online'));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
  });
});

describe('persist and reverse (live actions)', () => {
  it('a persistent toast has no timer and stays until closed', () => {
    const id = pushToast({ text: 'Paused', persist: true });
    jest.advanceTimersByTime(10 * 60 * 1000);
    expect(getToasts()).toHaveLength(1);
    dismissToast(id);
    expect(getToasts()).toHaveLength(0);
  });

  it('reverse runs once, closes the toast and never commits', () => {
    const onReverse = jest.fn();
    const onExpire = jest.fn();
    const id = pushToast({ text: 'Paused', persist: true, reverse: { label: 'Resume', onReverse }, onExpire });
    reverseToast(id);
    reverseToast(id);
    jest.advanceTimersByTime(60000);
    expect(onReverse).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
    expect(getToasts()).toHaveLength(0);
  });

  it('a 4th toast pushes out a timed one before a persistent one', () => {
    pushToast({ text: 'p', persist: true });
    const t2 = pushToast({ text: '2' });
    pushToast({ text: '3' });
    pushToast({ text: '4' });
    const ids = getToasts().map((t) => t.id);
    expect(ids).toHaveLength(MAX_TOASTS);
    expect(ids).not.toContain(t2);
    expect(getToasts()[0].persist).toBe(true);
  });

  it('renders the reverse label and a close button, 44 px', () => {
    pushToast({ text: 'Campaign paused.', persist: true, reverse: { label: 'Resume', onReverse: jest.fn() } });
    const html = renderToStaticMarkup(createElement(ToastHost));
    expect(html).toContain('Resume');
    expect(html).toContain('Close message');
    expect(html).toContain('min-h-11 min-w-11');
  });
});

describe('components', () => {
  it('toast host is a polite live region that is not focusable and sits above the fixed bars', () => {
    const html = renderToStaticMarkup(createElement(ToastHost));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('z-[70]');
    expect(html).not.toContain('tabindex');
    expect(html).toContain('safe-area-inset');
  });

  it('an Undo toast renders a 44 px Undo button with the Z shortcut', () => {
    pushToast({ text: '3 rejected. Not saved yet.', undo: { onUndo: jest.fn() } });
    const html = renderToStaticMarkup(createElement(ToastHost));
    expect(html).toContain('3 rejected. Not saved yet.');
    expect(html).toContain('min-h-11 min-w-11');
    expect(html).toContain('aria-keyshortcuts="Z"');
    expect(html).toContain('Undo');
  });

  it('banner is a live region, fixed and out of flow', () => {
    const html = renderToStaticMarkup(createElement(NetworkBanner));
    expect(html).toContain('role="status"');
    expect(html).toContain('fixed');
    expect(html).toContain('z-[75]');
  });
});
