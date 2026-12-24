/**
 * In-memory adapter. Behaves like a careful platform: PAUSED on create, names kept,
 * geo stored as resolved. Used by executor and API tests (A2/D1) and to prove the
 * contract kit. Faults let tests make it fail the ways real platforms do.
 * No network, no clock beyond ctx.now, no randomness (ids are counters).
 */
import type {
  ActiveObject, ActivateContext, AdapterCapabilities, AdsAdapter, CallOp, CostEstimate, CreateContext, CreatedAd, GuardedContext, KillContext, ObjectStatus, PauseResult,
  PlatformRef, ReadContext, RefType, ReplaceContext, ResolveContext, ResolvedGeo, ResolvedPlace, ResolvedRule, StoredGeo, StoredRule, SupportReport, ValidateContext, ValidationReport,
} from './adapter.js';
import { AdsError, AdsErrorKind, AdsPartialCreateError, ClassifiedError, classifyUnknown } from './errors.js';
import { geoHash, GeoKind, GeoRule, ruleKey, sha256, Fidelity } from './geo.js';
import { buildAdName, parseAdName, nameBelongsToPlan } from './naming.js';
import type { AdPlan, AdPlatform } from './plan.js';
import { assertUploadable, creativeName, creativeUnitKey } from './creative.js';
import type { CreativeVariant, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative } from './creative.js';
import { assertCreatable, assertLane, evaluateCost, evaluateSupport, finishResolved, planFanOut, validateLocal } from './support.js';

export function defaultFakeCapabilities(over: Partial<AdapterCapabilities> = {}): AdapterCapabilities {
  const both = (reason?: string) => ({ include: 'exact' as Fidelity, exclude: 'exact' as Fidelity, ...(reason ? { reason } : {}) });
  return {
    geo: {
      country: both(), region: both(), dma: both(), city: both(), postal_list: both(),
      radius: { include: 'exact', exclude: 'unsupported', reason: 'radius cannot be excluded' },
    },
    radius: { min_mi: 1, max_mi: 50, fan_out_per_rule: false },
    max_rules: 50,
    max_postal_codes_per_rule: 5000,
    max_fan_out: 10,
    audience_presence: { people_in_area: { fidelity: 'exact' }, people_in_or_interested: { fidelity: 'exact' } },
    languages: { fidelity: 'exact' },
    platform_dry_run: false,
    native_idempotency: false,
    daily_overspend_factor: 1,
    ...over,
  };
}

export interface Fault {
  /** Which platform call. 'create' counts every object made (campaign, group, ad). */
  op: CallOp | 'pause' | 'list_active';
  /** Let this many calls of `op` succeed first. Default 0. */
  after?: number;
  kind: AdsErrorKind;
  /** For kind 'unknown' on create: the object WAS made (timeout after send). Default true. */
  landed?: boolean;
  /** Fire once (default) or every time. */
  repeat?: boolean;
  retryAfterS?: number;
}

interface FakeObject {
  id: string; type: RefType; name: string; status: ObjectStatus; account_id: string; unit_key: string;
  creative?: { creative: string; slot: string; media: 'image' | 'video'; size_bytes: number; copy: Record<string, string> };
  parent?: string; rule_ids?: string[]; rules: StoredRule[]; presence?: string; languages?: string[]; sac?: string[]; budget_cents?: number;
}

export interface FakeOptions {
  platform?: AdPlatform;
  channels?: readonly string[];
  capabilities?: Partial<AdapterCapabilities>;
  /** Force a fidelity per kind during resolve(). */
  resolveFidelity?: Partial<Record<GeoKind, Fidelity>>;
  /** Labels resolve() cannot find. */
  unresolvableLabels?: string[];
  faults?: Fault[];
  /** Slots each channel needs. Default: `fake.<channel>.image`. */
  slots?: Record<string, string[]>;
}

export class FakeAdsAdapter implements AdsAdapter {
  readonly platform: AdPlatform;
  readonly channels: readonly string[];
  readonly capabilities: AdapterCapabilities;
  /** Every platform call in order, for assertions. */
  readonly calls: Array<{ op: string; detail?: string }> = [];
  /** Test hook: change what readBack returns (simulate the platform storing something else). */
  distortReadBack?: (s: StoredGeo) => StoredGeo;
  private readonly objects = new Map<string, FakeObject>();
  private seq = 0;
  private readonly opts: FakeOptions;
  private faults: Array<Fault & { seen: number }>;
  private readonly seen = new Map<string, number>();

  constructor(opts: FakeOptions = {}) {
    this.opts = opts;
    this.platform = opts.platform ?? 'meta_ads';
    this.channels = opts.channels ?? ['facebook', 'instagram', 'reels'];
    this.capabilities = defaultFakeCapabilities(opts.capabilities);
    this.faults = (opts.faults ?? []).map((f) => ({ ...f, seen: 0 }));
  }

  addFault(f: Fault): void { this.faults.push({ ...f, seen: 0 }); }
  /** Simulate someone setting an object ACTIVE in the platform's own UI. */
  activateExternally(platformId: string): void { const o = this.objects.get(platformId); if (o) o.status = 'active'; }
  /** Make an object the system did not create (no plan tag), ACTIVE. */
  addForeignActive(accountId: string, name = 'made by hand'): string {
    const id = this.nextId('campaign');
    this.objects.set(id, { id, type: 'campaign', name, status: 'active', account_id: accountId, unit_key: 'x', rules: [] });
    return id;
  }
  snapshot(): FakeObject[] { return [...this.objects.values()].map((o) => ({ ...o, rules: [...o.rules] })); }
  statusOf(platformId: string): ObjectStatus | undefined { return this.objects.get(platformId)?.status; }
  callCount(op: string): number { return this.calls.filter((c) => c.op === op).length; }

  // ----------------------------------------------------------------- pure

  supports(plan: AdPlan): SupportReport { return evaluateSupport(plan, this.capabilities, this.channels); }
  describeCost(plan: AdPlan): CostEstimate { return evaluateCost(plan, this.capabilities); }
  classify(err: unknown): ClassifiedError { return classifyUnknown(err); }

  requiredSlots(plan: AdPlan): SlotSpecRef[] {
    const out = new Set<string>();
    for (const c of plan.channels) for (const s of this.opts.slots?.[c] ?? [`fake.${c}.image`]) out.add(s);
    return [...out].sort();
  }

  // ----------------------------------------------------------------- reads

  async resolve(geo: import('./geo.js').GeoTargeting, ctx: ResolveContext): Promise<ResolvedGeo> {
    await this.api('resolve', ctx, undefined, () => undefined);
    const rules: ResolvedRule[] = geo.rules.map((r) => this.resolveRule(r));
    const apv = geo.audience_presence;
    const apCap = this.capabilities.audience_presence[apv];
    const base = {
      platform: this.platform,
      geo_hash: geoHash(geo),
      rules,
      audience_presence: { value: apv, fidelity: apCap.fidelity, platform_value: apv === 'people_in_area' ? 'fake_in_area' : 'fake_in_or_interested' },
      ...(geo.languages?.length ? { languages: { values: geo.languages, fidelity: this.capabilities.languages.fidelity, platform_ids: geo.languages.map((l) => `lang:${l}`) } } : {}),
      resolved_at: ctx.now().toISOString(),
    };
    return finishResolved(base);
  }

  private resolveRule(r: GeoRule): ResolvedRule {
    const k = this.capabilities.geo[r.kind];
    const cap = r.mode === 'include' ? k.include : k.exclude;
    const fidelity: Fidelity = cap === 'unsupported' ? 'unsupported' : (this.opts.resolveFidelity?.[r.kind] ?? cap);
    if (fidelity === 'unsupported') return { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity, places: [], note: k.reason };
    if ((this.opts.unresolvableLabels ?? []).includes(r.label)) return { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity: 'unresolved', places: [] };
    const place = (key: string, label: string): ResolvedPlace => ({ platform_id: `fake:${r.kind}:${sha256(key).slice(0, 8)}`, platform_type: `fake_${r.kind}`, platform_label: label });
    const places = r.kind === 'postal_list' ? r.postal_list.codes.map((c) => place(`${ruleKey(r)}:${c}`, c)) : [place(ruleKey(r), r.label)];
    return { rule_id: r.id, mode: r.mode, kind: r.kind, fidelity, places, ...(fidelity === 'approximated' ? { note: 'nearest fake equivalent' } : {}) };
  }

  async validate(plan: AdPlan, resolved: ResolvedGeo, ctx: ValidateContext): Promise<ValidationReport> {
    // Local only: the fake has no dry-run, so no platform call and no guard.
    void ctx;
    return validateLocal(plan, resolved, this.capabilities, this.channels, 'not_available');
  }

  async findByName(plan: AdPlan, ctx: ReadContext): Promise<CreatedAd[]> {
    await this.api('find_by_name', ctx, plan.id, () => undefined);
    return this.collect(plan, ctx.account.platform_account_id);
  }

  async readBack(ad: CreatedAd, ctx: ReadContext): Promise<StoredGeo> {
    await this.api('read_back', ctx, ad.plan_id, () => undefined);
    const group = this.objects.get(this.groupIdOf(ad));
    if (!group) throw new AdsError('permanent', 'object not found', { platform: this.platform, code: 'not_found' });
    const unitObjs = [...this.objects.values()].filter((o) => o.account_id === group.account_id && o.name === group.name);
    const s: StoredGeo = {
      platform: this.platform, unit_key: ad.unit_key, rules: [...group.rules], audience_presence: group.presence, languages: group.languages, special_ad_categories: group.sac,
      statuses: unitObjs.map((o) => ({ ref_type: o.type, platform_id: o.id, status: o.status })), budget_cents: group.budget_cents,
    };
    return this.distortReadBack ? this.distortReadBack(s) : s;
  }

  // ----------------------------------------------------------------- writes

  async create(plan: AdPlan, resolved: ResolvedGeo, ctx: CreateContext): Promise<CreatedAd[]> {
    assertCreatable(plan, resolved, this.capabilities, this.channels);
    assertLane(plan, ctx.account);
    const cost = evaluateCost(plan, this.capabilities);
    const done: CreatedAd[] = [];
    const refs: PlatformRef[] = [];
    try {
      for (const unit of planFanOut(plan, this.capabilities)) {
        const name = buildAdName(plan, unit.unit_key);
        let madeNew = false;
        // Resume: an object of this type already carries this name (replay, or half-built after 'unknown').
        const mk = async (type: RefType, parent?: string): Promise<PlatformRef> => {
          const have = [...this.objects.values()].find((o) => o.type === type && o.name === name && o.account_id === ctx.account.platform_account_id);
          if (have) return this.toRef(have);
          madeNew = true;
          const ref = await this.api('create', ctx, plan.id, () => {
            const id = this.nextId(type);
            const o: FakeObject = { id, type, name, status: 'paused', account_id: ctx.account.platform_account_id, unit_key: unit.unit_key, parent, rules: [] };
            if (type === 'group') {
              o.rule_ids = unit.rules.map((r) => r.id);
              o.rules = unit.rules.flatMap((r) => resolved.rules.find((x) => x.rule_id === r.id)!.places.map((p) => ({ mode: r.mode, platform_id: p.platform_id, platform_type: p.platform_type, platform_label: p.platform_label })));
              o.presence = resolved.audience_presence.platform_value;
              o.languages = resolved.languages?.platform_ids;
              o.sac = [...plan.special_ad_categories];
              o.budget_cents = cost.units.find((u) => u.unit_key === unit.unit_key)!.budget_cents;
            }
            this.objects.set(id, o);
            return this.toRef(o);
          });
          refs.push(ref);
          await ctx.onRef(ref);
          return ref;
        };
        const campaign = await mk('campaign');
        const group = await mk('group', campaign.platform_id);
        const ad = await mk('ad', group.platform_id);
        done.push({
          plan_id: plan.id, platform: this.platform, unit_key: unit.unit_key, name, root: campaign, refs: [campaign, group, ad],
          geo_rule_ids: unit.rules.map((r) => r.id), budget_cents: cost.units.find((u) => u.unit_key === unit.unit_key)!.budget_cents, status: 'paused', newly_created: madeNew,
        });
      }
      return done;
    } catch (e) {
      if (done.length === 0 && refs.length === 0) throw e;
      const ae = e instanceof AdsError ? e : new AdsError('unknown', e instanceof Error ? e.message : String(e), { platform: this.platform });
      throw new AdsPartialCreateError(ae, done, refs);
    }
  }

  async uploadCreative(plan: AdPlan, v: CreativeVariant, ctx: UploadContext): Promise<UploadedCreative> {
    assertUploadable(plan, v, ctx, this.requiredSlots(plan));
    const name = creativeName(plan, v);
    const have = [...this.objects.values()].find((o) => o.type === 'creative' && o.name === name && o.account_id === ctx.account.platform_account_id);
    const base = { creative: v.creative, slot: v.slot, spec_hash: v.spec_hash, plan_id: plan.id, name, platform_refs: {} as Record<string, string> };
    if (have) { const r = this.toRef(have); return { ...base, refs: [r], primary: r, newly_created: false }; }
    const bytes = await ctx.readObject(v.storage_key);
    const ref = await this.api('upload_creative', ctx, plan.id, () => {
      const id = this.nextId('creative');
      const o: FakeObject = { id, type: 'creative', name, status: 'paused', account_id: ctx.account.platform_account_id, unit_key: creativeUnitKey(v), rules: [],
        creative: { creative: v.creative, slot: v.slot, media: v.media, size_bytes: bytes.byteLength, copy: { ...v.copy } } };
      this.objects.set(id, o);
      return this.toRef(o);
    });
    await ctx.onRef(ref);
    return { ...base, refs: [ref], primary: ref, newly_created: true };
  }

  async readBackCreative(up: UploadedCreative, ctx: ReadContext): Promise<StoredCreative> {
    await this.api('read_back_creative', ctx, up.plan_id, () => undefined);
    const o = this.objects.get(up.primary.platform_id);
    if (!o?.creative) throw new AdsError('permanent', 'creative not found', { platform: this.platform, code: 'not_found' });
    return { creative: o.creative.creative, slot: o.creative.slot, platform_id: o.id, name: o.name, media: o.creative.media, status: o.status === 'paused' ? 'paused' : 'unknown', size_bytes: o.creative.size_bytes, copy: { ...o.creative.copy } };
  }

  async replaceGeo(ad: CreatedAd, plan: AdPlan, resolved: ResolvedGeo, ctx: ReplaceContext): Promise<void> {
    assertCreatable(plan, resolved, this.capabilities, this.channels);
    assertLane(plan, ctx.account);
    const unit = planFanOut(plan, this.capabilities).find((u) => u.unit_key === ad.unit_key);
    if (!unit) throw new AdsError('refused', 'plan no longer has this unit; replace the whole plan', { platform: this.platform, code: 'unit_gone' });
    await this.api('replace_geo', ctx, plan.id, () => {
      const g = this.objects.get(this.groupIdOf(ad));
      if (!g) throw new AdsError('permanent', 'object not found', { platform: this.platform });
      // One assignment: remove + add together, so a failure leaves the old geo whole.
      g.rules = unit.rules.flatMap((r) => resolved.rules.find((x) => x.rule_id === r.id)!.places.map((p) => ({ mode: r.mode, platform_id: p.platform_id, platform_type: p.platform_type, platform_label: p.platform_label })));
      g.rule_ids = unit.rules.map((r) => r.id);
      g.presence = resolved.audience_presence.platform_value;
      g.languages = resolved.languages?.platform_ids;
    });
  }

  async activate(ad: CreatedAd, ctx: ActivateContext): Promise<void> {
    if (!ctx.goLiveAuditId) throw new AdsError('refused', 'activate needs a go_live audit id', { platform: this.platform });
    await this.api('activate', ctx, ad.plan_id, () => { for (const r of ad.refs) { const o = this.objects.get(r.platform_id); if (o) o.status = 'active'; } });
  }

  // ----------------------------------------------------------------- kill path (no guard)

  async pause(refs: PlatformRef[], ctx: KillContext): Promise<PauseResult> {
    this.calls.push({ op: 'pause', detail: String(refs.length) });
    const res: PauseResult = { paused: [], already_paused: 0, failed: [], foreign_paused: [] };
    this.checkFault('pause', res);
    for (const r of refs) {
      const o = this.objects.get(r.platform_id);
      if (!o || o.account_id !== ctx.account.platform_account_id) { res.failed.push({ platform_id: r.platform_id, error: { kind: 'permanent', message: 'not found' } }); continue; }
      if (o.status === 'paused') { res.already_paused++; continue; }
      o.status = 'paused';
      res.paused.push(this.toRef(o));
    }
    return res;
  }

  async listActive(ctx: KillContext): Promise<ActiveObject[]> {
    this.calls.push({ op: 'list_active' });
    this.checkFault('list_active');
    return [...this.objects.values()].filter((o) => o.account_id === ctx.account.platform_account_id && o.status === 'active')
      .map((o) => ({ platform: this.platform, account_id: o.account_id, platform_id: o.id, ref_type: o.type, name: o.name, plan_short_id: parseAdName(o.name)?.plan_short_id ?? null }));
  }

  async pauseAll(ctx: KillContext): Promise<PauseResult> {
    this.calls.push({ op: 'pause_all' });
    const active = await this.listActive(ctx);
    const res = await this.pause(active.map((a) => ({ platform: a.platform, account_id: a.account_id, ref_type: a.ref_type, platform_id: a.platform_id, name: a.name, status: 'active' as const, unit_key: parseAdName(a.name)?.unit_key ?? 'x' })), ctx);
    res.foreign_paused = active.filter((a) => a.plan_short_id === null && res.paused.some((p) => p.platform_id === a.platform_id));
    return res;
  }

  // ----------------------------------------------------------------- internals

  private nextId(type: RefType): string { return `fake-${type}-${++this.seq}`; }
  private toRef(o: FakeObject): PlatformRef { return { platform: this.platform, account_id: o.account_id, ref_type: o.type, platform_id: o.id, name: o.name, status: o.status, unit_key: o.unit_key }; }
  private groupIdOf(ad: CreatedAd): string { return ad.refs.find((r) => r.ref_type === 'group')!.platform_id; }

  private collect(plan: AdPlan, accountId: string): CreatedAd[] {
    const out: CreatedAd[] = [];
    const objs = [...this.objects.values()].filter((o) => o.account_id === accountId && nameBelongsToPlan(o.name, plan));
    for (const c of objs.filter((o) => o.type === 'campaign')) {
      const family = objs.filter((o) => o.unit_key === c.unit_key);
      const group = family.find((o) => o.type === 'group');
      const ad = family.find((o) => o.type === 'ad');
      if (!group || !ad) continue; // half-built: handled by pause via refs recorded with onRef
      out.push({
        plan_id: plan.id, platform: this.platform, unit_key: c.unit_key, name: c.name, root: this.toRef(c), refs: [this.toRef(c), this.toRef(group), this.toRef(ad)],
        geo_rule_ids: group.rule_ids ?? [], budget_cents: group.budget_cents ?? 0, status: 'paused', newly_created: false,
      });
    }
    return out;
  }

  /** Every guarded call goes through here: guard first, then faults, then the work. */
  private async api<T>(op: CallOp, ctx: GuardedContext, planId: string | undefined, work: () => T): Promise<T> {
    await ctx.guard({ op, platform: this.platform, plan_id: planId });
    this.calls.push({ op });
    const n = this.seen.get(op) ?? 0;
    this.seen.set(op, n + 1);
    const f = this.faults.find((x) => x.op === op && (x.after ?? 0) <= x.seen && (x.repeat || x.seen === (x.after ?? 0)));
    for (const x of this.faults) if (x.op === op) x.seen++;
    if (f) {
      if (f.kind === 'unknown' && f.landed !== false) work();
      throw new AdsError(f.kind, `fake ${f.kind} fault on ${op}`, { platform: this.platform, retryAfterS: f.retryAfterS });
    }
    return work();
  }

  private checkFault(op: 'pause' | 'list_active', _res?: PauseResult): void {
    const f = this.faults.find((x) => x.op === op && (x.after ?? 0) <= x.seen && (x.repeat || x.seen === (x.after ?? 0)));
    for (const x of this.faults) if (x.op === op) x.seen++;
    if (f) throw new AdsError(f.kind, `fake ${f.kind} fault on ${op}`, { platform: this.platform });
  }
}

