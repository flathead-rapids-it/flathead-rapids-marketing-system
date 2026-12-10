import { readFileSync } from 'fs';
import { join } from 'path';
import { holdDelete, withHeld, withoutHeld, withoutId } from '../lib/heldDelete';
import { ApiError } from '../lib/api';
import { getToasts, resetToastsForTests, undoLatest, UNDO_MS } from '../lib/toast';

const read = (f: string) => readFileSync(join(__dirname, `../components/${f}.${f === 'useHeldAssets' ? 'ts' : 'tsx'}`), 'utf8');

beforeEach(() => {
  jest.useFakeTimers();
  resetToastsForTests();
});
afterEach(() => jest.useRealTimers());

function setup(commit: () => Promise<unknown>) {
  const calls = { committed: 0, restored: 0 };
  holdDelete({
    text: 'Photo "a.jpg" hidden.',
    name: 'a.jpg',
    commit: () => {
      return commit();
    },
    onCommitted: () => void calls.committed++,
    onRestore: () => void calls.restored++,
  });
  return calls;
}

describe('held delete (photo, saved view, collection share this)', () => {
  it('says "Not saved yet" and calls the API once, only after the hold', async () => {
    const commit = jest.fn().mockResolvedValue({});
    const calls = setup(commit);
    expect(getToasts()[0].text).toContain('Not saved yet.');
    jest.advanceTimersByTime(UNDO_MS - 1);
    expect(commit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(calls).toEqual({ committed: 1, restored: 0 });
  });

  it('Undo never calls the API and puts the item back', () => {
    const commit = jest.fn().mockResolvedValue({});
    const calls = setup(commit);
    expect(undoLatest()).toBe(true);
    jest.advanceTimersByTime(UNDO_MS * 2);
    expect(commit).not.toHaveBeenCalled();
    expect(calls).toEqual({ committed: 0, restored: 1 });
  });

  it('a refused delete (409 in a campaign) puts the item back and shows the server message with the name', async () => {
    const calls = setup(() => Promise.reject(new ApiError('In a scheduled campaign.', 409)));
    jest.advanceTimersByTime(UNDO_MS + 1);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual({ committed: 0, restored: 1 });
    expect(getToasts().map((t) => t.text)).toContain('a.jpg: In a scheduled campaign.');
  });
});

describe('list helpers', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  it('hides held items and Undo brings the card back in its old position', () => {
    const held = withHeld(new Set(), 'b');
    expect(withoutHeld(list, held).map((x) => x.id)).toEqual(['a', 'c']);
    expect(withoutHeld(list, withoutId(held, 'b')).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('wiring', () => {
  it('no window.confirm is left in components/', () => {
    for (const f of ['Library', 'LibraryDetail', 'LibraryViews', 'LibraryCollections', 'CollectionPage']) expect(read(f)).not.toContain('confirm(');
  });
  it('each of the three screens uses the held delete', () => {
    expect(read('useHeldAssets')).toContain('holdDelete');
    expect(read('LibraryViews')).toContain('holdDelete');
    expect(read('LibraryCollections')).toContain('holdDelete');
  });
  it('the photo hold closes the panel with replace, so Back does not reopen it', () => {
    expect(read('Library')).toContain("setAssetId(null, 'replace')");
  });
  it('the inner scroll panels have bottom scroll padding', () => {
    expect(read('Library')).toContain('scroll-pb-[calc(var(--tabbar-space)');
    expect(read('LibraryDetail')).toContain('scroll-pb-8');
  });
});
