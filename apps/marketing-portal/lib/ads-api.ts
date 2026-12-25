// Ads (paid, geo-targeted) client: types, the API calls to /ads/v1 and the one fixtures switch. Pure, so it tests in node.
// The ads service (services/13-ads-manager) has geo routes only so far. The plan, account, flag, spend and kill routes below are the CONTRACT
// this client expects; until they are applied the pages read fixtures (app/ads/_lib/fixtures.ts). See .review/ads-C2-handover.md.

import type { Api } from './api';
import type { GeoTargeting } from '../components/ads/geo/types';

const P = '/ads/v1';
const enc = encodeURIComponent;

/** THE switch. Fixtures unless the build sets NEXT_PUBLIC_ADS_API=live (inlined by Next at build time). */
export const ADS_LIVE = process.env.NEXT_PUBLIC_ADS_API === 'live';

export const PLATFORMS = ['meta_ads', 'google_ads', 'tiktok_ads', 'x_ads', 'amazon_ads'] as const;
export type AdPlatform = (typeof PLATFORMS)[number];
export type PlanStatus = 'draft' | 'approved' | 'created_paused' | 'active' | 'paused' | 'ended' | 'failed';
export type AdEnv = 'sandbox' | 'production';
export const SPECIAL_CATEGORIES = ['housing', 'credit', 'employment', 'social_issues_elections_politics'] as const;
export type SpecialCategory = (typeof SPECIAL_CATEGORIES)[number];

export interface Person { id: string; name: string }

export interface AdPlanRow {
  id: string;
  name: string;
  platform: AdPlatform;
  channels: string[];
  account_id: string;
  env: AdEnv;
  status: PlanStatus;
  objective_id: string | null;
  objective_name: string | null;
  /** The master creative (Asset Studio) this plan uses. null = none chosen yet. */
  master_creative_id: string | null;
  /** Platform objective, e.g. traffic, awareness. */
  objective_type: string;
  geo: GeoTargeting;
  special_ad_categories: SpecialCategory[];
  /** False until a person has answered the question (an empty list is a real answer: "none"). */
  special_ad_answered: boolean;
  schedule: { start_at: string; end_at: string };
  budget: { kind: 'daily' | 'lifetime'; amount_cents: number };
  /** Hard ceiling for the whole flight. 0 = not set yet (a draft). */
  max_total_cents: number;
  spent_cents: number;
  creative: { asset_variant_ids: string[]; caption: string; landing_url: string };
  version: number;
  created_by: Person;
  created_at: string;
  approved_by: Person | null;
  approved_at: string | null;
  went_live_by: Person | null;
  went_live_at: string | null;
  last_error: string | null;
  updated_at: string;
}

/** What the editor may change. */
export type PlanPatch = Partial<Pick<AdPlanRow, 'name' | 'platform' | 'channels' | 'account_id' | 'objective_id' | 'master_creative_id' | 'objective_type' | 'geo' | 'special_ad_categories' | 'special_ad_answered' | 'schedule' | 'budget' | 'max_total_cents' | 'creative'>>;

export interface PlatformRef { id: string; ref_type: string; platform_id: string; unit_key: string | null; name: string | null; state: string }
export interface AuditEntry { id: string; at: string; actor: string; action: string; phase: string; result: string | null }
/** One platform unit read back from the platform and compared with what was approved (ads-core compareStored). */
export interface ReadBackUnit {
  unit_key: string;
  name: string;
  checked_at: string;
  match: boolean;
  /** Places we asked for that the platform does not hold. */
  missing: string[];
  /** Places the platform holds that we did not ask for (the audience is wider). */
  unexpected: string[];
  presence_mismatch: boolean;
  special_ad_categories_mismatch: boolean;
  not_paused: string[];
}
export interface PlanCost { worst_case_total_cents: number; fan_out_count: number; warnings: string[] }
export interface PlanDetail { plan: AdPlanRow; refs: PlatformRef[]; audit: AuditEntry[]; readback: ReadBackUnit[] | null; cost: PlanCost | null }

/** What the Add account form sends. credential_ref is the NAME of a stored secret (Settings > Credentials), never a value. */
export interface NewAccountInput {
  platform: AdPlatform;
  platform_account_id: string;
  env: AdEnv;
  display_name: string;
  credential_ref: string | null;
  daily_cap_cents: number | null;
  monthly_cap_cents: number | null;
  currency?: string;
  timezone?: string;
}
/** The only changes the server allows. Disabling is one way: nothing here makes an account active. */
export type AccountPatch = Partial<{ display_name: string; daily_cap_cents: number | null; monthly_cap_cents: number | null; status: 'disabled' }>;

export interface AdAccount {
  id: string;
  platform: AdPlatform;
  platform_account_id: string;
  display_name: string;
  env: AdEnv;
  /** needs_auth: the sign-in to the platform ended. It also blocks the kill switch for that account. */
  status: 'active' | 'needs_auth' | 'disabled';
  /** Whether a credential is stored. Never the value. */
  credential: 'stored' | 'missing';
  daily_cap_cents: number | null;
  monthly_cap_cents: number | null;
}
export interface AdFlags {
  ads_enabled: boolean;
  live_allowed: boolean;
  spend_lock: boolean;
  test_run: boolean;
  monthly_cap_cents: number;
  /** enabled:<platform> */
  platforms: Partial<Record<AdPlatform, boolean>>;
}
export interface SpendView {
  month: string;
  total_cents: number;
  /** Global monthly cap. 0 = nothing may be spent. */
  cap_cents: number;
  accounts: Array<{ account_id: string; name: string; cents: number; cap_cents: number | null }>;
  plans: Array<{ plan_id: string; name: string; cents: number; max_total_cents: number }>;
}
export interface KillResult { paused: number; failed: Array<{ account_id: string; reason: string }> }

export interface PlanFilters { platform?: string; status?: string; objective?: string }

/** One shape for the live API and the fixtures. */
export interface AdsClient {
  listPlans(f?: PlanFilters): Promise<AdPlanRow[]>;
  getPlan(id: string): Promise<PlanDetail | null>;
  createDraft(): Promise<AdPlanRow>;
  savePlan(id: string, patch: PlanPatch): Promise<AdPlanRow>;
  approve(id: string): Promise<AdPlanRow>;
  createPaused(id: string): Promise<AdPlanRow>;
  goLive(id: string, confirmShortId: string): Promise<AdPlanRow>;
  pause(id: string): Promise<AdPlanRow>;
  end(id: string): Promise<AdPlanRow>;
  reopen(id: string): Promise<AdPlanRow>;
  readBack(id: string): Promise<ReadBackUnit[]>;
  accounts(): Promise<AdAccount[]>;
  /** Admin only. The new row is needs_auth; nothing is switched on. */
  createAccount(input: NewAccountInput): Promise<AdAccount>;
  updateAccount(id: string, patch: AccountPatch): Promise<AdAccount>;
  flags(): Promise<AdFlags>;
  setAdsEnabled(on: boolean): Promise<AdFlags>;
  kill(): Promise<KillResult>;
  spend(): Promise<SpendView>;
}

/** 404 on a plan means "not found" (a clear screen), anything else is an error. */
const notFound = (e: unknown) => (e as { status?: number } | null)?.status === 404;

export function liveAdsClient(api: Pick<Api, 'request'>): AdsClient {
  const r = api.request;
  const plan = (id: string, tail = '') => `${P}/plans/${enc(id)}${tail}`;
  const q = (f?: PlanFilters) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f ?? {})) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : '';
  };
  return {
    listPlans: async (f) => (await r<{ data: AdPlanRow[] }>('GET', `${P}/plans${q(f)}`)).data,
    getPlan: async (id) => {
      try { return (await r<{ data: PlanDetail }>('GET', plan(id))).data; } catch (e) { if (notFound(e)) return null; throw e; }
    },
    createDraft: async () => (await r<{ data: AdPlanRow }>('POST', `${P}/plans`, {})).data,
    savePlan: async (id, patch) => (await r<{ data: AdPlanRow }>('PATCH', plan(id), patch)).data,
    approve: async (id) => (await r<{ data: AdPlanRow }>('POST', plan(id, '/approve'), {})).data,
    createPaused: async (id) => (await r<{ data: AdPlanRow }>('POST', plan(id, '/create'), {})).data,
    goLive: async (id, confirm) => (await r<{ data: AdPlanRow }>('POST', plan(id, '/go-live'), { confirm })).data,
    pause: async (id) => (await r<{ data: AdPlanRow }>('POST', plan(id, '/pause'), {})).data,
    end: async (id) => (await r<{ data: AdPlanRow }>('POST', plan(id, '/end'), {})).data,
    reopen: async (id) => (await r<{ data: AdPlanRow }>('POST', plan(id, '/reopen'), {})).data,
    readBack: async (id) => (await r<{ data: ReadBackUnit[] }>('POST', plan(id, '/readback'), {})).data,
    accounts: async () => (await r<{ data: AdAccount[] }>('GET', `${P}/accounts`)).data,
    createAccount: async (input) => (await r<{ data: AdAccount }>('POST', `${P}/accounts`, input)).data,
    updateAccount: async (id, patch) => (await r<{ data: AdAccount }>('PATCH', `${P}/accounts/${enc(id)}`, patch)).data,
    flags: async () => (await r<{ data: AdFlags }>('GET', `${P}/flags`)).data,
    setAdsEnabled: async (on) => (await r<{ data: AdFlags }>('PUT', `${P}/flags/ads_enabled`, { value: on })).data,
    kill: async () => (await r<{ data: KillResult }>('POST', `${P}/kill`, { confirm: true })).data,
    spend: async () => (await r<{ data: SpendView }>('GET', `${P}/spend`)).data,
  };
}
