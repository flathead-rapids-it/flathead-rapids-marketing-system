/**
 * Creative upload types and checks (slice U1). Additive to the frozen AdsAdapter.
 * ads-core does not import @frys/ad-specs: slot and creative ids are opaque strings.
 * Rules every adapter's uploadCreative follows:
 *  - Same as create(): ctx.guard() before every platform call, ctx.onRef() after each object,
 *    PAUSED only, names carry the plan short id (use creativeName), replay never duplicates.
 *  - assertUploadable() first: only a variant with status 'valid' and consent 'clear' goes up.
 *    'valid_unverified' (the slot rests on an unverified rule) is refused.
 *  - Bytes come from ctx.readObject(storage_key) and go out through ctx.fetchBytes. Neither
 *    is a global; the executor injects both.
 */
import { createHash } from 'node:crypto';
import type { CreateContext, FetchResponse, PlatformRef } from './adapter.js';
import { AdsError } from './errors.js';
import type { AdPlan } from './plan.js';
import { planShortId } from './plan.js';
import { assertLane } from './support.js';

/** Opaque id of one stored variant (creative_variants.id). */
export type CreativeRef = string;
/** Opaque id of one slot, e.g. 'meta.ig_reels.video' (@frys/ad-specs). */
export type SlotSpecRef = string;

export interface CreativeVariant {
  creative: CreativeRef;
  slot: SlotSpecRef;
  /** Hash of the slot rules this variant was checked against. Part of the idempotency key. */
  spec_hash: string;
  /** creative_variants.status. Only 'valid' may be uploaded. */
  status: string;
  /** creative_masters.consent_state, read again at upload time. Only 'clear' may be uploaded. */
  consent_state: string;
  media: 'image' | 'video';
  /** S3 key under creatives/. */
  storage_key: string;
  poster_key?: string;
  mime: string;
  size_bytes: number;
  width: number;
  height: number;
  duration_ms?: number;
  /** Words chosen for this slot (headline, primary_text, ...). */
  copy: Readonly<Record<string, string>>;
  /** Platform ids kept on the variant so far, e.g. { youtube_video_id }. */
  platform_refs?: Readonly<Record<string, string>>;
}

export type BytesFetchFn = (url: string, init: { method: string; headers?: Record<string, string>; body: Uint8Array; signal?: AbortSignal }) => Promise<FetchResponse>;

export interface UploadContext extends CreateContext {
  /** Reads one S3 object by key. shortcut: whole object in memory, fine for ads files (<= 500 MB), stream when larger files are needed. */
  readObject: (key: string) => Promise<Uint8Array>;
  /** Same as fetch, with a binary body (multipart or chunk). */
  fetchBytes: BytesFetchFn;
}

export interface UploadedCreative {
  creative: CreativeRef;
  slot: SlotSpecRef;
  spec_hash: string;
  plan_id: string;
  /** Name carries the plan short id. */
  name: string;
  /** Every platform object made (asset, creative, YouTube video ...). ref_type 'creative'. All PAUSED or non-serving. */
  refs: PlatformRef[];
  /** The ref to attach to an ad: the platform creative / asset / media id. */
  primary: PlatformRef;
  /** Extra ids to keep on the variant, e.g. { youtube_video_id }. */
  platform_refs: Record<string, string>;
  /** false when found already existing (replay). */
  newly_created: boolean;
}

export interface StoredCreative {
  creative: CreativeRef;
  slot: SlotSpecRef;
  platform_id: string;
  name: string;
  media: 'image' | 'video';
  /**
   * Set ONLY when the adapter really read the attachment state of the object. Real adapters leave it out:
   * their creatives are 'not attached by construction' (nothing in this code links them to an ad), and a
   * constant 'paused' would be a check that can never fail. The executor checks it when present.
   */
  status?: 'paused' | 'unknown';
  /** Size the platform reports, when it does. */
  size_bytes?: number;
  /** Copy the platform holds, to compare with variant.copy. */
  copy?: Record<string, string>;
}

/** Lower-case alphanumeric unit key for a creative: 'cr' + 10 hex of (creative, spec_hash). */
export function creativeUnitKey(v: Pick<CreativeVariant, 'creative' | 'spec_hash'>): string {
  return `cr${createHash('sha256').update(`${v.creative}|${v.spec_hash}`).digest('hex').slice(0, 10)}`;
}

/** Platform object name for a creative: "<plan name> <slot> [fr:<short id>:<unit key>]". Tag kept whole. */
export function creativeName(plan: Pick<AdPlan, 'id' | 'name'>, v: Pick<CreativeVariant, 'creative' | 'spec_hash' | 'slot'>, maxLen = 100): string {
  const tag = ` [fr:${planShortId(plan.id)}:${creativeUnitKey(v)}]`;
  const room = Math.max(0, maxLen - tag.length);
  return `${`${plan.name.trim()} ${v.slot}`.slice(0, room).trimEnd()}${tag}`;
}

/**
 * Refuse before any platform call. Throws AdsError('refused') for: lane mismatch, a variant
 * that is not 'valid' (valid_unverified, blocked, stale, pending ...), consent not 'clear',
 * a key outside creatives/, a missing field, and a slot the plan does not need.
 */
export function assertUploadable(plan: AdPlan, v: CreativeVariant, ctx: Pick<CreateContext, 'account'>, requiredSlots?: readonly SlotSpecRef[]): void {
  assertLane(plan, ctx.account);
  const no = (code: string, message: string): never => { throw new AdsError('refused', message, { platform: plan.platform, code }); };
  if (!v.creative || !v.slot || !v.spec_hash) no('bad_variant', 'variant needs creative, slot and spec_hash');
  if (v.status !== 'valid') no(v.status === 'valid_unverified' ? 'variant_unverified' : 'variant_not_valid', `variant status is ${v.status}; only valid can be uploaded`);
  if (v.consent_state !== 'clear') no('consent_not_clear', `consent is ${v.consent_state}; only clear can be uploaded`);
  if (!/^creatives\/[^\s]+$/.test(v.storage_key) || v.storage_key.includes('..')) no('bad_storage_key', 'storage_key must be under creatives/');
  if (!(v.size_bytes > 0)) no('bad_size', 'size_bytes must be positive');
  if (requiredSlots && !requiredSlots.includes(v.slot)) no('slot_not_required', `slot ${v.slot} is not used by this plan`);
}
