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
