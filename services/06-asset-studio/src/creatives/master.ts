// Creative masters: the words the API accepts, the checks on a master body, and which edits count as media or copy.
// Pure code. No database, no AWS.

export const KINDS = ['video', 'image', 'carousel'] as const;
export const MASTER_STATUSES = ['draft', 'ready', 'archived'] as const;
export const AUDIO_POLICIES = ['none', 'owned'] as const;
export const CONSENT_STATES = ['unknown', 'clear', 'blocked'] as const;
export const FOCAL_SOURCES = ['faces', 'labels', 'manual', 'default'] as const;
export const VARIANT_STATUSES = ['pending', 'rendering', 'rendered', 'valid', 'valid_unverified', 'invalid', 'blocked', 'needs_upload', 'failed'] as const;
export const STALE_REASONS = ['spec_changed', 'media_changed', 'copy_changed'] as const;
export const BLOCKED_CONSENT = { unknown: 'consent_unknown', blocked: 'consent_blocked' } as const;

export type Kind = (typeof KINDS)[number];
export type ConsentState = (typeof CONSENT_STATES)[number];

/** Fields whose change changes pixels. A change bumps media_version, clears consent and stales every file. */
export const MEDIA_FIELDS = ['source', 'source_version', 'focal', 'logo_asset_id', 'overlays', 'audio_policy', 'audio_asset_id', 'asset_ids', 'ai_generated_assets'] as const;
/** Fields whose change changes only words. A change bumps copy_version; files are re-checked, not re-rendered. */
export const COPY_FIELDS = ['copy'] as const;
/** Fields that change neither. */
export const PLAIN_FIELDS = ['name', 'objective_id', 'status'] as const;

/**
 * What a consent checker looks at: every asset resolved from the master's source, its logo and its asset_ids (review M1).
 * A Reel source holds no asset ids of its own, so the caller passes the Reel's assets as `fromReel`.
 * An empty set can never be 'clear': nothing was looked at.
 */
export type ConsentInput = { master_id: string; asset_ids: string[] };

export function consentInputFor(m: { id: string; source?: any; logo_asset_id?: string | null; asset_ids?: string[] | null }, fromReel: string[] = []): ConsentInput {
  const s = m.source ?? {};
  const ids = [...fromReel, s.asset_id, ...(Array.isArray(s.asset_ids) ? s.asset_ids : []), m.logo_asset_id, ...(m.asset_ids ?? [])];
  return { master_id: m.id, asset_ids: [...new Set(ids.filter(isUuid))] };
}

/** Wrap a checker's answer: an empty input is 'unknown', whatever the checker said. */
export const consentForInput = (input: ConsentInput, answer: ConsentState): ConsentState => (input.asset_ids.length === 0 ? 'unknown' : answer);

export const MAX_OVERLAYS = 20;
export const MAX_CAROUSEL = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const frac = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;

/** The consent state that follows a check answer. Anything but a clean 'clear' or 'blocked' is 'unknown' (fail closed). */
export const consentFrom = (answer: unknown): ConsentState => (answer === 'clear' || answer === 'blocked' ? answer : 'unknown');

/** The status and reason a new variant row starts with, given the master's consent. */
export function startState(consent: string): { status: 'pending' | 'blocked'; blocked_reason: string | null } {
  if (consent === 'clear') return { status: 'pending', blocked_reason: null };
  return { status: 'blocked', blocked_reason: consent === 'blocked' ? BLOCKED_CONSENT.blocked : BLOCKED_CONSENT.unknown };
}

/** Problems with a master body. partial = a PATCH (only the fields sent are checked). Empty list = fine. */
export function masterProblems(b: any, partial: boolean, kindOverride?: string): string[] {
  const p: string[] = [];
  if (!isObj(b)) return ['body must be an object'];
  const has = (k: string) => b[k] !== undefined;
  if (!partial || has('name')) if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 200) p.push('name must be 1 to 200 characters');
  if (!partial || has('kind')) if (!KINDS.includes(b.kind)) p.push(`kind must be one of ${KINDS.join(', ')}`);
  if (partial && has('kind')) p.push('kind cannot be changed');
  if (has('objective_id') && b.objective_id !== null && !isUuid(b.objective_id)) p.push('objective_id must be a UUID or null');
  if (has('status') && !MASTER_STATUSES.includes(b.status)) p.push(`status must be one of ${MASTER_STATUSES.join(', ')}`);
  if (has('audio_policy') && !AUDIO_POLICIES.includes(b.audio_policy)) p.push('audio_policy must be none or owned');
  if (b.audio_policy === 'owned' && !isUuid(b.audio_asset_id)) p.push('audio_asset_id is needed when audio_policy is owned');
  for (const k of ['logo_asset_id', 'audio_asset_id']) if (has(k) && b[k] !== null && !isUuid(b[k])) p.push(`${k} must be a UUID or null`);
  if (has('ai_generated_assets') && typeof b.ai_generated_assets !== 'boolean') p.push('ai_generated_assets must be true or false');

  if (!partial || has('source')) {
    const s = b.source;
    const kind = kindOverride ?? b.kind;
    if (!isObj(s)) p.push('source must be an object');
    else if (s.kind === 'reel') {
      if (!isUuid(s.reel_render_id)) p.push('source.reel_render_id must be a UUID');
      if (s.clean_render_id !== undefined && !isUuid(s.clean_render_id)) p.push('source.clean_render_id must be a UUID');
      if (kind !== undefined && kind !== 'video') p.push('a Reel source needs kind video');
      // The Reel version is stored, so the check can tell the Reel changed. A copy of the photo list would go stale.
      if (typeof b.source_version !== 'string' || !b.source_version) p.push('source_version is needed for a Reel source');
      if (b.asset_ids != null) p.push('asset_ids must be left out for a Reel source: the assets are read from the Reel');
    } else if (s.kind === 'clip') {
      if (!isUuid(s.asset_id)) p.push('source.asset_id must be a UUID');
      if (!Number.isInteger(s.start_ms) || !Number.isInteger(s.end_ms) || s.start_ms < 0 || s.end_ms <= s.start_ms) p.push('source.start_ms and end_ms must be whole numbers, end after start');
      if (kind !== undefined && kind !== 'video') p.push('a clip source needs kind video');
    } else if (s.kind === 'photo') {
      if (!isUuid(s.asset_id)) p.push('source.asset_id must be a UUID');
      if (kind !== undefined && kind !== 'image') p.push('a photo source needs kind image');
    } else if (s.kind === 'photos') {
      if (!Array.isArray(s.asset_ids) || s.asset_ids.length < 2 || s.asset_ids.length > MAX_CAROUSEL || !s.asset_ids.every(isUuid)) p.push(`source.asset_ids must be 2 to ${MAX_CAROUSEL} UUIDs`);
      if (kind !== undefined && kind !== 'carousel') p.push('a photos source needs kind carousel');
    } else p.push('source.kind must be reel, clip, photo or photos');
  }

  if (has('focal') && b.focal !== null) {
    const f = b.focal;
    const box = f?.box;
    if (!isObj(box) || !frac(box.x) || !frac(box.y) || !frac(box.w) || !frac(box.h) || box.w <= 0 || box.h <= 0 || box.x + box.w > 1.0001 || box.y + box.h > 1.0001) p.push('focal.box must be x, y, w, h as fractions inside the frame');
    if (!FOCAL_SOURCES.includes(f?.source)) p.push(`focal.source must be one of ${FOCAL_SOURCES.join(', ')}`);
  }
  if (has('overlays') && (!Array.isArray(b.overlays) || b.overlays.length > MAX_OVERLAYS)) p.push(`overlays must be a list of at most ${MAX_OVERLAYS}`);
  if (has('asset_ids') && b.asset_ids !== null && (!Array.isArray(b.asset_ids) || !b.asset_ids.every(isUuid))) p.push('asset_ids must be a list of UUIDs');
  if (has('copy')) p.push(...copyProblems(b.copy));
  return p;
}

const COPY_LISTS: Record<string, number> = { headlines: 5, long_headlines: 5, descriptions: 5, primary_texts: 5 };
/** Author-written candidates are kept whole. Length against a slot is judged later by @frys/ad-specs, so only the outer limits are here. */
export function copyProblems(c: any): string[] {
  const p: string[] = [];
  if (!isObj(c)) return ['copy must be an object'];
  if (c.business_name !== undefined && (typeof c.business_name !== 'string' || c.business_name.length > 25)) p.push('copy.business_name must be text of 25 characters or fewer');
  for (const [k, max] of Object.entries(COPY_LISTS)) {
    const v = c[k];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.length > max || !v.every((s) => typeof s === 'string' && s.length > 0 && s.length <= 300)) p.push(`copy.${k} must be at most ${max} texts of 1 to 300 characters`);
  }
  for (const k of ['cta', 'landing_url', 'language']) if (c[k] !== undefined && typeof c[k] !== 'string') p.push(`copy.${k} must be text`);
  if (c.landing_url && !/^https?:\/\//i.test(c.landing_url)) p.push('copy.landing_url must start with http:// or https://');
  if (c.utm !== undefined && !isObj(c.utm)) p.push('copy.utm must be an object');
  return p;
}
