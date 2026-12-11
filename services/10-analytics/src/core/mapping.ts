// Mapping engine: native observations to canonical ones (design 4.1, 5.1). Pure.
import { dimKey, parseDimKey } from './availability.js';
import type { CanonicalObs, DimDef, MapRule, MetricDef, NativeObs } from './types.js';

export interface MapContext {
  objectType: string;
  /** The day the observation is for; picks the rule version (valid_from / valid_to). */
  day: string;
  /** Written on observations of unit currency. */
  currency?: string;
}

/** Rules that may produce canonical values. 'probe' (unit unverified) and 'deprecated' rules are skipped. */
function pick(rules: MapRule[], nativeName: string, ctx: MapContext): MapRule | undefined {
  const hits = rules.filter(
    (r) =>
      r.native_name === nativeName &&
      (r.object_type === '*' || r.object_type === ctx.objectType) &&
      (r.status ?? 'active') === 'active' &&
      r.valid_from <= ctx.day &&
      (!r.valid_to || ctx.day < r.valid_to)
  );
  // An exact object type beats '*'; then the newest version.
  hits.sort((a, b) => Number(b.object_type === ctx.objectType) - Number(a.object_type === ctx.objectType) || (a.valid_from < b.valid_from ? 1 : -1));
  return hits[0];
}

/**
 * dim_map values: a literal ("14d"), or "$key" for the native observation's one dimension value
 * (native dim_key `type=love` gives "love"), or "$name" for the native dimension called name. Native dimensions not named in dim_map are dropped.
 */
function resolveDims(rule: MapRule, native: NativeObs): string {
  const dm = rule.dim_map ?? {};
  const out: Record<string, string> = {};
  for (const [dim, v] of Object.entries(dm)) {
    if (v === '$key') {
      const vals = Object.values(parseDimKey(native.dimKey));
      if (vals.length !== 1) throw new Error(`${native.nativeName}: $key needs exactly one native dimension`);
      out[dim] = vals[0];
    } else if (v.startsWith('$')) {
      // "$window": the native dimension of that name (a native key with two dimensions).
      const x = parseDimKey(native.dimKey)[v.slice(1)];
      if (x === undefined) throw new Error(`${native.nativeName}: native key has no dimension ${v.slice(1)}`);
      out[dim] = x;
    } else out[dim] = v;
  }
  return dimKey(out);
}

export interface MapResult {
  mapped: CanonicalObs[];
  /** Native names with no active rule, or a rule with canonical = null. Still stored natively. */
  unmapped: string[];
}

export function mapObservations(obs: NativeObs[], rules: MapRule[], ctx: MapContext, metrics: MetricDef[]): MapResult {
  const unitOf = new Map(metrics.map((m) => [m.metric, m.unit]));
  const mapped: CanonicalObs[] = [];
  const unmapped = new Set<string>();
  for (const o of obs) {
    const rule = pick(rules, o.nativeName, ctx);
    if (!rule || rule.canonical === null) { unmapped.add(o.nativeName); continue; }
    if (!unitOf.has(rule.canonical)) throw new Error(`${o.nativeName}: unknown canonical metric ${rule.canonical}`);
    const scale = rule.scale ?? 1;
    mapped.push({
      metric: rule.canonical,
      dimKey: resolveDims(rule, o),
      period: o.period,
      periodStart: o.periodStart,
      value: o.availability === 'ok' && o.value !== null ? o.value * scale : null,
      availability: o.availability,
      reason: o.reason,
      quality: rule.quality ?? 'exact',
      currency: unitOf.get(rule.canonical) === 'currency' ? ctx.currency : undefined,
    });
  }
  return { mapped, unmapped: [...unmapped] };
}

/** Checks a map file against the registry. Returns problems, empty when fine. */
export function validateRules(rules: MapRule[], metrics: MetricDef[], dims: DimDef[]): string[] {
  const m = new Set(metrics.map((x) => x.metric));
  const d = new Set(dims.map((x) => x.dim));
  const problems: string[] = [];
  for (const r of rules) {
    const id = `${r.object_type}/${r.native_name}`;
    if (r.canonical !== null && !m.has(r.canonical)) problems.push(`${id}: unknown metric ${r.canonical}`);
    if (r.scale !== undefined && !(r.scale > 0)) problems.push(`${id}: scale must be above 0`);
    for (const dim of Object.keys(r.dim_map ?? {})) if (!d.has(dim)) problems.push(`${id}: unknown dimension ${dim}`);
    if (Object.keys(r.dim_map ?? {}).length > 3) problems.push(`${id}: more than 3 dimensions`);
  }
  return problems;
}
