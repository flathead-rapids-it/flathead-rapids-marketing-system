import { canonicalJson, fnv1a64 } from './hash.js';
import { READ_ON, sourceUrl } from './sources.js';
import { UNIVERSAL_SAFE_ZONE } from './safe.js';
import type { CheckId, Rule, RuleValue, SafeZone, Severity, SlotSpec, Tag } from './types.js';

export interface RuleOpts {
  core?: boolean;
  note?: string;
  /** Field name for per-field rules (copy_len, copy_chars). Becomes part of the rule id. */
  field?: string;
  /** Extra suffix when one check appears twice on a slot (e.g. duration:instream). */
  suffix?: string;
}

/** Make one rule. `source` is a key in SOURCES, or 'house'. */
export function rule(
  slotId: string,
  check: CheckId,
  severity: Severity,
  tag: Tag,
  source: string,
  value: RuleValue,
  o: RuleOpts = {},
): Rule {
  const tail = o.field ?? o.suffix;
  const url = sourceUrl(source);
  if (tag !== 'house' && !url) throw new Error(`rule ${slotId}#${check}: unknown source ${source}`);
  return {
    id: `${slotId}#${check}${tail ? ':' + tail : ''}`,
    check,
    severity,
    tag,
    value,
    source_url: tag === 'house' ? null : url,
    source: tag === 'house' ? 'house' : source,
    verified_on: READ_ON,
    core: o.core ?? false,
    ...(o.note ? { note: o.note } : {}),
  };
}

export function metaSafeZone(id: string, tag: Tag, source: string): SafeZone {
  return {
    id,
    tag,
    severity: 'warn',
    // 14% top, 35% bottom, 6% each side. Vendor wording: "consider leaving at least".
    box: { x: 0.06, y: 0.14, w: 0.88, h: 0.51 },
    source_url: sourceUrl(source),
    verified_on: READ_ON,
    note: 'vendor advice, not a rejection rule',
  };
}

export { UNIVERSAL_SAFE_ZONE };

/**
 * The hash covers what changes what is accepted: geometry, profile, and each rule's
 * check, severity, tag and value; each zone's box and severity. It leaves out source_url,
 * verified_on and notes, so re-reading a page does not mark variants stale.
 */
export function specHash(s: Omit<SlotSpec, 'spec_hash'>): string {
  return fnv1a64(
    canonicalJson({
      id: s.id,
      ratio: s.ratio,
      size: s.size,
      profile: s.profile,
      rules: s.rules.map((r) => ({ id: r.id, check: r.check, severity: r.severity, tag: r.tag, value: r.value })),
      zones: s.safe_zones.map((z) => ({ id: z.id, box: z.box, severity: z.severity })),
    }),
  );
}

export function slot(s: Omit<SlotSpec, 'spec_hash'>): SlotSpec {
  const ids = new Set<string>();
  for (const r of s.rules) {
    if (ids.has(r.id)) throw new Error(`duplicate rule id ${r.id}`);
    ids.add(r.id);
  }
  return { ...s, spec_hash: specHash(s) };
}

// --- shared house rules -------------------------------------------------------------------

/** Rules every video we render follows. House, warn: they are our encode contract, not a vendor's. */
export function houseVideoRules(id: string, size: { w: number; h: number }): Rule[] {
  return [
    rule(id, 'size_exact', 'warn', 'house', 'house', size),
    rule(id, 'pix_fmt', 'warn', 'house', 'house', 'yuv420p'),
    rule(id, 'sar', 'warn', 'house', 'house', '1:1'),
    rule(id, 'cfr', 'warn', 'house', 'house', true),
    rule(id, 'moov_first', 'warn', 'house', 'house', true),
    rule(id, 'audio_absent', 'warn', 'house', 'house', { when: 'audio_policy=none' }),
  ];
}

export function houseImageRules(id: string, size: { w: number; h: number }): Rule[] {
  return [rule(id, 'size_exact', 'warn', 'house', 'house', size)];
}

/** Optional personal-attribute lint on every text-bearing slot (warn only; our word list). */
export function lintRule(id: string): Rule {
  return rule(id, 'copy_lint', 'warn', 'house', 'house', true, {
    note: 'our own list; Meta and Google both limit what an ad may imply about the viewer',
  });
}
