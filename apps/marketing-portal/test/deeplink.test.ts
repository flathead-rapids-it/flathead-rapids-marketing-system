import { buildLink, copyText, readParam, setParams, shortId, URL_EVENT, withParams } from '../lib/deeplink';

describe('shortId', () => {
  it('keeps the last 8 characters, upper-case', () => {
    expect(shortId('0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b')).toBe('3E4F5A6B');
  });
  it('returns short ids whole and bad input as empty', () => {
    expect(shortId('ab12')).toBe('AB12');
    expect(shortId(undefined)).toBe('');
    expect(shortId(null)).toBe('');
  });
  it('takes a custom length', () => {
    expect(shortId('abcdefghij', 3)).toBe('HIJ');
  });
});

describe('readParam / withParams / buildLink', () => {
  it('reads present, absent and empty params', () => {
    expect(readParam('?asset=a1&type=photo', 'asset')).toBe('a1');
    expect(readParam('?asset=a1', 'item')).toBeNull();
    expect(readParam('?asset=', 'asset')).toBeNull();
  });
  it('sets, replaces and removes params, keeping the rest', () => {
    expect(withParams('?type=photo', { asset: 'a1' })).toBe('?type=photo&asset=a1');
    expect(withParams('?asset=a1&type=photo', { asset: 'b2' })).toBe('?asset=b2&type=photo');
    expect(withParams('?asset=a1', { asset: null })).toBe('');
  });
  it('encodes values', () => {
    expect(withParams('', { tags: 'a b&c' })).toBe('?tags=a+b%26c');
  });
  it('builds an absolute link and drops empty params', () => {
    expect(buildLink({ origin: 'https://x.test', pathname: '/library/' }, { asset: 'a1', type: '' })).toBe(
      'https://x.test/library/?asset=a1',
    );
  });
});

/** Minimal browser stand-in (the repo has no jsdom). */
function fakeWindow(path = '/library/') {
  const loc = { pathname: path, search: '', hash: '' };
  const history = {
    length: 1,
    pushState: jest.fn((_s: unknown, _t: string, url: string) => { history.length++; apply(url); }),
    replaceState: jest.fn((_s: unknown, _t: string, url: string) => apply(url)),
  };
  function apply(url: string) {
    const i = url.indexOf('?');
    loc.search = i < 0 ? '' : url.slice(i);
  }
  const events: string[] = [];
  const win = { location: loc, history, dispatchEvent: (e: Event) => { events.push(e.type); return true; } };
  (globalThis as unknown as { window: unknown }).window = win;
  return { loc, history, events };
}

describe('setParams (browser history)', () => {
  afterEach(() => { delete (globalThis as unknown as { window?: unknown }).window; });

  it('push adds an entry and fires the url event', () => {
    const w = fakeWindow();
    setParams({ asset: 'a1' }, 'push');
    expect(w.loc.search).toBe('?asset=a1');
    expect(w.history.pushState).toHaveBeenCalledTimes(1);
    expect(w.events).toEqual([URL_EVENT]);
  });
  it('replace does not add an entry', () => {
    const w = fakeWindow();
    setParams({ type: 'photo' }, 'replace');
    expect(w.loc.search).toBe('?type=photo');
    expect(w.history.pushState).not.toHaveBeenCalled();
    expect(w.history.replaceState).toHaveBeenCalledTimes(1);
  });
  it('does nothing when the address would not change', () => {
    const w = fakeWindow();
    setParams({ asset: null });
    expect(w.events).toEqual([]);
  });
});

describe('copyText', () => {
  afterEach(() => { delete (globalThis as unknown as { navigator?: unknown }).navigator; });
  const setNav = (n: unknown) => Object.defineProperty(globalThis, 'navigator', { value: n, configurable: true });

  it('uses the async clipboard', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    setNav({ clipboard: { writeText } });
    await expect(copyText('abc')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('abc');
  });
  it('returns false when the clipboard rejects and there is no document', async () => {
    setNav({ clipboard: { writeText: jest.fn().mockRejectedValue(new Error('no')) } });
    await expect(copyText('abc')).resolves.toBe(false);
  });
});
