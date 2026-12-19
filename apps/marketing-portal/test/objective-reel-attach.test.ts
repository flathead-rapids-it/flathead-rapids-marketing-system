import { readFileSync } from 'fs';
import { join } from 'path';
import { ApiError } from '../lib/api';
import type { ItemReel } from '../lib/objectives';
import { objectivesApi } from '../lib/objectives';
import { UNDO_MS, attachProblem, attachedState, chooseBody, pickWarning, publishReason, reelLockedReason, restoreBody } from '../lib/reel-attach';

const row = (o: Partial<ItemReel> = {}): ItemReel => ({
  item_id: 'i1', render_id: 'r1', audio_id: 'a1', audio_title: 'Song', audio_artist: 'Band', audio_duration_ms: 30000,
  audio_volume: 40, video_volume: 80, share_to_feed: false, cover_ms: 1500, is_ai_generated: true, ...o,
});
const root = join(__dirname, '..');
const src = (f: string) => readFileSync(join(root, f), 'utf8');

describe('attachedState', () => {
  it('reads the server state; missing wins; none is unknown', () => {
    expect(attachedState(null)).toBe('unknown');
    expect(attachedState(row())).toBe('unknown');
    expect(attachedState(row({ state: 'making' }))).toBe('making');
    expect(attachedState(row({ state: 'ready', missing: true }))).toBe('missing');
    expect(attachedState(row({ state: 'missing' }))).toBe('missing');
  });
});

describe('reelLockedReason', () => {
  it('is null only for a draft of an open objective', () => {
    expect(reelLockedReason('draft', 'active')).toBeNull();
    expect(reelLockedReason('draft', 'ended')).toMatch(/ended/);
    expect(reelLockedReason('approved', 'active')).toMatch(/Edit \(back to draft\)/);
    expect(reelLockedReason('pending_approval', 'active')).toMatch(/Withdraw/);
    expect(reelLockedReason('posted', 'active')).toMatch(/Posting/);
  });
});

describe('attachProblem', () => {
  const err = (status: number, code: string, message = 'x') => new ApiError(message, status, code);
  it('classifies the typed errors', () => {
    expect(attachProblem(err(409, 'STALE'))).toEqual({ kind: 'stale' });
    expect(attachProblem(err(409, 'REEL_DUPLICATE_IN_OBJECTIVE')).kind).toBe('confirm');
    expect(attachProblem(err(409, 'REEL_HIDDEN')).kind).toBe('confirm');
    for (const c of ['REEL_NOT_READY', 'REEL_FAILED', 'REEL_MISSING', 'INVALID_STATE']) expect(attachProblem(err(409, c)).kind).toBe('text');
    expect(attachProblem(err(422, 'REEL_INVALID', 'A Reel must be 3 to 90 seconds.'))).toEqual({ kind: 'text', text: 'A Reel must be 3 to 90 seconds.' });
    expect(attachProblem(new Error(''))).toEqual({ kind: 'text', text: 'That did not work. Try again.' });
  });
});

describe('Undo bodies', () => {
  it('restoreBody sends the whole row back, music and cover included', () => {
    expect(restoreBody(row(), '2026-12-19T00:00:00.000Z')).toEqual({
      render_id: 'r1', share_to_feed: false, is_ai_generated: true, cover_ms: 1500,
      audio_id: 'a1', audio_title: 'Song', audio_artist: 'Band', audio_duration_ms: 30000, audio_volume: 40, video_volume: 80,
      expected_updated_at: '2026-12-19T00:00:00.000Z',
    });
  });
  it('a row with no track sends no track fields, and no cover when none', () => {
    const b = restoreBody(row({ audio_id: null, cover_ms: null }));
    expect(b).toEqual({ render_id: 'r1', share_to_feed: false, is_ai_generated: true });
  });
  it('choosing a Reel sends only the Reel (its own music is used), plus the version', () => {
    expect(chooseBody('r2')).toEqual({ render_id: 'r2' });
    expect(chooseBody('r2', 'v')).toEqual({ render_id: 'r2', expected_updated_at: 'v' });
  });
  it('Undo lasts 8 seconds', () => expect(UNDO_MS).toBe(8000));
});

describe('pickWarning', () => {
  it('says where the Reel is used and that music resets on a swap', () => {
    expect(pickWarning(null, false)).toBeNull();
    expect(pickWarning(2, false)).toBe('This Reel is already in 2 posts.');
    expect(pickWarning(1, true)).toMatch(/already in 1 post\. .*music/);
    expect(pickWarning(0, true)).toMatch(/music/);
  });
});

describe('publishReason', () => {
  const it0 = { state: 'draft' as const, kind: 'reel' as const, reel: row({ state: 'ready' }), objective_status: 'active' as const };
  it('explains each state that cannot publish; nothing when it can', () => {
    expect(publishReason(it0, ['edit', 'submit'])).toMatch(/approval first/);
    expect(publishReason({ ...it0, reel: null }, ['edit'])).toMatch(/Add a Reel/);
    expect(publishReason({ ...it0, state: 'approved' }, ['schedule', 'post', 'revise'])).toBeUndefined();
    expect(publishReason({ ...it0, state: 'pending_approval' }, ['withdraw'])).toMatch(/Waiting/);
    expect(publishReason({ ...it0, state: 'posted' }, ['remove'])).toBe('Already posted.');
    expect(publishReason({ ...it0, state: 'removed' }, [])).toBeUndefined();
    expect(publishReason({ ...it0, objective_status: 'ended' }, [])).toMatch(/ended/);
  });
  it('a gone or failed Reel blocks even an approved post', () => {
    expect(publishReason({ ...it0, state: 'approved', reel: row({ state: 'missing' }) }, ['schedule', 'post'])).toMatch(/gone/);
    expect(publishReason({ ...it0, state: 'approved', reel: row({ state: 'failed' }) }, ['schedule', 'post'])).toMatch(/failed/);
  });
});

describe('the calls', () => {
  it('putReel adds ?confirm=1 only when asked; removeReel sends the version in the query', async () => {
    const calls: string[][] = [];
    const api = objectivesApi({ request: (async (m: string, p: string) => { calls.push([m, p]); return {}; }) as never });
    await api.putReel('o', 'i', { render_id: 'r' });
    await api.putReel('o', 'i', { render_id: 'r' }, { confirm: true });
    await api.removeReel('o', 'i', '2026-12-19T00:00:00.000Z');
    await api.removeReel('o', 'i');
    expect(calls).toEqual([
      ['PUT', '/campaigns/v1/objectives/o/items/i/reel'],
      ['PUT', '/campaigns/v1/objectives/o/items/i/reel?confirm=1'],
      ['DELETE', '/campaigns/v1/objectives/o/items/i/reel?expected_updated_at=2026-12-19T00%3A00%3A00.000Z'],
      ['DELETE', '/campaigns/v1/objectives/o/items/i/reel'],
    ]);
  });
});

describe('the screen', () => {
  it('has no paste box, no setReel, and no dead AttachReel', () => {
    const v = src('components/objective/ItemView.tsx');
    expect(v).not.toContain('isRenderId');
    expect(v).not.toContain('Attach this Reel');
    expect(v).not.toContain('setReel');
    expect(src('components/CampaignReel.tsx')).not.toContain('AttachReel');
    expect(src('components/CampaignReel.tsx')).toContain('export function useRender');
  });
  it('Undo goes through putReel (full row), never setReel', () => {
    const a = src('components/objective/ReelAttach.tsx');
    expect(a).not.toContain('setReel');
    expect(a).toContain('restoreBody(row, version())');
    expect(a).toContain('useReelPickOpen');
  });
  it('Schedule and Post now always render for a writer, with a reason when off', () => {
    const v = src('components/objective/ItemView.tsx');
    expect(v).toContain('<ItemSchedule item={item} rows={rows ?? []} onRows={setRows} reload={loadRows} onChanged={refresh} disabledReason={publishNote} />');
    expect(v).toContain('<ItemPostNow item={item} rows={rows ?? []} onRows={setRows} onDone={refresh} disabledReason={publishNote} />');
    expect(src('components/objective/ItemSchedule.tsx')).toContain('disabledReason?: string');
    expect(src('components/objective/ItemPostNow.tsx')).toContain('disabledReason?: string');
  });
  it('the photo picker opens from ?pick=photo and keeps its props', () => {
    const v = src('components/objective/ItemView.tsx');
    expect(v).toContain("pickParam === 'photo'");
    expect(v).toContain('<PhotoPicker channels={item.channels} onCancel=');
  });
});
