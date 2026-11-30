import { DEFAULT_DRY_RUN, actionsFor, buildCampaignInput, canCreateCampaign, canDecide, createProblem } from '../lib/campaigns';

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
    expect(actionsFor('pending_approval', true)).toEqual(['approve', 'reject']);
    expect(actionsFor('pending_approval', false)).toEqual([]);
  });
  it('shows post only for approved campaigns and only to deciders', () => {
    expect(actionsFor('approved', true)).toEqual(['post']);
    expect(actionsFor('approved', false)).toEqual([]);
    expect(actionsFor('draft', true)).toEqual(['submit']);
    expect(actionsFor('posted', true)).toEqual([]);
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
