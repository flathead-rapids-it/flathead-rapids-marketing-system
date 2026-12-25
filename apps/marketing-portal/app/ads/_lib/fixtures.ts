// FIXTURES ONLY. The Ads pages read these until the ads API plan routes are applied (lib/ads-api.ts ADS_LIVE).
// An in-memory store behind the same AdsClient shape, so the whole flow (draft, approve, create paused, go live, pause, kill) can be tried.
// Nothing here is real data and nothing leaves the browser. Reloading the page resets it.
import type {
  AdAccount, AdFlags, AdPlanRow, AdsClient, AuditEntry, PlanCost, PlanDetail, PlanFilters, PlanPatch, PlatformRef, ReadBackUnit, SpendView,
} from '../../../lib/ads-api';
import { accountProblem } from '../../../lib/ads-accounts';
import { ApiError } from '../../../lib/api';
import type { GeoTargeting } from '../../../components/ads/geo/types';
import { applyFilters, localFanOut, planProblems, worstCaseCents } from './plans';

export const FIXTURE_OTHER = { id: 'fixture-alex', name: 'Alex Rivera (fixture)' };
const OTHER2 = { id: 'fixture-sam', name: 'Sam Chen (fixture)' };

const rule = (id: string, mode: 'include' | 'exclude', label: string, body: object) => ({ id, mode, label, ...body }) as GeoTargeting['rules'][number];
const KAL = { kind: 'radius', radius: { lat: 48.192, lng: -114.3168, distance: 15, unit: 'mi' } };
const geoLocal = (): GeoTargeting => ({
  version: 1,
  audience_presence: 'people_in_area',
  rules: [rule('00000000-0000-4000-8000-0000000000a1', 'include', '15 mi around Kalispell', KAL), rule('00000000-0000-4000-8000-0000000000a2', 'exclude', 'Flathead County', { kind: 'region', region: { country: 'US', code: 'MT' } })],
});
const geoMt = (): GeoTargeting => ({ version: 1, audience_presence: 'people_in_or_interested', rules: [rule('00000000-0000-4000-8000-0000000000b1', 'include', 'Montana', { kind: 'region', region: { country: 'US', code: 'MT' } })] });

const iso = (d: string) => new Date(d).toISOString();
const base = (o: Partial<AdPlanRow> & Pick<AdPlanRow, 'id' | 'name' | 'status'>): AdPlanRow => ({
  platform: 'meta_ads', channels: ['facebook'], account_id: 'acct-meta-sbx', env: 'sandbox', objective_id: 'obj-spring', objective_name: 'Spring registration', master_creative_id: null,
  objective_type: 'traffic', geo: geoLocal(), special_ad_categories: [], special_ad_answered: true,
  schedule: { start_at: iso('2027-02-01T00:00:00Z'), end_at: iso('2027-02-08T00:00:00Z') }, budget: { kind: 'lifetime', amount_cents: 5000 }, max_total_cents: 10000, spent_cents: 0,
  creative: { asset_variant_ids: ['v-1'], caption: 'Sign up for spring soccer in the Flathead.', landing_url: 'https://flatheadrapids.com/register' },
  version: 1, created_by: FIXTURE_OTHER, created_at: iso('2026-12-20T10:00:00Z'), approved_by: null, approved_at: null, went_live_by: null, went_live_at: null,
  last_error: null, updated_at: iso('2026-12-20T10:00:00Z'), ...o,
});

export function fixturePlans(): AdPlanRow[] {
  return [
    base({ id: '11111111-1111-4111-8111-111111111111', name: 'Spring signup: Kalispell', status: 'draft' }),
    base({
      id: '22222222-2222-4222-8222-222222222222', name: 'Spring signup: all Montana', status: 'approved', geo: geoMt(), platform: 'google_ads', channels: ['demand_gen'], account_id: 'acct-google',
      approved_by: OTHER2, approved_at: iso('2026-12-21T09:00:00Z'), budget: { kind: 'daily', amount_cents: 1000 },
    }),
    base({
      id: '33333333-3333-4333-8333-333333333333', name: 'Tryouts: 15 mi around Kalispell', status: 'created_paused', approved_by: OTHER2, approved_at: iso('2026-12-21T09:00:00Z'),
      created_at: iso('2026-12-19T10:00:00Z'),
    }),
    base({
      id: '44444444-4444-4444-8444-444444444444', name: 'Summer camp early bird', status: 'active', geo: geoMt(), approved_by: OTHER2, approved_at: iso('2026-12-18T09:00:00Z'),
      went_live_by: FIXTURE_OTHER, went_live_at: iso('2026-12-18T12:00:00Z'), spent_cents: 4200, created_by: OTHER2, created_at: iso('2026-12-17T10:00:00Z'),
    }),
  ];
}

export function fixtureAccounts(): AdAccount[] {
  return [
    { id: 'acct-meta-sbx', platform: 'meta_ads', platform_account_id: 'act_SANDBOX', display_name: 'Meta test account', env: 'sandbox', status: 'active', credential: 'stored', daily_cap_cents: 2000, monthly_cap_cents: 10000 },
    { id: 'acct-google', platform: 'google_ads', platform_account_id: '000-000-0000', display_name: 'Google (not connected yet)', env: 'sandbox', status: 'needs_auth', credential: 'missing', daily_cap_cents: null, monthly_cap_cents: null },
  ];
}
export const fixtureFlags = (): AdFlags => ({ ads_enabled: true, live_allowed: false, spend_lock: false, test_run: true, monthly_cap_cents: 10000, platforms: { meta_ads: true, google_ads: false } });

/** What a read-back shows for the fixture plan: Meta also holds a place we did not ask for. */
function fixtureReadBack(p: AdPlanRow, wide: boolean, at: string): ReadBackUnit[] {
  return p.geo.rules.filter((r) => r.mode === 'include').map((r, i) => ({
    unit_key: `u${i}`, name: `${p.name} [${p.id.slice(0, 8)}] u${i}`, checked_at: at, match: !wide, missing: [], unexpected: wide ? ['include:Whitefish (not asked for)'] : [],
    presence_mismatch: false, special_ad_categories_mismatch: false, not_paused: [],
  }));
}

export interface FixtureOptions { me: { id: string; name: string }; now?: () => string; id?: () => string }

/** An isolated store. The page uses one per page load (fixtureClient below). Tests make their own. */
export function createFixtureClient(opt: FixtureOptions, seed?: { plans?: AdPlanRow[]; flags?: AdFlags; accounts?: AdAccount[] }): AdsClient {
  const now = opt.now ?? (() => new Date().toISOString());
  let n = 0;
  const newId = opt.id ?? (() => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`);
  const plans = new Map((seed?.plans ?? fixturePlans()).map((p) => [p.id, p]));
  const accounts = seed?.accounts ?? fixtureAccounts();
  let flags = seed?.flags ?? fixtureFlags();
  const audit = new Map<string, AuditEntry[]>();
  const refs = new Map<string, PlatformRef[]>();
  const readbacks = new Map<string, ReadBackUnit[]>();
  const me = opt.me;
  const log = (id: string, action: string, result = 'ok') => audit.set(id, [...(audit.get(id) ?? []), { id: newId(), at: now(), actor: me.name, action, phase: 'finished', result }]);
  const get = (id: string) => { const p = plans.get(id); if (!p) throw new ApiError('Plan not found', 404, 'NOT_FOUND'); return p; };
  const put = (p: AdPlanRow, patch: Partial<AdPlanRow>): AdPlanRow => { const next = { ...p, ...patch, updated_at: now() }; plans.set(p.id, next); return next; };
  const refuse = (m: string, code: string) => { throw new ApiError(m, 409, code); };

  // Seeded plans that already exist "at the platform" get refs and a log.
  for (const p of plans.values()) {
    if (['created_paused', 'active', 'paused'].includes(p.status)) {
      refs.set(p.id, [{ id: `ref-${p.id.slice(0, 4)}`, ref_type: 'campaign', platform_id: `1200${p.id.slice(0, 4)}`, unit_key: 'u0', name: `${p.name} [${p.id.slice(0, 8)}]`, state: p.status === 'active' ? 'active' : 'paused' }]);
      audit.set(p.id, [{ id: `a-${p.id.slice(0, 4)}`, at: p.created_at, actor: p.created_by.name, action: 'create_draft', phase: 'finished', result: 'ok' }]);
      readbacks.set(p.id, fixtureReadBack(p, p.status === 'created_paused', p.updated_at));
    }
  }

  const cost = (p: AdPlanRow): PlanCost => ({ worst_case_total_cents: worstCaseCents(p, localFanOut(p)), fan_out_count: localFanOut(p), warnings: [] });
  return {
    async listPlans(f?: PlanFilters) { return applyFilters([...plans.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at)), f ?? {}); },
    async getPlan(id): Promise<PlanDetail | null> {
      const p = plans.get(id);
      if (!p) return null;
      return { plan: p, refs: refs.get(id) ?? [], audit: audit.get(id) ?? [], readback: readbacks.get(id) ?? null, cost: cost(p) };
    },
    async createDraft() {
      const id = newId();
      const t = now();
      const acct = accounts[0];
      const p: AdPlanRow = {
        id, name: '', platform: acct.platform, channels: [], account_id: acct.id, env: acct.env, status: 'draft', objective_id: null, objective_name: null, master_creative_id: null, objective_type: 'traffic',
        geo: { version: 1, rules: [], audience_presence: 'people_in_area' }, special_ad_categories: [], special_ad_answered: false,
        schedule: { start_at: '', end_at: '' }, budget: { kind: 'lifetime', amount_cents: 0 }, max_total_cents: 0, spent_cents: 0,
        creative: { asset_variant_ids: [], caption: '', landing_url: '' }, version: 1, created_by: me, created_at: t, approved_by: null, approved_at: null,
        went_live_by: null, went_live_at: null, last_error: null, updated_at: t,
      };
      plans.set(id, p);
      log(id, 'create_draft');
      return p;
    },
    async savePlan(id, patch: PlanPatch) {
      const p = get(id);
      if (p.status !== 'draft') refuse('Only a draft can be edited. Use "Edit (back to draft)" first.', 'NOT_DRAFT');
      const acct = patch.account_id ? accounts.find((a) => a.id === patch.account_id) : null;
      const next = put(p, { ...patch, ...(acct ? { platform: acct.platform, env: acct.env } : {}), version: p.version + 1 });
      log(id, 'save');
      return next;
    },
    async approve(id) {
      const p = get(id);
      if (p.status !== 'draft') refuse('Only a draft can be approved.', 'BAD_STATE');
      if (p.created_by.id === me.id) refuse('A different person must approve this plan.', 'SELF_APPROVAL');
      const probs = planProblems(p);
      if (probs.length) refuse(probs[0].message, 'INVALID_PLAN');
      log(id, 'approve');
      return put(p, { status: 'approved', approved_by: me, approved_at: now() });
    },
    async createPaused(id) {
      const p = get(id);
      if (p.status !== 'approved') refuse('Only an approved plan can be created.', 'BAD_STATE');
      if (!flags.ads_enabled) refuse('Ads are switched off.', 'ADS_DISABLED');
      refs.set(id, [{ id: newId(), ref_type: 'campaign', platform_id: `1200${id.slice(0, 4)}`, unit_key: 'u0', name: `${p.name} [${id.slice(0, 8)}]`, state: 'paused' }]);
      readbacks.set(id, fixtureReadBack(p, false, now()));
      log(id, 'create_paused');
      return put(p, { status: 'created_paused' });
    },
    async goLive(id, confirm) {
      const p = get(id);
      if (!['created_paused', 'paused'].includes(p.status)) refuse('Only a paused plan can go live.', 'BAD_STATE');
      if (p.created_by.id === me.id) refuse('A different person from the plan writer must put it live.', 'SELF_GO_LIVE');
      if (!flags.ads_enabled || !flags.live_allowed) refuse('Going live is not allowed yet.', 'LIVE_NOT_ALLOWED');
      if (confirm.trim().toLowerCase() !== id.replace(/-/g, '').slice(0, 8)) refuse('The typed ID does not match.', 'CONFIRM_MISMATCH');
      log(id, 'go_live');
      return put(p, { status: 'active', went_live_by: me, went_live_at: now() });
    },
    async pause(id) { const p = get(id); log(id, 'pause'); return put(p, { status: 'paused' }); },
    async end(id) { const p = get(id); log(id, 'end'); return put(p, { status: 'ended' }); },
    async reopen(id) {
      const p = get(id);
      log(id, 'reopen');
      readbacks.delete(id);
      return put(p, { status: 'draft', approved_by: null, approved_at: null, went_live_by: null, went_live_at: null, version: p.version + 1 });
    },
    async readBack(id) {
      const p = get(id);
      const u = fixtureReadBack(p, false, now());
      readbacks.set(id, u);
      log(id, 'readback');
      return u;
    },
    async accounts() { return [...accounts]; },
    async createAccount(input) {
      const bad = accountProblem(input);
      if (bad) throw new ApiError(bad, 400, 'BAD_REQUEST');
      if (accounts.some((a) => a.platform === input.platform && a.platform_account_id === input.platform_account_id.trim())) throw new ApiError('This account is already added', 409, 'DUPLICATE');
      const a: AdAccount = { id: newId(), platform: input.platform, platform_account_id: input.platform_account_id.trim(), display_name: input.display_name.trim(), env: input.env, status: 'needs_auth', credential: input.credential_ref ? 'stored' : 'missing', daily_cap_cents: input.daily_cap_cents, monthly_cap_cents: input.monthly_cap_cents };
      accounts.push(a); // sample mode: in memory only, nothing is sent anywhere
      return a;
    },
    async updateAccount(id, patch) {
      const i = accounts.findIndex((a) => a.id === id);
      if (i < 0) throw new ApiError('Account not found', 404, 'NOT_FOUND');
      if (patch.status === 'disabled' && [...plans.values()].some((p) => p.account_id === id && ['active', 'live_requested'].includes(p.status))) throw new ApiError('This account has a plan that is live. Stop it first.', 409, 'LIVE_PLAN');
      accounts[i] = { ...accounts[i], ...patch };
      return accounts[i];
    },
    async flags() { return flags; },
    async setAdsEnabled(on) { flags = { ...flags, ads_enabled: on }; return flags; },
    async kill() {
      flags = { ...flags, ads_enabled: false };
      let paused = 0;
      for (const p of plans.values()) if (p.status === 'active') { put(p, { status: 'paused' }); log(p.id, 'kill_pause'); paused++; }
      return { paused, failed: accounts.filter((a) => a.status === 'needs_auth').map((a) => ({ account_id: a.id, reason: 'Needs sign-in. Pause it in the platform itself.' })) };
    },
    async spend(): Promise<SpendView> {
      const ps = [...plans.values()].filter((p) => p.spent_cents > 0);
      return {
        month: now().slice(0, 7), total_cents: ps.reduce((s, p) => s + p.spent_cents, 0), cap_cents: flags.monthly_cap_cents,
        accounts: accounts.map((a) => ({ account_id: a.id, name: a.display_name, cents: ps.filter((p) => p.account_id === a.id).reduce((s, p) => s + p.spent_cents, 0), cap_cents: a.monthly_cap_cents })),
        plans: ps.map((p) => ({ plan_id: p.id, name: p.name, cents: p.spent_cents, max_total_cents: p.max_total_cents })),
      };
    },
  };
}
