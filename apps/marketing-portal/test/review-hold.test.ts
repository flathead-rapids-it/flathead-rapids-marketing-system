import { getToasts, resetToastsForTests, undoToast } from '../lib/toast';
import { heldCount, holdDecision, isHeld, releaseIds, restoreItems, scheduleDecision, withoutHeld } from '../lib/review';

const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));

function start(ids: string[], call: (id: string) => Promise<unknown>, extra: Partial<Parameters<typeof scheduleDecision>[0]> = {}) {
  const onUndo = jest.fn();
  const onSettled = jest.fn();
  scheduleDecision({ ids, text: `${ids.length} rejected. Not saved yet.`, call, isGone: (e) => e === 'gone', errorText: (e) => String(e), onUndo, onSettled, ...extra });
  return { onUndo, onSettled };
}

beforeEach(() => {
  jest.useFakeTimers();
  resetToastsForTests();
  releaseIds(['p0', 'p1', 'p2', 'p3']);
});
afterEach(() => jest.useRealTimers());

describe('holdDecision / restoreItems', () => {
  it('removes ids and restores them in the old order and place', () => {
    const items = mk(5);
    const { remaining, restore } = holdDecision(items, ['p1', 'p3']);
    expect(remaining.map((i) => i.id)).toEqual(['p0', 'p2', 'p4']);
    expect(restoreItems(remaining, restore).map((i) => i.id)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  });

  it('restoring twice does not duplicate', () => {
    const { remaining, restore } = holdDecision(mk(3), ['p1']);
    const once = restoreItems(remaining, restore);
    expect(restoreItems(once, restore)).toHaveLength(3);
  });
});

describe('scheduleDecision', () => {
  it('calls the API once per id after 8 s, not before', async () => {
    const call = jest.fn().mockResolvedValue(undefined);
    const { onSettled } = start(['p0', 'p1'], call);
    jest.advanceTimersByTime(7999);
    expect(call).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await jest.runAllTimersAsync();
    expect(call.mock.calls.map((c) => c[0])).toEqual(['p0', 'p1']);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(heldCount()).toBe(0);
  });

  it('never calls the API after Undo, and releases the hold', async () => {
    const call = jest.fn().mockResolvedValue(undefined);
    const { onUndo } = start(['p0'], call);
    undoToast(getToasts()[0].id);
    await jest.advanceTimersByTimeAsync(20000);
    expect(call).not.toHaveBeenCalled();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(isHeld('p0')).toBe(false);
  });

  it('two decisions make two toasts; undoing the first leaves the second', async () => {
    const call = jest.fn().mockResolvedValue(undefined);
    const a = start(['p0'], call);
    start(['p1'], call);
    expect(getToasts()).toHaveLength(2);
    undoToast(getToasts()[0].id);
    await jest.advanceTimersByTimeAsync(8000);
    await jest.runAllTimersAsync();
    expect(a.onUndo).toHaveBeenCalled();
    expect(call.mock.calls.map((c) => c[0])).toEqual(['p1']);
  });

  it('a refresh must not bring back held items', () => {
    start(['p1'], jest.fn().mockResolvedValue(undefined));
    expect(withoutHeld(mk(3)).map((i) => i.id)).toEqual(['p0', 'p2']);
  });

  it('a failed call comes back through onSettled and is released', async () => {
    const call = jest.fn().mockRejectedValue('boom');
    const { onSettled } = start(['p0'], call);
    await jest.advanceTimersByTimeAsync(8000);
    await jest.runAllTimersAsync();
    expect(onSettled).toHaveBeenCalledWith({ done: new Set(), failed: ['p0'], failure: 'boom' });
    expect(isHeld('p0')).toBe(false);
  });

  it('404 counts as done', async () => {
    const { onSettled } = start(['p0'], jest.fn().mockRejectedValue('gone'));
    await jest.advanceTimersByTimeAsync(8000);
    await jest.runAllTimersAsync();
    expect(onSettled).toHaveBeenCalledWith({ done: new Set(['p0']), failed: [], failure: null });
  });
});
