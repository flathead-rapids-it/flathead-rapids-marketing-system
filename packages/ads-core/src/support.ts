/**
 * Shared engines adapters call from supports(), validate(), describeCost(),
 * create() and the executor calls to gate and verify. Keeping them here means
 * a B slice declares capabilities and does not re-implement the rules.
 */
import type {
  AdapterCapabilities, CostEstimate, CostUnit, CreatedAd, ResolvedGeo, ResolvedRule, RuleSupport, StoredGeo, SupportReport, ValidationIssue, ValidationReport,
} from './adapter.js';
import { AdsError } from './errors.js';
import { canonicalJson, geoHash, GeoRule, radiusMi, sha256 } from './geo.js';
import { AdPlan, flightDays, validatePlan } from './plan.js';

// ---------------------------------------------------------------- fan-out

export interface FanOutUnit { unit_key: string; rules: GeoRule[] }

/**
 * Split the plan's rules into platform units.
 * No fan-out: one unit 'u0' with everything.
 * fan_out_per_rule (Meta radius): one unit per INCLUDE radius rule ('r1', 'r2', ...),
 * plus one unit 'u0' for the other includes if any. Every exclude goes into every unit.
 */
export function planFanOut(plan: AdPlan, caps: AdapterCapabilities): FanOutUnit[] {
  const rules = plan.geo.rules;
  if (!caps.radius.fan_out_per_rule) return [{ unit_key: 'u0', rules }];
  const radii = rules.filter((r) => r.kind === 'radius' && r.mode === 'include');
  if (radii.length <= 1) return [{ unit_key: 'u0', rules }];
  const excludes = rules.filter((r) => r.mode === 'exclude');
  const others = rules.filter((r) => r.mode === 'include' && r.kind !== 'radius');
  const units: FanOutUnit[] = radii.map((r, i) => ({ unit_key: `r${i + 1}`, rules: [r, ...excludes] }));
  if (others.length) units.unshift({ unit_key: 'u0', rules: [...others, ...excludes] });
  return units;
}

// ---------------------------------------------------------------- supports()

/** Generic supports(): everything derives from capabilities. */
export function evaluateSupport(plan: AdPlan, caps: AdapterCapabilities, channels: readonly string[]): SupportReport {
  const rules: RuleSupport[] = plan.geo.rules.map((r) => {
    const k = caps.geo[r.kind];
    const f = r.mode === 'include' ? k.include : k.exclude;
    let fidelity = f;
    let reason = k.reason;
    if (fidelity !== 'unsupported') {
      if (r.kind === 'radius') {
        const mi = radiusMi(r.radius);
        if (mi < caps.radius.min_mi || mi > caps.radius.max_mi) { fidelity = 'unsupported'; reason = `radius must be ${caps.radius.min_mi} to ${caps.radius.max_mi} mi on this platform`; }
      }
      if (r.kind === 'postal_list' && r.postal_list.codes.length > caps.max_postal_codes_per_rule) {
        fidelity = 'unsupported'; reason = `at most ${caps.max_postal_codes_per_rule} postal codes per list on this platform`;
      }
    }
    if (fidelity === 'unsupported' && !reason) reason = `${r.kind} ${r.mode} is not supported`;
    return { rule_id: r.id, kind: r.kind, mode: r.mode, fidelity, ...(reason ? { reason } : {}) };
  });
  const plan_issues: Array<{ code: string; message: string }> = [];
  if (plan.geo.rules.length > caps.max_rules) plan_issues.push({ code: 'too_many_rules', message: `at most ${caps.max_rules} rules on this platform` });
  const bad = plan.channels.filter((c) => !channels.includes(c));
  if (bad.length) plan_issues.push({ code: 'bad_channel', message: `unsupported channel: ${bad.join(', ')}` });
  if (caps.placements && plan.placements) {
    const badP = plan.placements.filter((p) => !caps.placements!.includes(p));
    if (badP.length) plan_issues.push({ code: 'bad_placement', message: `unsupported placement: ${badP.join(', ')}` });
  }
  const fan = planFanOut(plan, caps).length;
  if (fan > caps.max_fan_out) plan_issues.push({ code: 'fan_out_too_large', message: `this plan needs ${fan} platform objects; the limit is ${caps.max_fan_out}` });
  if (caps.min_budget_cents !== undefined) {
    const per = Math.floor(plan.budget.amount_cents / fan);
    if (per < caps.min_budget_cents) plan_issues.push({ code: 'below_min_budget', message: `budget per object (${per} cents) is below the platform minimum (${caps.min_budget_cents})` });
  }
  const ap = caps.audience_presence[plan.geo.audience_presence];
  const audience_presence = { fidelity: ap.fidelity, ...(ap.reason ? { reason: ap.reason } : {}) };
  const hasLang = (plan.geo.languages?.length ?? 0) > 0;
  const languages = hasLang ? { fidelity: caps.languages.fidelity, ...(caps.languages.reason ? { reason: caps.languages.reason } : {}) } : undefined;
  const fidelities = [...rules.map((r) => r.fidelity), audience_presence.fidelity, ...(languages ? [languages.fidelity] : [])];
  return {
    rules, audience_presence, ...(languages ? { languages } : {}), plan_issues, fan_out_count: fan,
    unsupported: fidelities.includes('unsupported') || plan_issues.length > 0,
    needs_ack: fidelities.includes('approximated'),
  };
}

// ---------------------------------------------------------------- resolution gate

/** Hash over what a person approves: the neutral geo plus every resolved place and fidelity. */
export function resolutionHash(r: Pick<ResolvedGeo, 'platform' | 'geo_hash' | 'rules' | 'audience_presence' | 'languages'>): string {
  const rules = [...r.rules].sort((a, b) => (a.rule_id < b.rule_id ? -1 : 1)).map((x) => ({
    rule_id: x.rule_id, mode: x.mode, kind: x.kind, fidelity: x.fidelity,
    places: [...x.places].sort((a, b) => (a.platform_id < b.platform_id ? -1 : 1)).map((p) => [p.platform_id, p.platform_type, p.platform_label]),
  }));
  return sha256(canonicalJson({ platform: r.platform, geo_hash: r.geo_hash, rules, audience_presence: r.audience_presence, languages: r.languages }));
}

/** Convenience for adapters (and the fake): fill resolution_hash. */
export function finishResolved(r: Omit<ResolvedGeo, 'resolution_hash'>): ResolvedGeo {
  return { ...r, resolution_hash: resolutionHash(r) };
}

/**
 * Local create-time refusals, shared. Every adapter calls this first in create()
 * (and replaceGeo()); the contract kit checks it. Returns the support report for reuse.
 * Refuse by default: widening geo is a spend risk.
 */
export function assertCreatable(plan: AdPlan, resolved: ResolvedGeo, caps: AdapterCapabilities, channels: readonly string[]): SupportReport {
  const refuse = (m: string) => { throw new AdsError('refused', m, { platform: plan.platform, code: 'refused' }); };
  const planIssues = validatePlan(plan);
  if (planIssues.length) refuse(`plan is invalid: ${planIssues.map((i) => i.code).join(', ')}`);
  if (resolved.platform !== plan.platform) refuse('resolved geo is for another platform');
  if (resolved.geo_hash !== geoHash(plan.geo)) refuse('resolved geo does not match the plan geo (stale resolution)');
  if (resolved.resolution_hash !== resolutionHash(resolved)) refuse('resolved geo was altered (hash mismatch)');
  const sup = evaluateSupport(plan, caps, channels);
  if (sup.unsupported) refuse(`plan cannot be expressed on ${plan.platform}: ${[...sup.rules.filter((r) => r.fidelity === 'unsupported').map((r) => `${r.rule_id} ${r.reason ?? ''}`), ...sup.plan_issues.map((i) => i.message)].join('; ')}`);
  const byId = new Map(resolved.rules.map((r) => [r.rule_id, r]));
  for (const rule of plan.geo.rules) {
    const rr = byId.get(rule.id);
    if (!rr) refuse(`rule ${rule.id} was not resolved`);
    else if (rr.fidelity === 'unresolved' || rr.fidelity === 'unsupported' || rr.places.length === 0) refuse(`rule ${rule.id} (${rule.label}) did not resolve; an unresolved ${rule.mode} would change who sees the ad`);
    // An approximated exclude can leave people in who should be out: never allowed.
    else if (rule.mode === 'exclude' && rr.fidelity !== 'exact') refuse(`exclude ${rule.id} (${rule.label}) is only ${rr.fidelity}; excludes must be exact`);
  }
  if (resolved.audience_presence.fidelity === 'unsupported') refuse('audience_presence is unsupported on this platform');
  const approx = resolved.rules.some((r) => r.fidelity === 'approximated') || resolved.audience_presence.fidelity === 'approximated' || resolved.languages?.fidelity === 'approximated';
  if (approx && plan.approved_resolution_hash !== resolved.resolution_hash) refuse('geo is approximated on this platform; a person must approve this resolution first');
  return sup;
}

/** Sandbox/production lane check: account env must equal the guard's lane. Adapters call it with ctx.account. */
export function assertLane(plan: AdPlan, account: { platform_account_id: string; env: 'sandbox' | 'production' }): void {
  if (plan.account.env !== account.env || plan.account.platform_account_id !== account.platform_account_id) {
    throw new AdsError('refused', 'plan account does not match the context account (lane mismatch)', { platform: plan.platform, code: 'lane_mismatch' });
  }
}

// ---------------------------------------------------------------- validate

/** Local validation every adapter's validate() starts with. */
export function validateLocal(plan: AdPlan, resolved: ResolvedGeo, caps: AdapterCapabilities, channels: readonly string[], dryRun: ValidationReport['platform_dry_run'] = 'not_available'): ValidationReport {
  const issues: ValidationIssue[] = [];
  for (const i of validatePlan(plan)) issues.push({ code: i.code, severity: 'error', message: i.message, rule_id: i.rule_id, field: i.field });
  const sup = evaluateSupport(plan, caps, channels);
  for (const r of sup.rules) if (r.fidelity === 'unsupported') issues.push({ code: 'unsupported_rule', severity: 'error', message: r.reason ?? 'unsupported', rule_id: r.rule_id });
  for (const i of sup.plan_issues) issues.push({ code: i.code, severity: 'error', message: i.message });
  if (sup.audience_presence.fidelity === 'unsupported') issues.push({ code: 'unsupported_audience_presence', severity: 'error', message: sup.audience_presence.reason ?? 'unsupported', field: 'geo.audience_presence' });
  if (sup.languages?.fidelity === 'unsupported') issues.push({ code: 'unsupported_languages', severity: 'error', message: sup.languages.reason ?? 'unsupported', field: 'geo.languages' });
  if (resolved.geo_hash !== geoHash(plan.geo)) issues.push({ code: 'stale_resolution', severity: 'error', message: 'resolution is for different geo' });
  for (const r of resolved.rules) {
    if (r.fidelity === 'unresolved') issues.push({ code: 'unresolved_rule', severity: 'error', message: `rule ${r.rule_id} did not resolve`, rule_id: r.rule_id });
    if (r.fidelity === 'approximated') issues.push({ code: 'approximated_rule', severity: plan.approved_resolution_hash === resolved.resolution_hash ? 'warning' : 'error', message: `rule ${r.rule_id} is approximated${r.note ? `: ${r.note}` : ''}`, rule_id: r.rule_id });
  }
  if (dryRun === 'failed') issues.push({ code: 'platform_dry_run_failed', severity: 'error', message: 'platform validate-only call failed' });
  return { ok: !issues.some((i) => i.severity === 'error'), issues, platform_dry_run: dryRun };
}

// ---------------------------------------------------------------- cost

/** Generic describeCost(): split budget across fan-out units, worst case per unit. */
export function evaluateCost(plan: AdPlan, caps: AdapterCapabilities): CostEstimate {
  const fan = planFanOut(plan, caps);
  const days = flightDays(plan);
  const warnings: string[] = [];
  const n = fan.length;
  const base = Math.floor(plan.budget.amount_cents / n);
  const rem = plan.budget.amount_cents - base * n;
  const units: CostUnit[] = fan.map((u, i) => {
    // Plan budget is the TOTAL across units: first units take the remainder cents.
    const budget_cents = base + (i < rem ? 1 : 0);
    const factor = plan.budget.kind === 'daily' ? caps.daily_overspend_factor : 1;
    const worst = plan.budget.kind === 'daily' ? Math.ceil(budget_cents * days * factor) : Math.ceil(budget_cents * factor);
    return { unit_key: u.unit_key, geo_rule_ids: u.rules.map((r) => r.id), budget_cents, days, worst_case_cents: worst };
  });
  const total = units.reduce((s, u) => s + u.worst_case_cents, 0);
  if (n > 1) warnings.push(`budget is split across ${n} platform objects`);
  if (caps.min_budget_cents === undefined) warnings.push('platform minimum budget is unknown');
  if (total > plan.max_total_cents) warnings.push(`worst case ${total} cents exceeds max_total_cents ${plan.max_total_cents}`);
  return { currency: 'USD', units, fan_out_count: n, worst_case_total_cents: total, daily_overspend_factor: caps.daily_overspend_factor, warnings };
}

// ---------------------------------------------------------------- read-back compare

export interface GeoDiff {
  match: boolean;
  /** Expected places the platform does not hold (audience would be narrower or wrong). */
  missing: string[];
  /** Places the platform holds that we did not ask for (audience wider: the dangerous one). */
  unexpected: string[];
  presence_mismatch: boolean;
  languages_mismatch: boolean;
  special_ad_categories_mismatch: boolean;
  not_paused: string[];
}

const placeKey = (mode: string, id: string) => `${mode}:${id}`;

/**
 * Compare what we meant (resolved + the unit's rule ids) with what the platform
 * stored. Plan moves to created_paused only when match is true.
 * expectedPresence/expectedLanguages are the platform-side values the adapter would send
 * (resolved.audience_presence.platform_value, resolved.languages.platform_ids); skipped when undefined.
 */
export function compareStored(ad: CreatedAd, resolved: ResolvedGeo, stored: StoredGeo, plan?: Pick<AdPlan, 'special_ad_categories'>): GeoDiff {
  const want = new Set<string>();
  const byId = new Map<string, ResolvedRule>(resolved.rules.map((r) => [r.rule_id, r]));
  for (const id of ad.geo_rule_ids) {
    const rr = byId.get(id);
    if (rr) for (const p of rr.places) want.add(placeKey(rr.mode, p.platform_id));
  }
  const have = new Set(stored.rules.map((r) => placeKey(r.mode, r.platform_id)));
  const missing = [...want].filter((k) => !have.has(k));
  const unexpected = [...have].filter((k) => !want.has(k));
  const pv = resolved.audience_presence.platform_value;
  const presence_mismatch = pv !== undefined && stored.audience_presence !== pv;
  const lv = resolved.languages?.platform_ids;
  const languages_mismatch = lv !== undefined && canonicalJson([...lv].sort()) !== canonicalJson([...(stored.languages ?? [])].sort());
  const special_ad_categories_mismatch = plan !== undefined && stored.special_ad_categories !== undefined
    && canonicalJson([...plan.special_ad_categories].sort()) !== canonicalJson([...stored.special_ad_categories].sort());
  const not_paused = stored.statuses.filter((s) => s.status !== 'paused').map((s) => `${s.ref_type}:${s.platform_id}`);
  return {
    match: !missing.length && !unexpected.length && !presence_mismatch && !languages_mismatch && !special_ad_categories_mismatch && !not_paused.length,
    missing, unexpected, presence_mismatch, languages_mismatch, special_ad_categories_mismatch, not_paused,
  };
}
