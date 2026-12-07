import * as R from '../lib/campaigns';
import { ApiError } from '../lib/api';
import { DEFAULT_DRY_RUN, actionsFor, buildCampaignInput, canCreateCampaign, canDecide, createProblem, buildCampaignPatch, editProblem, editErrorText, duplicateCampaign, lifecycleErrorText, whoText, historyLabel } from '../lib/campaigns';

const acct = (roles: string[]) => ({ idTokenClaims: { roles } });

describe('role gating of approve', () => {
  it('lets marketing managers and admins decide', () => {
    expect(canDecide(acct(['marketing_manager']))).toBe(true);
    expect(canDecide(acct(['admin']))).toBe(true);
  });
  it('does not let volunteers or signed-out users decide', () => {
    expect(canDecide(acct(['volunteer']))).toBe(false);
    expect(canDecide(acct([]))).toBe(false);
    expect(canDecide(null)).toBe(false);
  });
  it('shows approve and reject only to deciders', () => {
    expect(actionsFor('pending_approval', true)).toEqual(['approve', 'reject', 'withdraw', 'duplicate']);
    expect(actionsFor('pending_approval', false)).toEqual([]);
  });
  it('shows post only for approved campaigns and only to deciders', () => {
    expect(actionsFor('approved', true)).toEqual(['post', 'revise_approved', 'duplicate']);
    expect(actionsFor('approved', false)).toEqual([]);
    expect(actionsFor('draft', true)).toEqual(['submit', 'edit', 'delete', 'duplicate']);
    expect(actionsFor('draft', false)).toEqual(['submit']);
    expect(actionsFor('rejected', true)).toEqual(['revise', 'duplicate']);
    expect(actionsFor('rejected', false)).toEqual([]);
    expect(actionsFor('posted', true)).toEqual(['duplicate']);
    expect(actionsFor('posted', false)).toEqual([]);
  });
});

describe('dry run', () => {
  it('is on by default', () => {
    expect(DEFAULT_DRY_RUN).toBe(true);
  });
});

describe('create form', () => {
  it('builds the planner payload with plain defaults', () => {
    const i = buildCampaignInput({ name: ' Fall ', caption: ' Go! ', targets: ['facebook'] }, new Date('2026-11-29T12:00:00Z'));
    expect(i).toMatchObject({ name: 'Fall', caption: 'Go!', targets: ['facebook'], media_type: 'free', flight_start: '2026-11-29', flight_end: '2026-12-29' });
  });
  it('explains what is missing', () => {
    const ok = { name: 'a', caption: '', targets: ['instagram' as const], variantCount: 1 };
    expect(createProblem(ok)).toBeNull();
    expect(createProblem({ ...ok, name: ' ' })).toMatch(/name/);
    expect(createProblem({ ...ok, targets: [] })).toMatch(/Facebook/);
    expect(createProblem({ ...ok, variantCount: 0 })).toMatch(/image/);
    expect(createProblem({ ...ok, caption: 'x'.repeat(2201) })).toMatch(/2200/);
  });
});

describe('new campaign button', () => {
  it('is for managers and admins, on any screen size', () => {
    expect(canCreateCampaign(acct(['marketing_manager']))).toBe(true);
    expect(canCreateCampaign(acct(['admin']))).toBe(true);
    expect(canCreateCampaign(acct(['volunteer']))).toBe(false);
    expect(canCreateCampaign(null)).toBe(false);
  });
});

describe('edit helpers', () => {
  it('builds a patch with trimmed text and only the three fields', () => {
    expect(buildCampaignPatch({ name: ' A ', caption: ' hi ', targets: ['facebook'] })).toEqual({ name: 'A', caption: 'hi', targets: ['facebook'] });
  });
  it('names what stops a save', () => {
    expect(editProblem({ name: ' ', caption: '', targets: ['facebook'] })).toMatch(/name/);
    expect(editProblem({ name: 'A', caption: 'x'.repeat(2201), targets: ['facebook'] })).toMatch(/2200/);
    expect(editProblem({ name: 'A', caption: '', targets: [] })).toMatch(/Facebook/);
    expect(editProblem({ name: 'A', caption: '', targets: ['instagram'] })).toBeNull();
  });
  it('keeps the API words for a ratio error and rewrites a state clash', () => {
    expect(editErrorText(new ApiError('Instagram needs a ratio from 4:5 to 1.91:1.', 422, 'INSTAGRAM_RATIO'))).toMatch(/Instagram needs/);
    expect(editErrorText(new ApiError('x', 409))).toMatch(/no longer a draft/);
    expect(editErrorText(new Error('boom'))).toMatch(/Try again/);
  });
});

describe('lifecycle words', () => {
  it('explains 409s in plain words', () => {
    expect(lifecycleErrorText(new ApiError('x', 409, 'ALREADY_POSTED'))).toMatch(/already posted/);
    expect(lifecycleErrorText(new ApiError('x', 409, 'UNKNOWN_OUTCOME'))).toMatch(/Check the Facebook/);
    expect(lifecycleErrorText(new ApiError('x', 409, 'IN_PROGRESS'))).toMatch(/right now/);
    expect(lifecycleErrorText(new ApiError('x', 409))).toMatch(/Reload/);
  });
  it('names the actor as you or someone else, never an id', () => {
    expect(whoText('abc', 'abc')).toBe('you');
    expect(whoText('abc', 'zzz')).toBe('someone else');
    expect(whoText('abc', undefined)).toBe('someone else');
    expect(whoText(null, 'abc')).toBe('someone else');
  });
  it('labels history actions', () => {
    expect(historyLabel('withdrawn')).toMatch(/draft/);
    expect(historyLabel('new_thing')).toBe('new thing');
  });
});

describe('duplicateCampaign', () => {
  it('copies name, caption, channels and images, and counts skipped ones', async () => {
    const created: unknown[] = [];
    const added: string[] = [];
    const api = {
      createCampaign: async (i: unknown) => (created.push(i), { id: 'new1' }),
      addCampaignAsset: async (_id: string, v: string) => {
        if (v === 'hidden') throw new ApiError('gone', 400);
        added.push(v);
      },
    };
    const r = await duplicateCampaign(api, { name: 'Fall', caption: 'Hi', targets: ['facebook'] }, [{ variantId: 'a' }, { variantId: 'hidden' }, { variantId: 'b' }]);
    expect(r).toEqual({ id: 'new1', added: 2, skipped: 1 });
    expect(added).toEqual(['a', 'b']);
    expect(created[0]).toMatchObject({ name: 'Fall copy', caption: 'Hi', targets: ['facebook'] });
  });
});

describe('reel campaigns', () => {
  const ok = { status: 'complete', width: 1080, height: 1920, duration_ms: 20_000 };

  it('keeps practice runs as the default', () => {
    expect(R.DEFAULT_DRY_RUN).toBe(true);
  });
  it('maps render status to card state', () => {
    expect(R.reelCardState('pending')).toBe('processing');
    expect(R.reelCardState('processing')).toBe('processing');
    expect(R.reelCardState('complete')).toBe('ready');
    expect(R.reelCardState('failed')).toBe('failed');
    expect(R.reelCardState(undefined)).toBe('processing');
  });
  it('allows only a finished, right-sized reel', () => {
    expect(R.attachProblem(ok)).toBeNull();
    expect(R.attachProblem(null)).toMatch(/Reel id/);
    expect(R.attachProblem({ ...ok, status: 'processing' })).toMatch(/still being made/);
    expect(R.attachProblem({ ...ok, status: 'failed', error: 'Too big.' })).toBe('Too big.');
    expect(R.attachProblem({ ...ok, duration_ms: 2_999 })).toMatch(/3 to 90/);
    expect(R.attachProblem({ ...ok, duration_ms: 90_001 })).toMatch(/3 to 90/);
    expect(R.attachProblem({ ...ok, duration_ms: 3_000 })).toBeNull();
    expect(R.attachProblem({ ...ok, duration_ms: 90_000 })).toBeNull();
    expect(R.attachProblem({ ...ok, width: 1920, height: 1080 })).toMatch(/1080 by 1920/);
  });
  it('checks the reel id shape', () => {
    expect(R.isRenderId('3f2b8c1e-5a4d-4e6f-9a1b-0c2d3e4f5a6b')).toBe(true);
    expect(R.isRenderId(' 3f2b8c1e-5a4d-4e6f-9a1b-0c2d3e4f5a6b ')).toBe(true);
    expect(R.isRenderId('../x')).toBe(false);
  });
  it('builds a reel draft and the reel body', () => {
    const i = R.buildReelCampaignInput({ name: ' A ', caption: 'c', targets: ['instagram'] }, new Date('2026-12-02T00:00:00Z'));
    expect(i.post_kind).toBe('reel');
    expect(i.name).toBe('A');
    expect(R.buildReelInput(' abc ')).toEqual({ render_id: 'abc' });
    const keep = { audio_id: '9', audio_title: 'T', audio_volume: 50 };
    expect(R.buildReelInput('abc', keep)).toEqual({ render_id: 'abc', ...keep });
    expect(R.buildReelInput('abc', { audio_id: null, audio_volume: 50 })).toEqual({ render_id: 'abc' });
  });
  it('explains where music plays', () => {
    const track = { audio_id: '9', audio_title: 'Song', audio_artist: 'Band' };
    const both = R.reelNotes(['facebook', 'instagram'], track).join(' ');
    expect(both).toMatch(/Instagram: music plays \(Song by Band\)/);
    expect(both).toMatch(/Facebook: silent/);
    expect(R.reelNotes(['facebook'], track).join(' ')).toMatch(/only used on Instagram/);
    expect(R.reelNotes(['instagram'], null).join(' ')).toMatch(/No music chosen/);
  });
  it('a reel campaign has no edit or duplicate button', () => {
    expect(R.actionsFor('draft', true, true)).toEqual(['submit', 'delete']);
    expect(R.actionsFor('draft', true)).toContain('edit');
    expect(R.actionsFor('approved', true, true)).toEqual(['post', 'revise_approved']);
  });
  it('words a reel schedule row and knows when to refresh', () => {
    const row = { state: 'firing', channel: 'instagram' as const };
    expect(R.scheduleRowState(row, true, 'Posting now')).toBe('Processing at Instagram');
    expect(R.scheduleRowState(row, false, 'Posting now')).toBe('Posting now');
    expect(R.reelRowsBusy([row], true)).toBe(true);
    expect(R.reelRowsBusy([{ state: 'done' }], true)).toBe(false);
    expect(R.reelRowsBusy([row], false)).toBe(false);
  });
  it('formats length', () => {
    expect(R.formatDuration(83_000)).toBe('1:23');
    expect(R.formatDuration(null)).toBe('');
  });
});

describe('loadErrorKind (campaign deep link)', () => {
  it('maps 404 and 403 to Not found and No access', () => {
    expect(R.loadErrorKind(new ApiError('x', 404))).toBe('not_found');
    expect(R.loadErrorKind(new ApiError('x', 403))).toBe('forbidden');
  });
  it('leaves other errors as plain errors', () => {
    expect(R.loadErrorKind(new ApiError('x', 503))).toBeNull();
    expect(R.loadErrorKind(new Error('offline'))).toBeNull();
  });
});
