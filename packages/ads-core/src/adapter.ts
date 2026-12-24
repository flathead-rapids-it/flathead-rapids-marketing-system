/**
 * AdsAdapter: the FINAL interface every platform adapter implements.
 * B slices implement it; they may not change it. Rules every adapter follows:
 *  - Nothing here spends. create() makes PAUSED objects at every level the platform has.
 *  - Every platform call is preceded by ctx.guard() (flags are checked per call, not per job).
 *    Exceptions: pause, pauseAll and listActive use KillContext, which has NO guard and no
 *    rate throttle, so the kill switch can never be blocked by a flag or a queue.
 *  - After each platform call that makes an object, call ctx.onRef(ref) at once, so a crash
 *    leaves a row for it. Object names carry the plan short id (see naming.ts) so orphans can
 *    be found by findByName().
 *  - An error where the request may have landed (timeout after send) is AdsError('unknown').
 *    The executor never retries it before findByName().
 *  - Errors are scrubbed (AdsError scrubs its message). No token ever leaves an adapter.
 */
import type { AdPlan, AdPlatform, Cents } from './plan.js';
import type { AudiencePresence, Fidelity, GeoKind, GeoMode, GeoTargeting } from './geo.js';
import type { ClassifiedError } from './errors.js';
import type { CreativeVariant, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative } from './creative.js';

// ---------------------------------------------------------------- http / context

export interface FetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}
export type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<FetchResponse>;

export interface BaseContext {
  /** Injected HTTP. Adapters never import a global fetch directly. */
  fetch: FetchFn;
  now: () => Date;
  signal?: AbortSignal;
  /** Resolved credentials for this account. Adapters never log or return it. */
  credentials?: Readonly<Record<string, string>>;
}

export type CallOp = 'resolve' | 'validate' | 'create' | 'read_back' | 'replace_geo' | 'activate' | 'find_by_name' | 'upload_creative' | 'read_back_creative';

/**
 * Called before EVERY platform request. Throws AdsError('disabled') when ads are
 * off, the lane is wrong (sandbox vs production), or the rate policy says wait.
 * It is the executor's single hook for flags, audit-before-call and throttling.
 */
export type CallGuard = (info: { op: CallOp; platform: AdPlatform; plan_id?: string }) => Promise<void>;

export interface GuardedContext extends BaseContext {
  guard: CallGuard;
  account: AdAccountRef;
}
export interface AdAccountRef { platform_account_id: string; env: 'sandbox' | 'production' }

export type ResolveContext = GuardedContext;
export type ValidateContext = GuardedContext;
export type ReadContext = GuardedContext;
export interface CreateContext extends GuardedContext {
  /** Stable per (plan, version, geo hash, unit). Use as platform idempotency key where one exists. */
  idempotencyKey: (unitKey: string) => string;
  /** Call right after each object is made, before the next call. */
  onRef: (ref: PlatformRef) => void | Promise<void>;
}
export type ReplaceContext = CreateContext;
export interface ActivateContext extends GuardedContext {
  /** Executor passes the audit id of the go_live record. Adapter refuses without it. */
  goLiveAuditId: string;
}
/** No guard, no throttle. Credentials and account only. */
export interface KillContext extends BaseContext { account: AdAccountRef }

// ---------------------------------------------------------------- capabilities

export interface KindSupport { include: Fidelity; exclude: Fidelity; reason?: string }
export interface AdapterCapabilities {
  /** Per kind. 'unsupported' = cannot; 'approximated' needs a person's ack (see geo-gate). */
  geo: Record<GeoKind, KindSupport>;
  radius: { min_mi: number; max_mi: number; /** one ad set / object per radius rule (Meta) */ fan_out_per_rule: boolean };
  max_rules: number;
  max_postal_codes_per_rule: number;
  /** Largest number of platform units one plan may create. */
  max_fan_out: number;
  audience_presence: Record<AudiencePresence, { fidelity: Fidelity; reason?: string }>;
  languages: { fidelity: Fidelity; reason?: string };
  /** The platform has a validate-only/dry-run mode. If false, validate() is local only. */
  platform_dry_run: boolean;
  /** Platform has its own idempotency key (TikTok Smart+ request_id). Otherwise names carry the short id. */
  native_idempotency: boolean;
  /** Platform minimum per unit, if known. undefined = unknown (UNVERIFIED), not zero. */
  min_budget_cents?: Cents;
  /** Worst-case multiplier of a daily budget on one day. 1 unless the platform can overspend. */
  daily_overspend_factor: number;
  /** Allowed placements, or undefined if the platform has none to choose. */
  placements?: readonly string[];
}

// ---------------------------------------------------------------- support / resolve / validate

export interface RuleSupport { rule_id: string; kind: GeoKind; mode: GeoMode; fidelity: Fidelity; reason?: string }
export interface SupportReport {
  rules: RuleSupport[];
  audience_presence: { fidelity: Fidelity; reason?: string };
  languages?: { fidelity: Fidelity; reason?: string };
  /** Plan-level problems (too many rules, fan-out too large, bad channel or placement). */
  plan_issues: Array<{ code: string; message: string }>;
  /** Number of platform units create() would make. */
  fan_out_count: number;
  /** True when anything is unsupported or plan_issues is non-empty. */
  unsupported: boolean;
  /** True when anything is approximated: a person must approve the resolution hash. */
  needs_ack: boolean;
}

export interface ResolvedPlace {
  platform_id: string;
  /** Platform's own type name, e.g. 'geo_market', 'CITY', 'custom_location'. */
  platform_type: string;
  platform_label: string;
}
export interface ResolvedRule {
  rule_id: string;
  mode: GeoMode;
  kind: GeoKind;
  /** exact | approximated | unresolved (| unsupported when resolve is asked for something it cannot do). */
  fidelity: Fidelity;
  /** One or more platform places. Empty only when unresolved/unsupported. */
  places: ResolvedPlace[];
  note?: string;
}
export interface ResolvedGeo {
  platform: AdPlatform;
  /** geoHash() of the neutral geo this was resolved from. */
  geo_hash: string;
  rules: ResolvedRule[];
  audience_presence: { value: AudiencePresence; fidelity: Fidelity; platform_value?: string };
  languages?: { values: string[]; fidelity: Fidelity; platform_ids?: string[] };
  resolved_at: string;
  /** resolutionHash(): over geo_hash + every rule's places + fidelity. A person approves THIS. */
  resolution_hash: string;
}

export interface ValidationIssue { code: string; severity: 'error' | 'warning'; message: string; rule_id?: string; field?: string }
export interface ValidationReport {
  ok: boolean;
  issues: ValidationIssue[];
  /** not_available when the platform has no dry-run (Meta, TikTok, X, Amazon): local check only. */
  platform_dry_run: 'passed' | 'failed' | 'not_available';
}

// ---------------------------------------------------------------- cost

export interface CostUnit {
  /** Matches CreatedAd.unit_key. */
  unit_key: string;
  geo_rule_ids: string[];
  budget_cents: Cents;
  days: number;
  worst_case_cents: Cents;
}
export interface CostEstimate {
  currency: 'USD';
  units: CostUnit[];
  fan_out_count: number;
  /** Sum of units. Compared against plan.max_total_cents and account caps by the executor. */
  worst_case_total_cents: Cents;
  daily_overspend_factor: number;
  warnings: string[];
}

// ---------------------------------------------------------------- created objects

export type RefType = 'campaign' | 'group' | 'ad' | 'creative';
export type ObjectStatus = 'paused' | 'active' | 'unknown';
export interface PlatformRef {
  platform: AdPlatform;
  account_id: string;
  ref_type: RefType;
  platform_id: string;
  name: string;
  status: ObjectStatus;
  /** Which fan-out unit made it. */
  unit_key: string;
}
/** One deliverable unit: a campaign (or ad set chain) carrying a subset of geo rules. */
export interface CreatedAd {
  plan_id: string;
  platform: AdPlatform;
  unit_key: string;
  /** Name carries the plan short id. */
  name: string;
  /** Object to pause for this unit (campaign level where the platform cascades). */
  root: PlatformRef;
  refs: PlatformRef[];
  /** Neutral rule ids this unit carries. Excludes appear in every unit. */
  geo_rule_ids: string[];
  budget_cents: Cents;
  /** Always 'paused'. */
  status: 'paused';
  /** false when create found it already existing (idempotent replay). */
  newly_created: boolean;
}

export interface StoredRule { mode: GeoMode; platform_id: string; platform_type: string; platform_label?: string }
/** What the platform really holds, read back after create/replaceGeo. */
export interface StoredGeo {
  platform: AdPlatform;
  unit_key: string;
  rules: StoredRule[];
  audience_presence?: string;
  languages?: string[];
  special_ad_categories?: string[];
  /** Status of every level read. activation must see all 'paused'. */
  statuses: Array<{ ref_type: RefType; platform_id: string; status: ObjectStatus }>;
  budget_cents?: Cents;
}

export interface ActiveObject { platform: AdPlatform; account_id: string; platform_id: string; ref_type: RefType; name: string; /** short id parsed from name; null = not made by us */ plan_short_id: string | null }

export interface PauseResult {
  paused: PlatformRef[];
  already_paused: number;
  failed: Array<{ platform_id: string; error: ClassifiedError }>;
  /** pauseAll only: ACTIVE objects seen that carry no plan short id (made outside this system). Paused too. */
  foreign_paused: ActiveObject[];
}

// ---------------------------------------------------------------- the interface

export interface AdsAdapter {
  readonly platform: AdPlatform;
  readonly channels: readonly string[];
  readonly capabilities: AdapterCapabilities;

  /** Pure, no network. Use evaluateSupport(plan, capabilities) from this package. */
  supports(plan: AdPlan): SupportReport;

  /** Read-only lookups (GET / search). Never creates. */
  resolve(geo: GeoTargeting, ctx: ResolveContext): Promise<ResolvedGeo>;

  /**
   * Local checks always (use validateLocal). Platform dry-run only if
   * capabilities.platform_dry_run; otherwise report platform_dry_run 'not_available'.
   */
  validate(plan: AdPlan, resolved: ResolvedGeo, ctx: ValidateContext): Promise<ValidationReport>;

  /** Pure. Includes fan-out and platform minimums; worst case, not expected case. */
  describeCost(plan: AdPlan, resolved?: ResolvedGeo): CostEstimate;

  /**
   * Make PAUSED objects. Must call assertCreatable() first (refuses without
   * special_ad_categories, on unresolved, on unapproved approximated, on a
   * sandbox/production mismatch). Returns one CreatedAd per fan-out unit.
   * On failure after some objects exist, throw AdsPartialCreateError.
   * Replay with the same plan/version must not duplicate: look up by name and return
   * newly_created=false.
   */
  create(plan: AdPlan, resolved: ResolvedGeo, ctx: CreateContext): Promise<CreatedAd[]>;

  /** Orphan lookup by name carrying the plan short id. Read-only. */
  findByName(plan: AdPlan, ctx: ReadContext): Promise<CreatedAd[]>;

  /** What the platform stores for the unit. Compare with compareStored(). */
  readBack(ad: CreatedAd, ctx: ReadContext): Promise<StoredGeo>;

  /**
   * Replace geo on an existing unit (Google criteria are immutable: remove+add in one mutate).
   * Atomic where the platform allows. The object stays PAUSED. Caller then readBack()s.
   */
  replaceGeo(ad: CreatedAd, plan: AdPlan, resolved: ResolvedGeo, ctx: ReplaceContext): Promise<void>;

  /** Only the executor calls it, after a go_live audit record. */
  activate(ad: CreatedAd, ctx: ActivateContext): Promise<void>;

  /**
   * Ref types pause() really pauses. Absent = every type except 'creative'. 'creative' refs are never pausable.
   * A 'group' ref an adapter does not list counts as covered when its plan's campaign ref is paused (Google).
   */
  readonly pausableTypes?: readonly RefType[];

  /** Kill path. Idempotent. Pause at campaign level where the platform cascades. */
  pause(refs: PlatformRef[], ctx: KillContext): Promise<PauseResult>;

  /** Kill path. Lists ACTIVE objects in the account and pauses every one, ours or not. */
  pauseAll(ctx: KillContext): Promise<PauseResult>;

  /** Platform truth check: every ACTIVE object in the account. Read-only, KillContext (no guard). */
  listActive(ctx: KillContext): Promise<ActiveObject[]>;

  classify(err: unknown): ClassifiedError;

  // ---- creative upload (optional; slice U1). Opaque string refs, see creative.ts.

  /** Pure, no network: slot ids this plan's channels and placements need. */
  requiredSlots?(plan: AdPlan): SlotSpecRef[];

  /**
   * Upload one valid variant and make PAUSED platform creative objects. Starts with
   * assertUploadable(). Idempotent by name (creativeName): a replay returns newly_created=false.
   * Nothing is attached to a live ad and nothing spends.
   */
  uploadCreative?(plan: AdPlan, variant: CreativeVariant, ctx: UploadContext): Promise<UploadedCreative>;

  /** What the platform holds for an uploaded creative. Read-only. */
  readBackCreative?(up: UploadedCreative, ctx: ReadContext): Promise<StoredCreative>;
}
