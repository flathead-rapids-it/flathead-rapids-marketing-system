import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '../lib/api';
import { liveAdsClient, type AdAccount, type AdFlags, type AdPlanRow } from '../lib/ads-api';
import { createFixtureClient, fixtureAccounts, fixtureFlags, fixturePlans, FIXTURE_OTHER } from '../app/ads/_lib/fixtures';
import {
  applyFilters, flowState, geoSummary, goLiveOk, localFanOut, meFrom, money, parseDollars, planActions, planProblems, readBackLines, readBackWorst, readFilters, readStep,
  spendLevel, spendPct, worstCaseCents, type Who,
} from '../app/ads/_lib/plans';
import { Bar, StatusChip } from '../app/ads/_components/parts';

const ME: Who = { id: 'me', roles: ['marketing_manager'] };
const ADMIN: Who = { id: 'admin-1', roles: ['admin'] };
const plans = fixturePlans();
const byStatus = (s: string) => plans.find((p) => p.status === s) as AdPlanRow;
const flags = (o: Partial<AdFlags> = {}): AdFlags => ({ ...fixtureFlags(), ads_enabled: true, live_allowed: true, ...o });
const acct = (o: Partial<AdAccount> = {}): AdAccount => ({ ...fixtureAccounts()[0], ...o });
const state = (id: string, acts: ReturnType<typeof planActions>) => acts.find((a) => a.id === id);

describe('money and worst case', () => {
  it('formats cents and parses typed dollars', () => {
    expect(money(5000)).toBe('$50');
    expect(money(1250)).toBe('$12.50');
    expect(money(null)).toBe('—');
    expect(parseDollars('12.5')).toBe(1250);
    expect(parseDollars('$1,000')).toBe(100000);
    expect(parseDollars('0')).toBeNull();
    expect(parseDollars('abc')).toBeNull();
    expect(parseDollars('1.234')).toBeNull();
  });
  it('counts a daily budget with overspend and Meta radius fan-out', () => {
    const p = { ...byStatus('draft') };
    expect(worstCaseCents({ budget: { kind: 'lifetime', amount_cents: 5000 }, schedule: p.schedule }, 1)).toBe(5000);
    // 7 days x $10 x 2 overspend
    expect(worstCaseCents({ budget: { kind: 'daily', amount_cents: 1000 }, schedule: p.schedule }, 1)).toBe(7 * 1000 * 2);
    expect(localFanOut(p)).toBe(1); // one include radius
    const two = { ...p, geo: { ...p.geo, rules: [...p.geo.rules, { ...p.geo.rules[0], id: 'x2', label: '5 mi' }] } };
    expect(localFanOut(two as AdPlanRow)).toBe(2);
    expect(localFanOut({ ...two, platform: 'google_ads' } as AdPlanRow)).toBe(1);
  });
});

describe('plan problems', () => {
  it('a fixture draft is valid, an empty one lists what is missing', () => {
    expect(planProblems(byStatus('draft'))).toEqual([]);
    const empty = { ...byStatus('draft'), name: '', special_ad_answered: false, max_total_cents: 0, geo: { ...byStatus('draft').geo, rules: [] }, creative: { asset_variant_ids: [], caption: '', landing_url: 'http://x' } };
    const f = planProblems(empty).map((x) => x.field);
    expect(f).toEqual(expect.arrayContaining(['name', 'geo', 'special', 'max', 'landing', 'creative']));
  });
  it('refuses a worst case above the total limit', () => {
    const p = { ...byStatus('draft'), max_total_cents: 4000 };
    expect(planProblems(p).some((x) => x.field === 'max' && /worst case/.test(x.message))).toBe(true);
  });
  it('special_ad_categories must be answered (an empty answer counts)', () => {
    expect(planProblems({ ...byStatus('draft'), special_ad_answered: false }).some((x) => x.field === 'special')).toBe(true);
    expect(planProblems({ ...byStatus('draft'), special_ad_answered: true, special_ad_categories: [] }).some((x) => x.field === 'special')).toBe(false);
  });
});

describe('who may do what', () => {
  it('the writer cannot approve their own plan; another person can', () => {
    const mine = { ...byStatus('draft'), created_by: { id: 'me', name: 'Me' } };
    expect(state('approve', planActions(mine, ME, flags(), acct()))).toMatchObject({ allowed: false, reason: expect.stringMatching(/different person/) });
    expect(state('approve', planActions(byStatus('draft'), ME, flags(), acct()))?.allowed).toBe(true);
  });
  it('an invalid draft cannot be approved and says why', () => {
    const bad = { ...byStatus('draft'), name: '' };
    expect(state('approve', planActions(bad, ME, flags(), acct()))).toMatchObject({ allowed: false, reason: expect.stringMatching(/Fix first/) });
  });
  it('go live: admin only, not the writer, flags and account must allow', () => {
    const p = byStatus('created_paused');
    expect(state('go_live', planActions(p, ME, flags(), acct()))?.reason).toMatch(/admin/);
    expect(state('go_live', planActions({ ...p, created_by: { id: ADMIN.id, name: 'A' } }, ADMIN, flags(), acct()))?.reason).toMatch(/different person/);
    expect(state('go_live', planActions(p, ADMIN, flags({ live_allowed: false }), acct()))?.reason).toMatch(/not allowed/);
    expect(state('go_live', planActions(p, ADMIN, flags({ ads_enabled: false }), acct()))?.reason).toMatch(/switched off/);
    expect(state('go_live', planActions(p, ADMIN, flags(), acct({ status: 'needs_auth' })))?.reason).toMatch(/not signed in/);
    expect(state('go_live', planActions(p, ADMIN, flags(), acct()))?.allowed).toBe(true);
  });
  it('create is blocked while ads are off or the account needs sign-in', () => {
    const p = byStatus('approved');
    expect(state('create', planActions(p, ME, flags({ ads_enabled: false }), acct()))?.allowed).toBe(false);
    expect(state('create', planActions(p, ME, flags(), acct({ status: 'needs_auth' })))?.allowed).toBe(false);
    expect(state('create', planActions(p, ME, flags(), acct()))?.allowed).toBe(true);
  });
  it('a live plan can be paused by staff, ended only by an admin', () => {
    const p = byStatus('active');
    expect(state('pause', planActions(p, ME, flags(), acct()))?.allowed).toBe(true);
    expect(state('end', planActions(p, ME, flags(), acct()))?.allowed).toBe(false);
    expect(state('end', planActions(p, ADMIN, flags(), acct()))?.allowed).toBe(true);
  });
  it('typed go-live confirmation is the 8-character plan ID', () => {
    const id = '33333333-3333-4333-8333-333333333333';
    expect(goLiveOk('33333333', id)).toBe(true);
    expect(goLiveOk(' 33333333 ', id)).toBe(true);
    expect(goLiveOk('3333333', id)).toBe(false);
  });
  it('meFrom prefers the Entra object id', () => {
    expect(meFrom({ idTokenClaims: { oid: 'o1' }, localAccountId: 'l1' }, ['admin']).id).toBe('o1');
    expect(meFrom({ localAccountId: 'l1' }, []).id).toBe('l1');
  });
});

describe('summaries, filters, timeline', () => {
  it('summarises places with the excluded ones named', () => {
    expect(geoSummary(byStatus('draft').geo)).toBe('15 mi around Kalispell, not Flathead County');
    expect(geoSummary({ version: 1, rules: [], audience_presence: 'people_in_area' })).toBe('No places yet');
  });
  it('reads filters from the URL and ignores junk', () => {
    expect(readFilters({ platform: 'meta_ads', status: 'active', objective: 'o' })).toEqual({ platform: 'meta_ads', status: 'active', objective: 'o' });
    expect(readFilters({ platform: 'bogus', status: 'x', objective: null })).toEqual({});
    expect(applyFilters(plans, { status: 'active' })).toHaveLength(1);
    expect(applyFilters(plans, { platform: 'google_ads' })).toHaveLength(1);
  });
  it('steps and spend bars', () => {
    expect(readStep('3')).toBe(3);
    expect(readStep('9')).toBe(1);
    expect(readStep(null)).toBe(1);
    expect(spendPct(50, 100)).toBe(50);
    expect(spendPct(500, 100)).toBe(100);
    expect(spendPct(1, 0)).toBe(100);
    expect(spendLevel(80)).toBe('warn');
    expect(spendLevel(100)).toBe('full');
  });
  it('timeline marks steps', () => {
    expect(flowState('approved', 'draft')).toBe('done');
    expect(flowState('approved', 'approved')).toBe('now');
    expect(flowState('approved', 'active')).toBe('todo');
    expect(flowState('paused', 'created_paused')).toBe('done');
    expect(flowState('paused', 'active')).toBe('todo');
    expect(flowState('failed', 'draft')).toBe('todo');
  });
  it('read back says WIDER when the platform holds more', () => {
    const u = { unit_key: 'u0', name: 'n', checked_at: '2027-01-01T00:00:00Z', match: false, missing: [], unexpected: ['include:Whitefish'], presence_mismatch: false, special_ad_categories_mismatch: false, not_paused: [] };
    expect(readBackLines(u)[0]).toMatch(/^WIDER than approved/);
    expect(readBackWorst([u])).toBe('wide');
    expect(readBackWorst([{ ...u, match: true, unexpected: [] }])).toBe('ok');
    expect(readBackWorst([{ ...u, unexpected: [], missing: ['x'] }])).toBe('narrow');
  });
});

describe('fixture client flow', () => {
  const make = (me: { id: string; name: string }, f?: Partial<AdFlags>) => createFixtureClient({ me, now: () => '2027-01-02T03:04:05.000Z' }, { flags: { ...fixtureFlags(), ...f } });
  it('a new draft is empty, saves, and its writer cannot approve it', async () => {
    const mine = make({ id: 'me', name: 'Me' });
    const d = await mine.createDraft();
    expect(d.status).toBe('draft');
    expect(d.special_ad_answered).toBe(false);
    await expect(mine.approve(d.id)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    const src = byStatus('draft');
    const saved = await mine.savePlan(d.id, { name: 'X', geo: src.geo, special_ad_answered: true, special_ad_categories: [], schedule: src.schedule, budget: src.budget, max_total_cents: 10000, creative: src.creative });
    expect(saved.name).toBe('X');
    await expect(mine.approve(d.id)).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
  });
  it('approve, create paused, go live need the right person, flag and typed ID', async () => {
    const c = make({ id: 'admin-9', name: 'Admin Nine' }, { live_allowed: true });
    const draft = byStatus('draft');
    const ap = await c.approve(draft.id);
    expect(ap).toMatchObject({ status: 'approved', approved_by: { id: 'admin-9' } });
    const paused = await c.createPaused(draft.id);
    expect(paused.status).toBe('created_paused');
    expect((await c.getPlan(draft.id))?.refs).toHaveLength(1);
    await expect(c.goLive(draft.id, 'wrong')).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' });
    const live = await c.goLive(draft.id, draft.id.slice(0, 8));
    expect(live).toMatchObject({ status: 'active', went_live_by: { id: 'admin-9' } });
  });
  it('the writer cannot put their own plan live, and live is refused while not allowed', async () => {
    const writer = make({ id: FIXTURE_OTHER.id, name: 'W' }, { live_allowed: true });
    await expect(writer.goLive('33333333-3333-4333-8333-333333333333', '33333333')).rejects.toMatchObject({ code: 'SELF_GO_LIVE' });
    const off = make({ id: 'admin-9', name: 'A' });
    await expect(off.goLive('33333333-3333-4333-8333-333333333333', '33333333')).rejects.toMatchObject({ code: 'LIVE_NOT_ALLOWED' });
  });
  it('kill pauses live plans, turns ads off and reports an account that needs sign-in', async () => {
    const c = make({ id: 'admin-9', name: 'A' });
    const r = await c.kill();
    expect(r.paused).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect((await c.flags()).ads_enabled).toBe(false);
    expect((await c.getPlan('44444444-4444-4444-8444-444444444444'))?.plan.status).toBe('paused');
    await expect(c.createPaused(byStatus('approved').id)).rejects.toMatchObject({ code: 'ADS_DISABLED' });
  });
  it('missing plan is null (Not found), read back after create is a match, reopen goes to draft', async () => {
    const c = make({ id: 'admin-9', name: 'A' });
    expect(await c.getPlan('nope')).toBeNull();
    const ready = byStatus('created_paused');
    expect((await c.getPlan(ready.id))?.readback?.[0].unexpected).toHaveLength(1); // seeded "wider" example
    expect((await c.readBack(ready.id))[0].match).toBe(true);
    const re = await c.reopen(ready.id);
    expect(re).toMatchObject({ status: 'draft', approved_by: null });
    await expect(c.savePlan(byStatus('active').id, { name: 'x' })).rejects.toBeInstanceOf(ApiError);
  });
  it('spend view adds up', async () => {
    const s = await make({ id: 'a', name: 'A' }).spend();
    expect(s.total_cents).toBe(4200);
    expect(s.plans[0].plan_id).toBe('44444444-4444-4444-8444-444444444444');
    expect(s.cap_cents).toBe(10000);
  });
});

describe('live client maps to /ads/v1', () => {
  it('sends the right method and path, and treats 404 as null', async () => {
    const calls: Array<[string, string, unknown]> = [];
    const request = (async (m: string, p: string, b?: unknown) => {
      calls.push([m, p, b]);
      if (p.endsWith('/missing')) throw new ApiError('nope', 404);
      return { data: [] };
    }) as never;
    const c = liveAdsClient({ request });
    await c.listPlans({ platform: 'meta_ads', status: '' });
    await c.approve('a b');
    await c.goLive('x', 'ABCD1234');
    await c.setAdsEnabled(true);
    await c.kill();
    expect(await c.getPlan('missing')).toBeNull();
    expect(calls.slice(0, 5)).toEqual([
      ['GET', '/ads/v1/plans?platform=meta_ads', undefined],
      ['POST', '/ads/v1/plans/a%20b/approve', {}],
      ['POST', '/ads/v1/plans/x/go-live', { confirm: 'ABCD1234' }],
      ['PUT', '/ads/v1/flags/ads_enabled', { value: true }],
      ['POST', '/ads/v1/kill', { confirm: true }],
    ]);
  });
});

describe('markup', () => {
  it('status chip says the state in words; bar is a progressbar with its number', () => {
    expect(renderToStaticMarkup(createElement(StatusChip, { status: 'created_paused' }))).toContain('Created, paused');
    const bar = renderToStaticMarkup(createElement(Bar, { pct: 42, level: 'ok' }));
    expect(bar).toContain('role="progressbar"');
    expect(bar).toContain('aria-valuenow="42"');
  });
});
