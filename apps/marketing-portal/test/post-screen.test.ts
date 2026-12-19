import { readFileSync } from 'fs';
import { join } from 'path';
import type { Item, ItemState, ObjectiveStatus } from '../lib/objectives';
import { itemActions } from '../lib/objectives';
import { POSTING_LOCKED, canEditApproved, leftOf, postLinkParams, postStage, primaryOf } from '../lib/post-screen';

const item = (o: Partial<Item> = {}): Item => ({
  id: 'i1', objective_id: 'o1', kind: 'image', caption: 'Hi', channels: ['facebook'], link_url: null, state: 'draft', rejected_reason: null, approved_by: null,
  created_at: '2026-12-01T00:00:00Z', assets: [{ asset_variant_id: 'v1' }], reel: null, objective_status: 'active', ...o,
}) as unknown as Item;
const W = { isAdmin: false, canWrite: true };
const A = { isAdmin: true, canWrite: true };
const R = { isAdmin: false, canWrite: false };
const stage = (i: Item, rows: { state: string; dry_run?: boolean }[] | null = null, who = W) => postStage(i, rows, who);

describe('postStage', () => {
  it('names each state of a post', () => {
    expect(stage(item()).key).toBe('draft');
    expect(stage(item({ state: 'pending_approval' })).key).toBe('in_review');
    expect(stage(item({ state: 'approved' })).key).toBe('approved');
    expect(stage(item({ state: 'approved' }), [{ state: 'scheduled' }]).key).toBe('scheduled');
    expect(stage(item({ state: 'approved' }), [{ state: 'firing' }]).key).toBe('posting');
    expect(stage(item({ state: 'approved' }), [{ state: 'failed' }]).key).toBe('failed');
    expect(stage(item({ state: 'posted' })).key).toBe('posted');
    expect(stage(item({ state: 'rejected' })).key).toBe('rejected');
  });
  it('posting and unknown are locked and say so', () => {
    const p = stage(item({ state: 'approved' }), [{ state: 'firing' }]);
    expect(p.locked).toBe(true);
    expect(p.next).toBe(POSTING_LOCKED);
    const u = stage(item({ state: 'approved' }), [{ state: 'unknown' }]);
    expect(u.key).toBe('unknown');
    expect(u.locked).toBe(true);
    expect(u.next.startsWith(POSTING_LOCKED)).toBe(true);
  });
  it('unknown and firing beat failed and scheduled; cancelled rows and practice-done rows count for nothing', () => {
    expect(stage(item({ state: 'approved' }), [{ state: 'failed' }, { state: 'firing' }]).key).toBe('posting');
    expect(stage(item({ state: 'approved' }), [{ state: 'scheduled' }, { state: 'unknown' }]).key).toBe('unknown');
    expect(stage(item({ state: 'approved' }), [{ state: 'cancelled' }]).key).toBe('approved');
    expect(stage(item({ state: 'approved' }), [{ state: 'done', dry_run: true }]).key).toBe('approved');
  });
  it('a reader gets a stage line that sends nobody to a button they do not have', () => {
    expect(stage(item(), null, R).next).toMatch(/People who can edit/);
    expect(stage(item({ state: 'approved' }), null, R).next).toMatch(/People who can edit/);
    expect(stage(item({ state: 'pending_approval' }), null, R).next).toMatch(/admin/);
  });
  it('a closed objective says so', () => {
    for (const status of ['ended', 'archived'] as ObjectiveStatus[]) {
      expect(stage(item({ objective_status: status })).next).toMatch(/closed/);
      expect(stage(item({ state: 'approved', objective_status: status })).next).toMatch(/closed/);
    }
  });
});

describe('leftOf', () => {
  it('gives a plain reason and a target for each missing part', () => {
    const l = leftOf(item({ assets: [], caption: ' ', channels: [] }));
    expect(l.map((r) => r.target)).toEqual(['media', 'caption', 'channels']);
    expect(l[0].reason).toMatch(/Choose a photo/);
    expect(leftOf(item({ kind: 'reel', reel: null }))[0].reason).toMatch(/Choose a Reel/);
  });
  it('is empty for a complete post', () => {
    expect(leftOf(item())).toEqual([]);
  });
});

describe('primaryOf: one action per state', () => {
  const act = (i: Item, rows: { state: string }[] | null = null, who = W) => primaryOf(i, postStage(i, rows, who), who);
  it('draft sends for approval, and says why not when something is left', () => {
    expect(act(item())).toMatchObject({ kind: 'step', step: 'submit', label: 'Send for approval', disabled: false });
    const p = act(item({ caption: '' }));
    expect(p).toMatchObject({ step: 'submit', disabled: true });
    expect((p as { reason: string }).reason).toMatch(/caption/);
  });
  it('review: admin approves, others have none', () => {
    expect(act(item({ state: 'pending_approval' }), null, A)).toMatchObject({ step: 'approve' });
    expect(act(item({ state: 'pending_approval' }))).toBeNull();
  });
  it('approved, scheduled and failed go to Publish; rejected goes back to draft', () => {
    expect(act(item({ state: 'approved' }))).toMatchObject({ kind: 'go', target: 'publish' });
    expect(act(item({ state: 'approved' }), [{ state: 'scheduled' }])).toMatchObject({ kind: 'go', target: 'publish' });
    expect(act(item({ state: 'approved' }), [{ state: 'failed' }])).toMatchObject({ kind: 'go', label: 'Fix and retry' });
    expect(act(item({ state: 'rejected' }))).toMatchObject({ step: 'revise', label: 'Back to draft' });
  });
  it('nothing while posting, after posting, for a reader or in a closed objective', () => {
    expect(act(item({ state: 'approved' }), [{ state: 'firing' }])).toBeNull();
    expect(act(item({ state: 'approved' }), [{ state: 'unknown' }])).toBeNull();
    expect(act(item({ state: 'posted' }))).toBeNull();
    expect(act(item(), null, R)).toBeNull();
    expect(act(item({ objective_status: 'ended' }))).toBeNull();
    expect(act(item({ state: 'approved', objective_status: 'archived' }))).toBeNull();
  });
});

describe('canEditApproved', () => {
  const can = (state: ItemState, rows: { state: string }[] | null, canWrite = true, status: ObjectiveStatus = 'active') => {
    const i = item({ state, objective_status: status });
    return canEditApproved(postStage(i, rows, { isAdmin: false, canWrite }), itemActions(state, false, status), canWrite);
  };
  it('is offered for an approved post, scheduled or failed, not while posting', () => {
    expect(can('approved', null)).toBe(true);
    expect(can('approved', [{ state: 'scheduled' }])).toBe(true);
    expect(can('approved', [{ state: 'failed' }])).toBe(true);
    expect(can('approved', [{ state: 'firing' }])).toBe(false);
    expect(can('approved', [{ state: 'unknown' }])).toBe(false);
  });
  it('is not offered to a reader, in a closed objective, or for other states', () => {
    expect(can('approved', null, false)).toBe(false);
    expect(can('approved', null, true, 'ended')).toBe(false);
    expect(can('draft', null)).toBe(false);
    expect(can('posted', null)).toBe(false);
  });
});

describe('the address of a post', () => {
  it('carries the objective, the tab and ?item', () => {
    expect(postLinkParams('o1', 'i1')).toEqual({ id: 'o1', tab: 'posts', item: 'i1' });
  });
});

describe('ItemView source', () => {
  const src = readFileSync(join(__dirname, '..', 'components', 'objective', 'ItemView.tsx'), 'utf8');
  it('is full width', () => {
    expect(src).not.toMatch(/max-w-3xl/);
  });
  it('uses the one sticky action bar, the ID chip and the shared reveal', () => {
    expect(src).toContain('<ActionBar');
    expect(src).toContain('IdChip');
    expect(src).toContain('revealSection');
    expect(src).toContain('useReveal');
  });
  it('passes the posting reason to Schedule and Post now and keeps their props otherwise', () => {
    expect(src).toMatch(/<ItemSchedule item=\{item\} rows=\{rows \?\? \[\]\} onRows=\{setRows\} reload=\{loadRows\} onChanged=\{refresh\} disabledReason=\{publishNote\} \/>/);
    expect(src).toMatch(/<ItemPostNow item=\{item\} rows=\{rows \?\? \[\]\} onRows=\{setRows\} onDone=\{refresh\} disabledReason=\{publishNote\} \/>/);
  });
  it('has no consent text and no auto post', () => {
    expect(src).not.toMatch(/consent/i);
    expect(src).not.toMatch(/dryRun=\{false\}/);
  });
});
