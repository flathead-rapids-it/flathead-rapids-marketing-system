import { AUTOSAVE_MS, chipText, createAutosaver, isDirty, patchOf, readBackup, restorable, writeBackup, clearBackup, type SaveState } from '../lib/autosave';

const stale = Object.assign(new Error('Someone changed this post after you opened it'), { status: 409, code: 'STALE' });
const offlineErr = Object.assign(new Error('No connection'), { status: 0, code: 'NETWORK' });

function make(run: () => Promise<void>, online = () => true) {
  const states: SaveState[] = [];
  const saver = createAutosaver({ run, onState: (s) => states.push(s), online, now: () => new Date('2026-12-10T17:42:00Z') });
  return { saver, states, kinds: () => states.map((s) => s.kind) };
}
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('autosave timing', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('saves once, 1.5 s after the last change', async () => {
    const run = jest.fn(async () => undefined);
    const { saver, kinds } = make(run);
    saver.touch();
    jest.advanceTimersByTime(AUTOSAVE_MS - 100);
    saver.touch(); // another key: the clock restarts
    jest.advanceTimersByTime(AUTOSAVE_MS - 100);
    expect(run).not.toHaveBeenCalled();
    jest.advanceTimersByTime(200);
    await tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(kinds()).toEqual(['saving', 'saved']);
  });

  it('a change during a save causes one more save', async () => {
    let release: () => void = () => undefined;
    const run = jest.fn(() => new Promise<void>((r) => { release = r; }));
    const { saver } = make(run);
    void saver.flush();
    void saver.flush();
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await tick();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('stale: reports it, stops autosaving, and resumes after unblock', async () => {
    const run = jest.fn().mockRejectedValueOnce(stale).mockResolvedValue(undefined);
    const { saver, kinds } = make(run);
    await saver.flush();
    expect(kinds()).toEqual(['saving', 'stale']);
    saver.touch();
    jest.advanceTimersByTime(AUTOSAVE_MS * 2);
    await saver.flush();
    expect(run).toHaveBeenCalledTimes(1);
    saver.unblock();
    await saver.flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('offline: does not call the server, says so; a network error says so too', async () => {
    const run = jest.fn(async () => undefined);
    const off = make(run, () => false);
    await off.saver.flush();
    expect(run).not.toHaveBeenCalled();
    expect(off.kinds()).toEqual(['offline']);
    const net = make(jest.fn().mockRejectedValue(offlineErr));
    await net.saver.flush();
    expect(net.kinds()).toEqual(['saving', 'offline']);
  });

  it('another error shows its message', async () => {
    const { saver, states } = make(jest.fn().mockRejectedValue(new Error('Caption is too long')));
    await saver.flush();
    expect(chipText(states[1])).toBe('Not saved: Caption is too long');
  });
});

describe('chip words and fields', () => {
  it('says what happened', () => {
    expect(chipText({ kind: 'saving' })).toBe('Saving…');
    expect(chipText({ kind: 'saved', at: new Date('2026-12-10T17:42:00Z') })).toBe('Saved 10:42 AM');
    expect(chipText({ kind: 'stale' })).toBe('Not saved: someone else changed this');
    expect(chipText({ kind: 'idle' })).toBe('');
  });
  it('patch has only the form fields, never state, schedule or mode', () => {
    expect(Object.keys(patchOf({ caption: 'a', channels: ['facebook'], link: ' ' })).sort()).toEqual(['caption', 'channels', 'link_url']);
    expect(patchOf({ caption: 'a', channels: [], link: ' ' }).link_url).toBeNull();
  });
  it('dirty compares caption, link and channels', () => {
    const a = { caption: 'x', channels: ['facebook'], link: '' };
    expect(isDirty(a, { ...a })).toBe(false);
    expect(isDirty(a, { ...a, caption: 'y' })).toBe(true);
    expect(isDirty(a, { ...a, channels: ['facebook', 'instagram'] })).toBe(true);
  });
});

describe('local backup', () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
  const server = { caption: 'old', channels: ['facebook'], link: '' };

  it('round trips and clears', () => {
    const st = mem();
    writeBackup(st, 'p1', { ...server, caption: 'new' }, new Date('2026-12-10T18:00:00Z'));
    expect(readBackup(st, 'p1')?.caption).toBe('new');
    clearBackup(st, 'p1');
    expect(readBackup(st, 'p1')).toBeNull();
    st.setItem('post-draft:p2', '{bad');
    expect(readBackup(st, 'p2')).toBeNull();
  });
  it('is offered only when different and newer than the server copy', () => {
    const b = { ...server, caption: 'new', at: '2026-12-10T18:00:00Z' };
    expect(restorable(b, server, '2026-12-10T17:00:00Z')).toBe(b);
    expect(restorable(b, server, '2026-12-10T19:00:00Z')).toBeNull(); // server is newer
    expect(restorable({ ...b, caption: 'old' }, server, '2026-12-10T17:00:00Z')).toBeNull(); // same text
    expect(restorable(null, server)).toBeNull();
  });
});
