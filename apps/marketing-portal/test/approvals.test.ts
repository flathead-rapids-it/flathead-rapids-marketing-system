import { approveRow, isMine, loadQueue, openLink, undoApprove, visibleRows, waitingSince, type ApprovalRow } from '../lib/approvals';
import { holdDecision, restoreItems } from '../lib/review';

const row = (over: Partial<ApprovalRow> = {}): ApprovalRow => ({
  id: 'i1', item_id: 'i1', objective_id: 'o1', objective_name: 'Spring', kind: 'image', channels: ['facebook'], caption_start: 'Hi',
  submitter: 'me', waiting_since: '2026-12-08T10:00:00Z', photo_variant_id: null, planned_at: null, ...over,
});
const fakeApi = () => {
  const calls: [string, string][] = [];
  return { calls, request: (async (m: string, p: string) => { calls.push([m, p]); return {}; }) as never };
};

describe('approvals queue', () => {
  it('approve calls approve, Undo calls revise', async () => {
    const api = fakeApi();
    await approveRow(api, row());
    await undoApprove(api, row());
    expect(api.calls).toEqual([
      ['POST', '/campaigns/v1/objectives/o1/items/i1/approve'],
      ['POST', '/campaigns/v1/objectives/o1/items/i1/revise'],
    ]);
  });

  it('loads the pending list', async () => {
    const api = fakeApi();
    const ok = { request: (async (_m: string, p: string) => { api.calls.push(['GET', p]); return { data: [row()], total: 1 }; }) as never };
    const r = await loadQueue(ok);
    expect(api.calls[0][1]).toContain('/items?state=pending_approval');
    expect(r.data[0].id).toBe('i1');
    await expect(loadQueue(api)).rejects.toThrow('without a list');
  });

  it('non-admins see only their own rows; admins see all', () => {
    const rows = [row({ id: 'a', item_id: 'a', submitter: 'me' }), row({ id: 'b', item_id: 'b', submitter: 'x' })];
    expect(visibleRows(rows, false, 'me').map((r) => r.item_id)).toEqual(['a']);
    expect(visibleRows(rows, true, 'me')).toHaveLength(2);
    expect(visibleRows(rows, false, undefined)).toHaveLength(0);
  });

  it('knows its own submissions', () => {
    expect(isMine(row(), 'me')).toBe(true);
    expect(isMine(row(), 'other')).toBe(false);
    expect(isMine(row(), undefined)).toBe(false);
  });

  it('Undo puts the row back where it was', () => {
    const rows = [row({ id: 'a', item_id: 'a' }), row({ id: 'b', item_id: 'b' }), row({ id: 'c', item_id: 'c' })];
    const { remaining, restore } = holdDecision(rows, ['b']);
    expect(remaining.map((r) => r.item_id)).toEqual(['a', 'c']);
    expect(restoreItems(remaining, restore).map((r) => r.item_id)).toEqual(['a', 'b', 'c']);
  });

  it('says how long a post has waited', () => {
    const now = new Date('2026-12-10T18:00:00Z');
    expect(waitingSince('2026-12-10T16:00:00Z', now)).toBe('Waiting since today');
    expect(waitingSince('2026-12-08T18:00:00Z', now)).toMatch(/^Waiting since [A-Z][a-z]{2}$/);
    expect(waitingSince('2026-11-01T18:00:00Z', now)).toMatch(/^Waiting since Nov/);
    expect(waitingSince('bad', now)).toBe('Waiting');
  });

  it('Open goes to the post on its objective', () => {
    expect(openLink(row())).toBe('/objectives/?id=o1&tab=posts&item=i1');
  });
});
