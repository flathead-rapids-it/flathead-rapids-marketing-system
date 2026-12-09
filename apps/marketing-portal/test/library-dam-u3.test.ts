import { readFileSync } from 'fs';
import { join } from 'path';
import { CHUNK, MAX_SELECT, addable, bulkTags, chunk, hideAllowed, outcomeText, rangeIds, runChunks } from '../lib/selection';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`);
const okAll = async (part: string[]) => ({ ok: part, failed: [], undo: [{ action: 'set_rating' as const, ids: part, rating: 0 }] });

describe('chunk and range', () => {
  it('splits into 100s', () => expect(chunk(ids(250)).map((c) => c.length)).toEqual([100, 100, 50]));
  it('takes the ids between two photos, either way round', () => {
    expect(rangeIds(['a', 'b', 'c', 'd'], 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(rangeIds(['a', 'b', 'c', 'd'], 'c', 'a')).toEqual(['a', 'b', 'c']);
    expect(rangeIds(['a', 'b'], 'a', 'zz')).toEqual([]);
  });
  it('never lets the selection pass 500', () => {
    const have = new Set(ids(498));
    const r = addable(have, ['id0', 'x1', 'x2', 'x3']);
    expect(r).toEqual({ add: ['x1', 'x2'], cut: true });
    expect(MAX_SELECT).toBe(500);
  });
  it('reads typed tags with commas only', () => expect(bulkTags('Goal, Spring 2026,,')).toEqual(['goal', 'spring 2026']));
  it('turns delete on only for the exact count', () => {
    expect(hideAllowed('3', 3)).toBe(true);
    expect(hideAllowed(' 3 ', 3)).toBe(true);
    expect(hideAllowed('30', 3)).toBe(false);
    expect(hideAllowed('', 3)).toBe(false);
  });
});

describe('runChunks', () => {
  it('sends chunks of 100 in order, merges the answers and reports progress', async () => {
    const call = jest.fn(okAll);
    const progress: number[] = [];
    const o = await runChunks(ids(250), call, { onProgress: (d) => progress.push(d) });
    expect(call.mock.calls.map((c) => c[0].length)).toEqual([100, 100, 50]);
    expect(o).toMatchObject({ ok: 250, stopped: false, unsent: 0 });
    expect(o.undo).toHaveLength(3);
    expect(progress).toEqual([100, 200, 250]);
  });
  it('Stop ends the run between chunks and says how many were not sent', async () => {
    let stop = false;
    const call = jest.fn(async (p: string[]) => ((stop = true), okAll(p)));
    const o = await runChunks(ids(250), call, { shouldStop: () => stop });
    expect(call).toHaveBeenCalledTimes(1);
    expect(o).toMatchObject({ ok: 100, stopped: true, unsent: 150 });
    expect(outcomeText('Tags added', o)).toBe('Tags added: 100 photos. Stopped. 150 not sent.');
  });
  it('an error keeps what was done and what can be undone', async () => {
    const call = jest.fn().mockImplementationOnce(okAll).mockRejectedValueOnce(new Error('No connection.'));
    const o = await runChunks(ids(150), call);
    expect(o).toMatchObject({ ok: 100, stopped: true, error: 'No connection.', unsent: 50 });
    expect(o.undo).toHaveLength(1);
  });
  it('collects per-photo failures and names them in plain words', async () => {
    const o = await runChunks(['a', 'b', 'c'], async () => ({ ok: ['a'], failed: [{ id: 'b', code: 'ASSET_IN_USE' }, { id: 'c', code: 'ASSET_IN_USE' }] }));
    expect(outcomeText('Deleted', o)).toBe('Deleted: 1 photo. 2 in a campaign that is waiting, approved or scheduled.');
  });
});

describe('the parts are wired', () => {
  const read = (f: string) => readFileSync(join(__dirname, `../components/${f}.tsx`), 'utf8');
  it('the slot mounts the bar, and the page passes it the list', () => {
    expect(read('LibraryBulkSlot')).toContain('<BulkBar');
    expect(read('Library')).toContain('<LibraryBulkSlot');
  });
  it('delete goes through the confirm sheet, not window.confirm', () => {
    const bar = read('BulkBar');
    expect(bar).toContain('<BulkConfirm');
    expect(bar).not.toContain('window.confirm');
    expect(read('BulkConfirm')).toContain('hideAllowed(typed, count)');
  });
  it('the bar clears the phone home bar and has 44 px buttons', () => {
    expect(read('BulkBar')).toContain('env(safe-area-inset-bottom)');
    expect(read('BulkBar')).toContain('min-h-11');
  });
  it('the grid has Select, shift-range and long press, and none of it in the hidden list', () => {
    const g = read('LibraryGrid');
    expect(g).toContain('e.shiftKey');
    expect(g).toContain('LONG_PRESS_MS');
    expect(g).toContain('!hiddenView');
  });
  it('the chunk size matches the API limit', () => expect(CHUNK).toBe(100));
});
