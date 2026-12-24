// Words and rules for the Ads pages. Pure, so they test in node. The server enforces every rule again; these only tell the person early.
import type { AdAccount, AdFlags, AdPlanRow, AdPlatform, PlanFilters, PlanStatus, ReadBackUnit } from '../../../lib/ads-api';
import { PLATFORMS } from '../../../lib/ads-api';
import { localProblems } from '../../../components/ads/geo/geoState';
import type { GeoTargeting } from '../../../components/ads/geo/types';

export const PLATFORM_NAME: Record<AdPlatform, string> = {
  meta_ads: 'Meta (Facebook, Instagram)', google_ads: 'Google', tiktok_ads: 'TikTok', x_ads: 'X', amazon_ads: 'Amazon',
};
export const PLATFORM_SHORT: Record<AdPlatform, string> = { meta_ads: 'Meta', google_ads: 'Google', tiktok_ads: 'TikTok', x_ads: 'X', amazon_ads: 'Amazon' };

export const STATUS_LABEL: Record<PlanStatus, string> = {
  draft: 'Draft', approved: 'Approved', created_paused: 'Created, paused', active: 'Live', paused: 'Paused', ended: 'Ended', failed: 'Failed',
};
/** Plain words for what each state means. */
export const STATUS_MEANS: Record<PlanStatus, string> = {
  draft: 'Being written. Nothing exists at the platform.',
  approved: 'Another person approved it. Still nothing at the platform.',
  created_paused: 'Created at the platform and PAUSED. It cannot spend.',
  active: 'Live. It can spend money.',
  paused: 'Paused. It cannot spend.',
  ended: 'Finished. It cannot be started again.',
  failed: 'Something went wrong. See the error and the log.',
};
export const STATUS_CLS: Record<PlanStatus, string> = {
  draft: 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
  approved: 'bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200',
  created_paused: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  active: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  paused: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  ended: 'bg-neutral-200 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100',
  failed: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200',
};
/** The happy path, in order, for the state timeline. */
export const FLOW: PlanStatus[] = ['draft', 'approved', 'created_paused', 'active'];
/** Where a step of FLOW stands for a plan in `status`. Paused and ended plans were created; a failed plan marks no step as current. */
export function flowState(status: PlanStatus, step: PlanStatus): 'done' | 'now' | 'todo' {
  if (status === step) return 'now';
  const at = status === 'paused' || status === 'ended' ? FLOW.indexOf('created_paused') : FLOW.indexOf(status);
  return at >= 0 && FLOW.indexOf(step) <= at ? 'done' : 'todo';
}
export const STATUSES = Object.keys(STATUS_LABEL) as PlanStatus[];

export const OBJECTIVES = [
  { value: 'traffic', label: 'Send people to our site' },
  { value: 'awareness', label: 'Be seen (reach)' },
  { value: 'engagement', label: 'Likes, comments and shares' },
  { value: 'video_views', label: 'Video views' },
] as const;

export const CATEGORY_LABEL: Record<string, string> = {
  housing: 'Housing', credit: 'Credit', employment: 'Employment', social_issues_elections_politics: 'Social issues, elections or politics',
};

/** $1,234.50 from whole cents. Drops ".00". */
export function money(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return '—';
  const d = cents / 100;
  const s = d.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(d) ? 0 : 2, maximumFractionDigits: 2 });
  return `$${s}`;
}
/** Whole dollars typed by a person ("12.5") to cents. Null when it is not a positive amount. */
export function parseDollars(text: string): number | null {
  const t = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const c = Math.round(Number(t) * 100);
  return c > 0 ? c : null;
}
export const dollarsText = (cents: number): string => (cents > 0 ? String(cents / 100) : '');

export function flightDays(s: AdPlanRow['schedule']): number {
  const ms = Date.parse(s.end_at) - Date.parse(s.start_at);
  return Number.isFinite(ms) ? Math.max(1, Math.ceil(ms / 86_400_000)) : 1;
}

/** shortcut: a conservative local estimate (a daily budget may overspend up to 2x on a day; each radius is its own ad set on Meta).
 *  The ads service returns the real number (adapter describeCost) in PlanDetail.cost; show that when it is there. */
export const DAILY_OVERSPEND = 2;
export function worstCaseCents(plan: Pick<AdPlanRow, 'budget' | 'schedule'>, fanOut = 1): number {
  const n = Math.max(1, fanOut);
  const base = plan.budget.kind === 'lifetime' ? plan.budget.amount_cents : plan.budget.amount_cents * flightDays(plan.schedule) * DAILY_OVERSPEND;
  return base * n;
}
/** Ad sets one send makes: one per include-radius on Meta, else 1. */
export const localFanOut = (plan: Pick<AdPlanRow, 'platform' | 'geo'>): number =>
  plan.platform === 'meta_ads' ? Math.max(1, plan.geo.rules.filter((r) => r.kind === 'radius' && r.mode === 'include').length) : 1;

/** "15 mi around Kalispell + Montana, not Flathead County" */
export function geoSummary(geo: GeoTargeting): string {
  const label = (r: GeoTargeting['rules'][number]) => (r.kind === 'postal_list' ? `${r.postal_list.codes.length} ZIP codes` : r.label);
  const inc = geo.rules.filter((r) => r.mode === 'include').map(label);
  const exc = geo.rules.filter((r) => r.mode === 'exclude').map(label);
  if (!inc.length && !exc.length) return 'No places yet';
  return `${inc.length ? inc.join(' + ') : 'No places included'}${exc.length ? `, not ${exc.join(', ')}` : ''}`;
}

export interface Problem { field: string; message: string }
/** What stops "Approve": the same checks as ads-core validatePlan, in plain words. */
export function planProblems(p: AdPlanRow): Problem[] {
  const out: Problem[] = [];
  const add = (field: string, message: string) => out.push({ field, message });
  if (!p.name.trim()) add('name', 'Give the plan a name.');
  if (!p.objective_type) add('objective', 'Choose what the ad is for.');
  if (!p.account_id) add('account', 'Choose an ad account.');
  if (!p.geo.rules.some((r) => r.mode === 'include')) add('geo', 'Add at least one place to show the ad.');
  for (const g of localProblems(p.geo)) add('geo', g.message);
  if (!p.special_ad_answered) add('special', 'Answer the special ad categories question (choose "None" if none apply).');
  const s = Date.parse(p.schedule.start_at), e = Date.parse(p.schedule.end_at);
  if (!Number.isFinite(s) || !Number.isFinite(e)) add('schedule', 'Pick a start and an end date.');
  else if (e <= s) add('schedule', 'The end must be after the start.');
  if (!(p.budget.amount_cents > 0)) add('budget', 'Enter a budget.');
  if (!(p.max_total_cents > 0)) add('max', 'Enter the most this plan may spend in total. There is no default.');
  else if (p.budget.amount_cents > 0 && worstCaseCents(p, localFanOut(p)) > p.max_total_cents) {
    add('max', `The worst case is ${money(worstCaseCents(p, localFanOut(p)))}, more than the total limit ${money(p.max_total_cents)}. Raise the limit or lower the budget.`);
  }
  if (!/^https:\/\//.test(p.creative.landing_url)) add('landing', 'The link people land on must start with https://');
  if (!p.creative.asset_variant_ids.length) add('creative', 'Add at least one picture or video.');
  return out;
}

export type ActionId = 'edit' | 'approve' | 'create' | 'go_live' | 'pause' | 'end' | 'reopen';
export interface ActionState { id: ActionId; label: string; allowed: boolean; reason?: string }
export interface Who { id: string; roles: string[] }
const isAdmin = (w: Who) => w.roles.includes('admin');
const isStaff = (w: Who) => isAdmin(w) || w.roles.includes('marketing_manager');

/** Buttons for a plan, by state and person. A disabled button always carries its reason (shown, not hidden). */
export function planActions(p: AdPlanRow, me: Who, flags: AdFlags | null, account: AdAccount | null): ActionState[] {
  const a: ActionState[] = [];
  const need = (ok: boolean, reason: string) => (ok ? {} : { allowed: false, reason });
  const staff = isStaff(me);
  const self = p.created_by.id === me.id;
  const off = flags && !flags.ads_enabled ? 'Ads are switched off (see the Ads switch).' : undefined;
  if (p.status === 'draft') {
    a.push({ id: 'edit', label: 'Edit', allowed: staff });
    const probs = planProblems(p);
    const why = !staff ? 'Staff only.' : self ? 'A different person must approve this plan.' : probs.length ? `Fix first: ${probs[0].message}` : undefined;
    a.push({ id: 'approve', label: 'Approve', allowed: !why, reason: why });
  }
  if (p.status === 'approved') {
    const why = !staff ? 'Staff only.' : off ?? (account?.status === 'needs_auth' ? 'The ad account needs sign-in again (Settings > Ads).' : undefined);
    a.push({ id: 'create', label: 'Create it paused', allowed: !why, reason: why });
  }
  if (p.status === 'created_paused' || p.status === 'paused') {
    const why = !isAdmin(me) ? 'Only an admin can put an ad live.'
      : self ? 'A different person from the one who wrote the plan must put it live.'
        : off ?? (flags && !flags.live_allowed ? 'Going live is not allowed yet (the owner has not switched it on).' : account?.status !== 'active' ? 'The ad account is not signed in (Settings > Ads).' : undefined);
    a.push({ id: 'go_live', label: 'Go live', allowed: !why, reason: why });
  }
  if (p.status === 'active') a.push({ id: 'pause', label: 'Pause', allowed: staff, ...need(staff, 'Staff only.') });
  if (['created_paused', 'paused', 'active'].includes(p.status)) a.push({ id: 'end', label: 'End', allowed: isAdmin(me), ...need(isAdmin(me), 'Only an admin can end a plan.') });
  if (['approved', 'created_paused', 'paused'].includes(p.status)) a.push({ id: 'reopen', label: 'Edit (back to draft)', allowed: staff, ...need(staff, 'Staff only.') });
  return a;
}

/** Typed confirmation for Go live: the short ID of the plan, any case. */
export const goLiveOk = (typed: string, planId: string): boolean => typed.trim().toLowerCase() === planId.replace(/-/g, '').slice(0, 8).toLowerCase();

/** "Created by A, approved by B, live by C" with who and when, for the detail header. */
export function whoLine(p: AdPlanRow): string[] {
  const d = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '');
  const out = [`Written by ${p.created_by.name} (${d(p.created_at)})`];
  if (p.approved_by) out.push(`Approved by ${p.approved_by.name} (${d(p.approved_at)})`);
  if (p.went_live_by) out.push(`Went live by ${p.went_live_by.name} (${d(p.went_live_at)})`);
  return out;
}

export const isPlatform = (v: string | null): v is AdPlatform => !!v && (PLATFORMS as readonly string[]).includes(v);
export const isStatus = (v: string | null): v is PlanStatus => !!v && v in STATUS_LABEL;

/** Filters from the URL, ignoring junk values. */
export function readFilters(p: { platform: string | null; status: string | null; objective: string | null }): PlanFilters {
  return {
    ...(isPlatform(p.platform) ? { platform: p.platform } : {}),
    ...(isStatus(p.status) ? { status: p.status } : {}),
    ...(p.objective ? { objective: p.objective } : {}),
  };
}
export function applyFilters(rows: AdPlanRow[], f: PlanFilters): AdPlanRow[] {
  return rows.filter((r) => (!f.platform || r.platform === f.platform) && (!f.status || r.status === f.status) && (!f.objective || r.objective_id === f.objective));
}

/** Spend as a share of a cap, 0 to 100. A cap of 0 or none with spend counts as full. */
export function spendPct(spent: number, cap: number | null | undefined): number {
  if (!cap || cap <= 0) return spent > 0 ? 100 : 0;
  return Math.min(100, Math.round((spent / cap) * 100));
}
export const spendLevel = (pct: number): 'ok' | 'warn' | 'full' => (pct >= 100 ? 'full' : pct >= 80 ? 'warn' : 'ok');

/** One unit of the read-back as plain lines. */
export function readBackLines(u: ReadBackUnit): string[] {
  if (u.match) return ['The platform holds exactly the places we approved.'];
  const out: string[] = [];
  if (u.unexpected.length) out.push(`WIDER than approved: the platform also holds ${u.unexpected.join(', ')}.`);
  if (u.missing.length) out.push(`Narrower than approved: the platform lacks ${u.missing.join(', ')}.`);
  if (u.presence_mismatch) out.push('Who counts as "in the area" differs from what we asked for.');
  if (u.special_ad_categories_mismatch) out.push('Special ad categories differ from the plan.');
  if (u.not_paused.length) out.push(`Not paused: ${u.not_paused.join(', ')}.`);
  return out;
}
/** A read-back is a problem when anything is wider or not paused. */
export const readBackWorst = (us: ReadBackUnit[]): 'ok' | 'narrow' | 'wide' =>
  us.some((u) => u.unexpected.length || u.not_paused.length) ? 'wide' : us.every((u) => u.match) ? 'ok' : 'narrow';

/** Steps of the editor, in URL order. */
export const STEPS = [
  { n: 1, title: 'What and creative' },
  { n: 2, title: 'Where' },
  { n: 3, title: 'When and money' },
  { n: 4, title: 'Review' },
] as const;
export const readStep = (v: string | null): number => (v && /^[1-4]$/.test(v) ? Number(v) : 1);

/** Who am I: the Entra object id when the token has it. The server decides for real. */
export function meFrom(account: { idTokenClaims?: Record<string, unknown>; localAccountId?: string; username?: string } | null | undefined, roles: string[]): Who {
  const oid = account?.idTokenClaims?.oid;
  return { id: typeof oid === 'string' ? oid : account?.localAccountId ?? account?.username ?? '', roles };
}
