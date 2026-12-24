import { countText, overBy } from './copy.js';
import { boxInside } from './safe.js';
import { slotConfidence } from './slots.js';
import type { Box, CheckId, Rule, Severity, SlotSpec, Tag } from './types.js';

/**
 * planChecks: pure checks on the PLAN (copy, overlay geometry, audio policy, age, duration, YouTube state).
 * Browser-safe: no I/O, no clock (the caller passes `now`).
 * File checks (size, codec, fps, bitrate, edit list ...) are in filechecks.ts as types only; V4 implements them.
 */

export type CopyValue = string | string[];

export interface PlanInput {
  /** Chosen copy per field name, e.g. { headline: ['Join us', ...], primary_text: '...' }. */
  copy?: Record<string, CopyValue | undefined>;
  /** Overlay boxes as fractions of this slot's frame. Omit to skip overlay_in_safe. */
  overlays?: Box[];
  /** Fails closed: anything but 'none' or 'owned' (including missing) is blocked on slots with an audio_rights rule. */
  audio_policy?: 'none' | 'owned' | 'meta_catalog' | string;
  /** Length of the planned video. Omit to skip duration. */
  duration_ms?: number;
  /** Google video slots need a YouTube video id and a public or unlisted video. */
  youtube_video_id?: string | null;
  youtube_privacy?: 'public' | 'unlisted' | 'private' | string;
  /** TikTok Spark Ads take their caption from the organic post. */
  tiktok_spark?: boolean;
}

export interface PlanOptions {
  /** Today, YYYY-MM-DD, from the caller. Omit to skip spec_fresh. */
  now?: string;
  /** Rules older than this many days get a spec_fresh warning. Default 90. */
  freshDays?: number;
  /**
   * Default false: a rule whose input is missing (duration_ms, overlays, now, youtube_privacy) is skipped.
   * True: it fails instead, at the rule's own severity (spec_fresh: warn), so a caller that forgot an input is seen.
   */
  strict?: boolean;
}

export interface CheckResult {
  id: CheckId;
  rule: string | null;
  level: Severity;
  ok: boolean;
  tag: Tag;
  message: string;
  evidence?: string | number;
}

export type SlotStatus = 'blocked' | 'needs_upload' | 'invalid' | 'valid_unverified' | 'valid';

const PERSONAL = [
  /\byour (child|children|son|daughter|kid|kids|boy|girl)\b/i,
  /\bare you (a |an )?(parent|mom|mum|mother|dad|father)\b/i,
  /\byou(?:'re| are) (\d{1,2}|over \d+|under \d+)\b/i,
  /\bfor (moms|dads|parents) (of|with)\b/i,
];

function items(v: CopyValue | undefined): string[] {
  if (v === undefined) return [];
  return (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x.trim() !== '');
}

function res(r: Rule | null, check: CheckId, ok: boolean, message: string, evidence?: string | number): CheckResult {
  return {
    id: check,
    rule: r?.id ?? null,
    level: r?.severity ?? 'error',
    ok,
    tag: r?.tag ?? 'house',
    message,
    ...(evidence !== undefined ? { evidence } : {}),
  };
}

function v<T>(r: Rule): T {
  return r.value as unknown as T;
}

function daysBetween(a: string, b: string): number {
  return Math.floor((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

export function planChecks(slot: SlotSpec, input: PlanInput, opts: PlanOptions = {}): CheckResult[] {
  const out: CheckResult[] = [];
  const copy = input.copy ?? {};

  for (const r of slot.rules) {
    switch (r.check) {
      case 'copy_len': {
        const x = v<{ field: string; max: number; maxItems?: number; linkWeight?: number; unlessSpark?: boolean }>(r);
        if (x.unlessSpark && input.tiktok_spark) break;
        const list = items(copy[x.field]);
        const cnt = { linkWeight: x.linkWeight };
        for (const text of list) {
          const n = countText(text, cnt);
          out.push(
            res(r, 'copy_len', n <= x.max, n <= x.max ? `${x.field} is ${n} of ${x.max}` : `${x.field} is ${overBy(text, x.max, cnt)} over ${x.max} (${n} characters)`, n),
          );
        }
        if (x.maxItems !== undefined && list.length > x.maxItems)
          out.push(res(r, 'copy_len', false, `${x.field}: ${list.length} given, at most ${x.maxItems}`, list.length));
        break;
      }
      case 'copy_required': {
        const x = v<{ fields: string[]; oneHeadlineMax?: number }>(r);
        for (const f of x.fields) {
          const has = items(copy[f]).length > 0;
          out.push(res(r, 'copy_required', has, has ? `${f} given` : `${f} is required`));
        }
        if (x.oneHeadlineMax !== undefined) {
          const ok = items(copy.headline).some((h) => countText(h) <= x.oneHeadlineMax!);
          out.push(res(r, 'copy_required', ok, ok ? `a headline of ${x.oneHeadlineMax} or fewer exists` : `at least one headline must be ${x.oneHeadlineMax} characters or fewer`));
        }
        break;
      }
      case 'copy_chars': {
        const x = v<{ field: string; forbid: string[]; unlessSpark?: boolean }>(r);
        if (x.unlessSpark && input.tiktok_spark) break;
        for (const text of items(copy[x.field])) {
          const bad: string[] = [];
          if (x.forbid.includes('url') && /\bhttps?:\/\/|\bwww\./i.test(text)) bad.push('a link');
          if (x.forbid.includes('@') && text.includes('@')) bad.push('@');
          if (x.forbid.includes('#') && text.includes('#')) bad.push('#');
          out.push(res(r, 'copy_chars', bad.length === 0, bad.length ? `${x.field} must not contain ${bad.join(', ')}` : `${x.field} has no link, @ or #`));
        }
        break;
      }
      case 'copy_lint': {
        for (const [field, val] of Object.entries(copy)) {
          for (const text of items(val)) {
            const hit = PERSONAL.find((p) => p.test(text));
            if (hit) out.push(res(r, 'copy_lint', false, `${field} may imply something about the viewer ("${text.match(hit)?.[0]}")`));
          }
        }
        break;
      }
      case 'audio_rights': {
        const allowed = v<{ allowed: string[] }>(r).allowed;
        const p = input.audio_policy;
        const ok = typeof p === 'string' && allowed.includes(p);
        out.push(res(r, 'audio_rights', ok, ok ? `audio is ${p}` : p === undefined ? 'audio rights unknown: blocked until the audio is none or owned' : `audio "${p}" cannot be used in a paid ad`, p ?? 'unknown'));
        break;
      }
      case 'duration': {
        if (input.duration_ms === undefined) {
          if (opts.strict) out.push(res(r, 'duration', false, 'length not given: cannot check the duration limit'));
          break;
        }
        const x = v<{ minMs?: number; maxMs?: number }>(r);
        const d = input.duration_ms;
        const ok = (x.minMs === undefined || d >= x.minMs) && (x.maxMs === undefined || d <= x.maxMs);
        out.push(res(r, 'duration', ok, ok ? `length ${(d / 1000).toFixed(1)} s is in range` : `length ${(d / 1000).toFixed(1)} s is outside ${x.minMs !== undefined ? x.minMs / 1000 : 0} to ${x.maxMs !== undefined ? x.maxMs / 1000 : 'no limit'} s`, d));
        break;
      }
      case 'youtube_ready': {
        const allowed = v<{ privacy: string[] }>(r).privacy;
        const has = !!input.youtube_video_id;
        if (has && input.youtube_privacy === undefined) {
          // Unknown privacy is not a pass. A warn (not an error) because the private-only reading is an inference; strict makes it an error.
          const c = res(r, 'youtube_ready', false, 'YouTube privacy is unknown: check the video is public or unlisted');
          out.push(opts.strict ? c : { ...c, level: 'warn' });
          break;
        }
        const priv = input.youtube_privacy === undefined || allowed.includes(input.youtube_privacy);
        out.push(res(r, 'youtube_ready', has && priv, !has ? 'needs a YouTube video id: upload the video to YouTube first' : !priv ? 'the YouTube video must be public or unlisted' : 'YouTube video ready'));
        break;
      }
      default:
        break;
    }
  }

  if (input.overlays) {
    for (const z of slot.safe_zones) {
      input.overlays.forEach((o, i) => {
        const ok = boxInside(o, z.box);
        out.push({
          id: 'overlay_in_safe',
          rule: `${slot.id}#safe:${z.id}`,
          level: z.severity,
          ok,
          tag: z.tag,
          message: ok ? `overlay ${i + 1} is inside the ${z.id} safe box` : `overlay ${i + 1} is outside the ${z.id} safe box`,
        });
      });
    }
  }

  if (!input.overlays && opts.strict) {
    for (const z of slot.safe_zones)
      out.push({
        id: 'overlay_in_safe',
        rule: `${slot.id}#safe:${z.id}`,
        level: z.severity,
        ok: false,
        tag: z.tag,
        message: `overlays not given: cannot check the ${z.id} safe box`,
      });
  }

  if (!opts.now && opts.strict) {
    out.push({ id: 'spec_fresh', rule: null, level: 'warn', ok: false, tag: 'house', message: 'today not given: cannot check how old the spec is' });
  }

  if (opts.now) {
    const max = opts.freshDays ?? 90;
    const oldest = slot.rules.filter((r) => r.core).reduce<string | null>((a, r) => (a === null || r.verified_on < a ? r.verified_on : a), null);
    if (oldest) {
      const age = daysBetween(oldest, opts.now);
      out.push({
        id: 'spec_fresh',
        rule: null,
        level: 'warn',
        ok: age <= max,
        tag: 'house',
        message: age <= max ? `spec read ${age} days ago` : `spec was last read ${age} days ago (limit ${max}); re-read the vendor page`,
        evidence: age,
      });
    }
  }
  return out;
}

/** Plan-wide check: ads target adults. House rule from the owner (ads-geo D7). Fails closed when age_min is missing. */
export function ageCheck(age_min: number | undefined): CheckResult {
  const ok = typeof age_min === 'number' && age_min >= 18;
  return {
    id: 'minors_age',
    rule: 'plan#minors_age',
    level: 'error',
    ok,
    tag: 'house',
    message: ok ? `age_min is ${age_min}` : age_min === undefined ? 'age_min is missing: ads target adults (18 or more)' : `age_min ${age_min} is under 18: needs the owner`,
    evidence: age_min ?? 'missing',
  };
}

const BLOCKING: ReadonlySet<CheckId> = new Set<CheckId>(['audio_rights', 'minors_age']);

/**
 * One status for a slot from plan checks plus (optionally) file checks.
 *  blocked           rights or age failed.
 *  needs_upload      Google video not on YouTube yet.
 *  invalid           another error check failed.
 *  valid_unverified  no error failed, but the slot's core rules are S or U. Cannot go live.
 *  valid             no error failed and every core rule is vendor-stated.
 */
export function slotStatus(slot: SlotSpec, checks: readonly CheckResult[]): SlotStatus {
  const failed = checks.filter((c) => !c.ok && c.level === 'error');
  if (failed.some((c) => BLOCKING.has(c.id))) return 'blocked';
  if (failed.some((c) => c.id === 'youtube_ready') && failed.every((c) => c.id === 'youtube_ready')) return 'needs_upload';
  if (failed.length) return 'invalid';
  return slotConfidence(slot) === 'verified' ? 'valid' : 'valid_unverified';
}

/** Only `valid` may go live. A slot on unverified specs never can, whatever a person clicks. */
export function canGoLive(status: SlotStatus): boolean {
  return status === 'valid';
}

export interface PlanGate {
  ok: boolean;
  reasons: string[];
}

/** Gate for an ad plan: every chosen slot must be `valid`. At least one slot is required. */
export function planCanGoLive(slots: ReadonlyArray<{ slot_id: string; status: SlotStatus }>): PlanGate {
  if (slots.length === 0) return { ok: false, reasons: ['no creative slot chosen'] };
  const reasons = slots.filter((s) => !canGoLive(s.status)).map((s) => `${s.slot_id} is ${s.status}`);
  return { ok: reasons.length === 0, reasons };
}
