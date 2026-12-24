/**
 * Plain data and rules for the Creatives pages. No React, no network: tests run it in node.
 * Shapes follow services/06-asset-studio/openapi/creatives.fixtures.json (slice V1).
 */
import { SLOTS, slotInfo, type Box, type Channel, type SlotInfo } from './slots';

export type Focal = { box: Box; source: 'faces' | 'manual' | 'auto' | string } | null;

export type Master = {
  id: string;
  objective_id: string | null;
  name: string;
  kind: 'video' | 'image' | 'carousel';
  media_version: number;
  copy_version: number;
  source: { kind: string; reel_render_id?: string; clean_render_id?: string; asset_id?: string } | null;
  source_version: string | null;
  focal: Focal;
  copy: Record<string, unknown>;
  audio_policy: 'none' | 'owned';
  consent_state: 'unknown' | 'clear' | 'blocked';
  status: string;
  created_at: string;
  updated_at: string;
};

export type Check = { id: string; rule: string; level: 'error' | 'warn'; ok: boolean; tag?: string; message: string };

export type VariantStatus = 'pending' | 'rendering' | 'rendered' | 'valid' | 'valid_unverified' | 'invalid' | 'blocked' | 'needs_upload' | 'failed';

export type Variant = {
  id: string;
  master_id: string;
  media_version: number;
  copy_version: number;
  slot_id: string;
  spec_version: string;
  spec_hash: string;
  status: VariantStatus;
  blocked_reason: string | null;
  stale_reason: 'spec_changed' | 'media_changed' | 'copy_changed' | null;
  profile: string | null;
  storage_key: string | null;
  poster_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  size_bytes: number | null;
  checks: Check[];
  error: string | null;
  created_at: string;
  updated_at: string;
};

/** Signed links for one variant (GET /creatives/:id/variants/:variantId). Null until a file exists. */
export type VariantFiles = { url: string | null; poster_url: string | null };

// ---- status words -------------------------------------------------------------------------------

export type Tone = 'good' | 'warn' | 'bad' | 'busy' | 'idle';
export type StatusView = { label: string; icon: string; tone: Tone; hint: string };

/** One chip per status: an icon and words, never colour alone. valid_unverified is its own state: the rules for that slot were not read on the vendor's page. */
export function statusView(v: Pick<Variant, 'status' | 'blocked_reason'> | null): StatusView {
  if (!v) return { label: 'Not made', icon: '–', tone: 'idle', hint: 'No file yet. Use Make ad sizes.' };
  switch (v.status) {
    case 'valid':
      return { label: 'Valid', icon: '✓', tone: 'good', hint: 'All required checks pass.' };
    case 'valid_unverified':
      return { label: 'Valid, rules unverified', icon: '≈', tone: 'warn', hint: 'Passes our checks, but this size’s rules were not confirmed on the channel’s own page. It cannot go live.' };
    case 'pending':
    case 'rendering':
    case 'rendered':
      return { label: 'Making', icon: '…', tone: 'busy', hint: 'The file is being made and checked.' };
    case 'invalid':
      return { label: 'Fix needed', icon: '!', tone: 'bad', hint: 'At least one required check fails.' };
    case 'blocked':
      return { label: 'Blocked', icon: '✕', tone: 'bad', hint: blockedText(v.blocked_reason) };
    case 'needs_upload':
      return { label: 'Needs upload', icon: '↑', tone: 'warn', hint: 'The file must be uploaded to the channel first.' };
    case 'failed':
      return { label: 'Failed', icon: '✕', tone: 'bad', hint: 'The file could not be made. Try Re-make.' };
    default:
      return { label: String(v.status), icon: '?', tone: 'idle', hint: '' };
  }
}

const BLOCKED: Record<string, string> = {
  consent_unknown: 'Photo or video consent is not confirmed yet.',
  consent_blocked: 'Consent is blocked for a person in this creative.',
  copy_too_long: 'A text is too long for this size.',
  music_rights: 'The Reel’s music cannot be used in paid ads.',
};
export const blockedText = (r: string | null | undefined): string => (r ? BLOCKED[r] ?? r.replace(/_/g, ' ') : 'Blocked.');

const STALE: Record<string, string> = {
  spec_changed: 'Out of date: the channel’s rules changed',
  media_changed: 'Out of date: the picture or video changed',
  copy_changed: 'Out of date: the words changed',
};
export const staleText = (r: Variant['stale_reason']): string | null => (r ? STALE[r] ?? 'Out of date' : null);

export type CheckView = { state: 'pass' | 'warn' | 'fail'; icon: string; label: string };
export function checkView(c: Check): CheckView {
  if (c.ok) return { state: 'pass', icon: '✓', label: 'Pass' };
  return c.level === 'error' ? { state: 'fail', icon: '✕', label: 'Fail' } : { state: 'warn', icon: '!', label: 'Warning' };
}

/** Fails first, then warnings, then passes; stable inside a group. */
export function sortChecks(cs: readonly Check[]): Check[] {
  const rank = (c: Check) => ({ fail: 0, warn: 1, pass: 2 })[checkView(c).state];
  return cs.map((c, i) => [c, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([c]) => c);
}
export const countChecks = (cs: readonly Check[]) => ({
  pass: cs.filter((c) => checkView(c).state === 'pass').length,
  warn: cs.filter((c) => checkView(c).state === 'warn').length,
  fail: cs.filter((c) => checkView(c).state === 'fail').length,
});

// ---- cards: one per slot ------------------------------------------------------------------------

export type Card = { slot: SlotInfo; variant: Variant | null; stale: string | null };

/** The row to show for a slot: the current one, else the newest out-of-date one (marked), else none. */
export function pickVariant(slotId: string, rows: readonly Variant[], master: Pick<Master, 'media_version' | 'copy_version'>): { variant: Variant | null; stale: string | null } {
  const mine = rows.filter((r) => r.slot_id === slotId).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const cur = mine.find((r) => !r.stale_reason && r.media_version === master.media_version);
  if (cur) return { variant: cur, stale: null };
  const old = mine[0];
  if (!old) return { variant: null, stale: null };
  return { variant: old, stale: staleText(old.stale_reason) ?? 'Out of date: the picture or video changed' };
}

/** Slots that make sense for a master: video masters make video slots, image masters make image slots. Logo and text slots are not files from a master. */
export const slotsForKind = (kind: Master['kind']): SlotInfo[] => SLOTS.filter((s) => (kind === 'video' ? s.kind === 'video' : s.kind === 'image'));

export function buildCards(master: Master, rows: readonly Variant[]): Card[] {
  const ids = new Set(slotsForKind(master.kind).map((s) => s.id));
  for (const r of rows) if (slotInfo(r.slot_id)) ids.add(r.slot_id);
  return SLOTS.filter((s) => ids.has(s.id)).map((slot) => ({ slot, ...pickVariant(slot.id, rows, master) }));
}

export type StatusFilter = 'all' | 'valid' | 'fix' | 'making' | 'todo';
export const STATUS_FILTERS: ReadonlyArray<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'valid', label: 'Valid' },
  { id: 'fix', label: 'Fix needed' },
  { id: 'making', label: 'Making' },
  { id: 'todo', label: 'Not made' },
];
export function statusGroup(c: Card): StatusFilter {
  const v = c.variant;
  if (!v) return 'todo';
  if (c.stale) return 'fix';
  if (v.status === 'valid' || v.status === 'valid_unverified') return 'valid';
  if (v.status === 'pending' || v.status === 'rendering' || v.status === 'rendered') return 'making';
  return 'fix';
}
export function filterCards(cards: readonly Card[], channel: string | null, status: string | null): Card[] {
  return cards.filter((c) => (!channel || c.slot.channel === channel) && (!status || status === 'all' || statusGroup(c) === status));
}
export type Group = { channel: Channel; cards: Card[] };
export function groupByChannel(cards: readonly Card[]): Group[] {
  const out: Group[] = [];
  for (const c of cards) {
    const g = out.find((x) => x.channel === c.slot.channel);
    if (g) g.cards.push(c);
    else out.push({ channel: c.slot.channel, cards: [c] });
  }
  return out;
}

/** Which slots "Make ad sizes" asks for: every card in view that has no current file (or whose file is out of date, failed or invalid is left to Re-make). */
export function slotsToMake(cards: readonly Card[]): string[] {
  return cards.filter((c) => !c.variant || (c.stale !== null)).map((c) => c.slot.id);
}

export const isBusy = (v: Variant | null): boolean => !!v && (v.status === 'pending' || v.status === 'rendering' || v.status === 'rendered');
export const anyBusy = (rows: readonly Variant[]): boolean => rows.some(isBusy);

// ---- approval gate --------------------------------------------------------------------------------

export type Gate = { ok: boolean; missing: Array<{ slot_id: string; label: string; status: string }> };
/**
 * Same rule as planCanGoLive in @frys/ad-specs: every required slot needs a CURRENT variant whose status is exactly `valid`.
 * valid_unverified and out-of-date rows never count. No required slots means nothing to approve.
 */
export function approvalGate(required: readonly string[], rows: readonly Variant[], master: Pick<Master, 'media_version' | 'copy_version'>): Gate {
  const missing = required
    .map((slot_id) => {
      const { variant, stale } = pickVariant(slot_id, rows, master);
      const ok = !!variant && !stale && variant.status === 'valid';
      return ok ? null : { slot_id, label: slotInfo(slot_id)?.label ?? slot_id, status: !variant ? 'not made' : stale ? 'out of date' : statusView(variant).label.toLowerCase() };
    })
    .filter((x): x is { slot_id: string; label: string; status: string } => x !== null);
  return { ok: required.length > 0 && missing.length === 0, missing };
}

// ---- ids and facts --------------------------------------------------------------------------------

export const hash8 = (h: string | null | undefined): string => (h ?? '').slice(0, 8);
export const mb = (bytes: number | null): string => (bytes == null ? '' : `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`);
export const secs = (ms: number | null): string => (ms == null ? '' : `${Math.round(ms / 1000)} s`);
export function facts(slot: SlotInfo, v: Variant | null): string {
  const size = v?.width && v?.height ? `${v.width}x${v.height}` : slot.w ? `${slot.w}x${slot.h}` : 'text';
  return [size, secs(v?.duration_ms ?? null), mb(v?.size_bytes ?? null)].filter(Boolean).join(', ');
}
export const fileName = (v: Variant): string => `${v.slot_id}-${v.width ?? 0}x${v.height ?? 0}-${hash8(v.spec_hash)}.${v.storage_key?.split('.').pop() ?? 'mp4'}`;

// ---- URL state ------------------------------------------------------------------------------------

export type Tab = 'master' | 'slots';
export const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'master', label: 'Master' },
  { id: 'slots', label: 'Ad sizes' },
];
export const parseTab = (v: string | null): Tab => (v === 'master' ? 'master' : 'slots');
/** A channel chip value from the URL: only known channels count; anything else shows all. */
export const parseChannel = (v: string | null): Channel | null => (SLOTS.some((s) => s.channel === v) ? (v as Channel) : null);
export const parseStatus = (v: string | null): StatusFilter | null => (STATUS_FILTERS.some((f) => f.id === v && v !== 'all') ? (v as StatusFilter) : null);
/** Slots a creative needs before it can be sent for approval, when no plan says otherwise. */
export const DEFAULT_NEEDED: Record<Master['kind'], string[]> = {
  video: ['meta.ig_reels.video', 'meta.ig_stories.video', 'meta.fb_stories.video'],
  image: ['meta.fb_feed.image_4x5', 'meta.ig_feed.image_4x5'],
  carousel: ['meta.fb_feed.image_4x5', 'meta.ig_feed.image_4x5'],
};
export const parseNeeded = (v: string | null, kind: Master['kind']): string[] => (v === null ? DEFAULT_NEEDED[kind] : v.split(',').filter((s) => !!slotInfo(s)));
export const parseFlag = (v: string | null): boolean => v === '1';
