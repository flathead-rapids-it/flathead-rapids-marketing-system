// Plan rows as the portal reads them (apps/marketing-portal/lib/ads-api.ts: AdPlanRow, PlanDetail), and the patch the editor may send.
// No secret is ever selected here: accounts show only whether a credential_ref exists.
import { AD_PLATFORMS, SPECIAL_AD_CATEGORIES, type AdPlan } from '@frys/ads-core';
import type { Q } from '../core/repo.js';
import { HttpError, NIL_UUID, UUID_RE, namesFor, person } from './common.js';

/** The database has more states than the portal shows. Several of them read as one portal state. */
const PORTAL_STATUS: Record<string, string> = {
  draft: 'draft', pending_approval: 'draft', approved: 'approved', creating: 'approved', created_paused: 'created_paused', live_requested: 'created_paused',
  live: 'active', paused: 'paused', killed: 'paused', ended: 'ended', failed: 'failed', failed_audit: 'failed',
};
const DB_STATUSES_FOR: Record<string, string[]> = {};
for (const [db, portal] of Object.entries(PORTAL_STATUS)) (DB_STATUSES_FOR[portal] ??= []).push(db);
export const dbStatusesFor = (portal: string): string[] | null => DB_STATUSES_FOR[portal] ?? null;

const json = <T>(v: unknown, fallback: T): T => (v === null || v === undefined ? fallback : typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

/**
 * shortcut: "special ad categories answered" has no column (an empty list is a real answer, so the list alone cannot say).
 * It lives in creative.special_ad_answered, which changes the plan hash like any other edit. Move it to a column when the
 * next migration is written, then drop the strip below.
 */
export const answeredOf = (creative: any): boolean => creative?.special_ad_answered === true;

export const PLAN_SQL = `SELECT p.*, a.env AS account_env, a.platform_account_id AS account_platform_id,
  COALESCE((SELECT SUM(s.cents) FROM ad_spend s WHERE s.plan_id = p.id AND s.kind IN ('reserve', 'settle')), 0)::text AS spent
  FROM ad_plans p LEFT JOIN ad_accounts a ON a.id = p.account_id`;

export async function presentPlans(q: Q, rows: any[]): Promise<any[]> {
  const names = await namesFor(q, rows.flatMap((r) => [r.created_by, r.approved_by, r.went_live_by]));
  return rows.map((r) => {
    const c = json<any>(r.creative, {});
    return {
      id: r.id, name: r.name, platform: r.platform, channels: json(r.channels, []),
      account_id: r.account_id === NIL_UUID ? '' : r.account_id, env: r.account_env ?? 'sandbox',
      status: PORTAL_STATUS[r.status] ?? 'failed', db_status: r.status,
      objective_id: r.objective_id ?? null, master_creative_id: r.master_creative_id ?? null, objective_name: null, objective_type: r.objective_type,
      geo: json(r.geo, {}), special_ad_categories: json(r.special_ad_categories, []), special_ad_answered: answeredOf(c),
      schedule: json(r.schedule, { start_at: '', end_at: '' }), budget: json(r.budget, { kind: 'lifetime', amount_cents: 0 }),
      max_total_cents: Number(r.max_total_cents), spent_cents: Number(r.spent ?? 0),
      creative: { asset_variant_ids: c.asset_variant_ids ?? [], caption: c.caption ?? '', landing_url: c.landing_url ?? '' },
      version: Number(r.version), created_by: person(r.created_by, names), created_at: r.created_at,
      approved_by: person(r.approved_by, names), approved_at: r.approved_at ?? null,
      went_live_by: person(r.went_live_by, names), went_live_at: r.went_live_at ?? null,
      last_error: r.last_error ?? null, updated_at: r.updated_at,
    };
  });
}

export async function fetchPlan(q: Q, id: string): Promise<any | null> {
  return (await q.query(`${PLAN_SQL} WHERE p.id = $1`, [id])).rows[0] ?? null;
}

/** The AdPlan the neutral validator reads, from a row fetched with PLAN_SQL. Not the executor's loadPlan: a draft may have no account yet. */
export function planFromRow(r: any): AdPlan {
  const c = json<any>(r.creative, {});
  const { special_ad_answered: _a, ...creative } = c;
  return {
    id: r.id, version: Number(r.version), platform: r.platform, channels: json(r.channels, []),
    account: { platform_account_id: r.account_platform_id ?? '', env: r.account_env ?? 'sandbox' },
    name: r.name, objective_type: r.objective_type, geo: json(r.geo, undefined as never),
    special_ad_categories: json(r.special_ad_categories, undefined as never),
    schedule: json(r.schedule, undefined as never), budget: json(r.budget, undefined as never),
    max_total_cents: Number(r.max_total_cents), creative: { asset_variant_ids: [], caption: '', landing_url: '', ...creative },
  };
}

// ---- the patch -------------------------------------------------------------

const bad = (m: string) => new HttpError(400, 'BAD_REQUEST', m);
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number, what: string): string => {
  if (typeof v !== 'string' || v.length > max) throw bad(`${what} must be text up to ${max} characters`);
  return v;
};
const cents = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw bad(`${what} must be a whole number of cents, 0 or more`);
  return v;
};

export interface Patch {
  name?: string; platform?: string; channels?: string[]; account_id?: string; objective_id?: string | null; master_creative_id?: string | null; objective_type?: string;
  geo?: unknown; special_ad_categories?: string[]; special_ad_answered?: boolean;
  schedule?: { start_at: string; end_at: string }; budget?: { kind: 'daily' | 'lifetime'; amount_cents: number };
  max_total_cents?: number; creative?: { asset_variant_ids: string[]; caption: string; landing_url: string };
}

/** Checks types and sizes only (the plan's meaning is checked by validatePlan when someone approves). Unknown keys are refused. */
export function parsePatch(body: unknown): Patch {
  if (!isObj(body)) throw bad('Send a JSON object');
  const allowed = ['name', 'platform', 'channels', 'account_id', 'objective_id', 'master_creative_id', 'objective_type', 'geo', 'special_ad_categories', 'special_ad_answered', 'schedule', 'budget', 'max_total_cents', 'creative'];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw bad(`${k} cannot be changed here`);
  const p: Patch = {};
  if ('name' in body) p.name = str(body.name, 200, 'name');
  if ('platform' in body) {
    if (!(AD_PLATFORMS as readonly string[]).includes(body.platform)) throw bad('unknown platform');
    p.platform = body.platform;
  }
  if ('channels' in body) {
    if (!Array.isArray(body.channels) || body.channels.length > 10) throw bad('channels must be a short list');
    p.channels = body.channels.map((c: unknown) => str(c, 40, 'a channel'));
  }
  if ('account_id' in body) {
    if (typeof body.account_id !== 'string' || !UUID_RE.test(body.account_id)) throw bad('account_id must be an account id');
    p.account_id = body.account_id.toLowerCase();
  }
  if ('objective_id' in body) {
    if (body.objective_id !== null && (typeof body.objective_id !== 'string' || !UUID_RE.test(body.objective_id))) throw bad('objective_id must be an id or null');
    p.objective_id = body.objective_id;
  }
  if ('master_creative_id' in body) {
    if (body.master_creative_id !== null && (typeof body.master_creative_id !== 'string' || !UUID_RE.test(body.master_creative_id))) throw bad('master_creative_id must be an id or null');
    p.master_creative_id = body.master_creative_id === null ? null : body.master_creative_id.toLowerCase();
  }
  if ('objective_type' in body) p.objective_type = str(body.objective_type, 60, 'objective_type');
  if ('geo' in body) {
    if (!isObj(body.geo) || body.geo.version !== 1 || !Array.isArray(body.geo.rules) || body.geo.rules.length > 200) throw bad('geo must be a version 1 geo with a list of rules');
    p.geo = body.geo;
  }
  if ('special_ad_categories' in body) {
    const l = body.special_ad_categories;
    if (!Array.isArray(l) || l.some((c: unknown) => !(SPECIAL_AD_CATEGORIES as readonly string[]).includes(c as string))) throw bad('special_ad_categories must be a list of known categories');
    p.special_ad_categories = l;
  }
  if ('special_ad_answered' in body) {
    if (typeof body.special_ad_answered !== 'boolean') throw bad('special_ad_answered must be true or false');
    p.special_ad_answered = body.special_ad_answered;
  }
  if ('schedule' in body) {
    const s = body.schedule;
    if (!isObj(s)) throw bad('schedule needs start_at and end_at');
    p.schedule = { start_at: str(s.start_at, 40, 'start_at'), end_at: str(s.end_at, 40, 'end_at') };
  }
  if ('budget' in body) {
    const b = body.budget;
    if (!isObj(b) || (b.kind !== 'daily' && b.kind !== 'lifetime')) throw bad('budget needs a kind (daily or lifetime) and amount_cents');
    p.budget = { kind: b.kind, amount_cents: cents(b.amount_cents, 'amount_cents') };
  }
  if ('max_total_cents' in body) p.max_total_cents = cents(body.max_total_cents, 'max_total_cents');
  if ('creative' in body) {
    const c = body.creative;
    if (!isObj(c) || !Array.isArray(c.asset_variant_ids) || c.asset_variant_ids.length > 50) throw bad('creative needs asset_variant_ids, caption and landing_url');
    p.creative = { asset_variant_ids: c.asset_variant_ids.map((v: unknown) => str(v, 80, 'a variant id')), caption: str(c.caption ?? '', 2000, 'caption'), landing_url: str(c.landing_url ?? '', 2000, 'landing_url') };
  }
  return p;
}
