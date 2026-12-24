/**
 * X creative upload (U1). Video only. Makes a media library entry and a NULLCAST ("Promoted-only") Tweet.
 * A nullcast Tweet is not on the public timeline and is not served to followers; it serves only when a promoted_tweets
 * object ties it to a line item, and this adapter never makes one. X has no PAUSED state for a Tweet: "paused" here
 * means "not attached to any line item".
 *
 * Flow (docs.x.com, read 2026-12-24; what is UNVERIFIED is listed in ads-U1-handover.md):
 *   POST api.x.com/2/media/upload/initialize   JSON {media_category:'amplify_video', media_type, total_bytes, additional_owners}
 *   POST api.x.com/2/media/upload/:id/append    JSON {media: base64, segment_index}   (segment <= 4 MB in JSON: we send 3 MiB raw)
 *   POST api.x.com/2/media/upload/:id/finalize  -> processing_info
 *   POST ads-api.x.com/12/accounts/:id/media_library  {media_key, media_category:'AMPLIFY_VIDEO', name}
 *   POST ads-api.x.com/12/accounts/:id/tweet    {text, media_keys, nullcast:true, as_user_id, name, video_title, video_description, video_cta}
 * No sleep in here: when X is still processing the video the call fails 'transient' with a wait, and the replay finds the
 * media again by its library name instead of uploading twice.
 */
import { AdsError, assertUploadable, creativeName, creativeUnitKey } from '@frys/ads-core';
import type { AdPlan, CallOp, CreativeVariant, PlatformRef, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative } from '@frys/ads-core';
import type { ReadContext } from '@frys/ads-core';
import type { XRequest } from './http.js';

const PLATFORM = 'x_ads' as const;
/** Tweet `name` is at most 80 characters (docs). The name tag stays whole. */
const TWEET_NAME_MAX = 80;
const SEGMENT = 3 * 1024 * 1024; // base64 of 3 MiB is 4 MiB: the JSON body limit
const MAX_SEGMENTS = 10_000; // segment_index maximum 9999 (docs)

export type XCall = (op: CallOp, plan_id: string | undefined, r: XRequest) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Only the 16:9 card-video slot: its ratio rule is vendor-stated (V). The 1:1 video slot is V too, but one is enough for
 * a plan. Image slots rest on S rules (3 MB, 800 px), so they stay valid_unverified and cannot be uploaded; the post video 9:16 slot is U.
 */
export const X_REQUIRED_SLOTS: SlotSpecRef[] = ['x.card.video_16x9'];
const UPLOADABLE = new Set(['x.card.video_16x9', 'x.card.video_1x1']);

export function xRequiredSlots(_plan: AdPlan): SlotSpecRef[] { return [...X_REQUIRED_SLOTS]; }

const refuse = (code: string, message: string): never => { throw new AdsError('refused', message, { platform: PLATFORM, code }); };
const idOf = (v: unknown, what: string): string => {
  if ((typeof v !== 'string' && typeof v !== 'number') || !/^\d{1,25}(_\d{1,25})?$/.test(String(v))) throw new AdsError('unknown', `X answered ${what} without a usable id`, { platform: PLATFORM });
  return String(v);
};
const b64 = (u: Uint8Array): string => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');

export interface XCreativeEnv { call: XCall; mediaOrigin: string; /** false for a sandbox account when no media origin was set: the default host is the live one. */ mediaLaneOk: boolean; account: (ctx: { account: { platform_account_id: string } }) => string }

export async function uploadXCreative(plan: AdPlan, v: CreativeVariant, ctx: UploadContext, env: XCreativeEnv): Promise<UploadedCreative> {
  assertUploadable(plan, v, ctx, xRequiredSlots(plan));
  if (v.media !== 'video' || !UPLOADABLE.has(v.slot)) refuse('unsupported_slot', `X upload is built for video slots ${[...UPLOADABLE].join(', ')} only`);
  if (v.mime !== 'video/mp4' && v.mime !== 'video/quicktime') refuse('bad_mime', 'X video must be mp4 or mov');
  if (!env.mediaLaneOk) refuse('media_lane_unknown', 'a sandbox X account has no known media upload host; set mediaBaseUrl on the adapter (UNVERIFIED which host sandbox uses)');
  const userId = ctx.credentials?.promotable_user_id;
  if (!userId || !/^\d{1,19}$/.test(userId)) refuse('no_promotable_user_id', 'the X secret needs a numeric promotable_user_id: the Tweet is made as that user');
  if (Math.ceil(v.size_bytes / SEGMENT) > MAX_SEGMENTS) refuse('too_big', 'file needs more than 10,000 segments');
  const name = creativeName(plan, v, TWEET_NAME_MAX);
  const unit = creativeUnitKey(v);
  const acct = env.account(ctx);
  const op = 'upload_creative' as const;
  const call = (r: XRequest) => env.call(op, plan.id, r);
  const ref = (id: string): PlatformRef => ({ platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: 'creative', platform_id: id, name, status: 'paused', unit_key: unit });
  const base = { creative: v.creative, slot: v.slot, spec_hash: v.spec_hash, plan_id: plan.id, name };

  // 1. Replay: a nullcast Tweet with this exact name exists. `name` is a case-insensitive prefix query; we compare exactly.
  const tweets = await call({ method: 'GET', path: `${acct}/tweets`, query: { tweet_type: 'PUBLISHED', timeline_type: 'NULLCAST', name, count: 200, user_id: userId }, category: 'reads' });
  const same = (Array.isArray(tweets?.data) ? tweets.data : []).filter((t: any) => t?.name === name); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (same.length > 1) refuse('duplicate_objects', `more than one Tweet carries the name ${name}; resolve by hand`);
  if (same[0]) { const r = ref(idOf(same[0].id_str ?? same[0].id, 'a Tweet lookup')); return { ...base, refs: [r], primary: r, platform_refs: {}, newly_created: false }; }

  const refs: PlatformRef[] = [];
  const platform_refs: Record<string, string> = {};

  // 2. Media: reuse a library entry made by an earlier attempt (found by name), else upload.
  const lib = await call({ method: 'GET', path: `${acct}/media_library`, query: { q: name, media_type: 'VIDEO', count: 50 }, category: 'reads' });
  const mine = (Array.isArray(lib?.data) ? lib.data : []).filter((m: any) => m?.name === name && m?.deleted !== true); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (mine.length > 1) refuse('duplicate_objects', `more than one media library entry carries the name ${name}; resolve by hand`);
  let mediaKey: string;
  let status: string | undefined;
  let waitS = 30;
  if (mine[0]) {
    mediaKey = idOf(mine[0].media_key, 'a media library lookup');
    status = String(mine[0].media_status ?? '');
  } else {
    const bytes = await ctx.readObject(v.storage_key);
    const init = await call({ method: 'POST', path: '2/media/upload/initialize', origin: env.mediaOrigin, json: { media_category: 'amplify_video', media_type: v.mime, total_bytes: bytes.byteLength, additional_owners: [userId] }, category: 'reads' });
    const uploadId = idOf(init?.data?.id, 'an upload initialize');
    for (let i = 0, at = 0; at < bytes.byteLength; i++, at += SEGMENT) {
      await call({ method: 'POST', path: `2/media/upload/${uploadId}/append`, origin: env.mediaOrigin, json: { media: b64(bytes.subarray(at, at + SEGMENT)), segment_index: i }, category: 'reads' });
    }
    const fin = await call({ method: 'POST', path: `2/media/upload/${uploadId}/finalize`, origin: env.mediaOrigin, category: 'reads' });
    const pi = fin?.data?.processing_info;
    if (pi?.state === 'failed') throw new AdsError('permanent', 'X could not process the video', { platform: PLATFORM, code: 'media_failed' });
    if (pi?.check_after_secs > 0) waitS = Number(pi.check_after_secs);
    const added = await call({ method: 'POST', path: `${acct}/media_library`, query: { media_key: uploadId, media_category: 'AMPLIFY_VIDEO', name, file_name: `${unit}.mp4` }, category: 'reads' });
    mediaKey = idOf(added?.data?.media_key, 'a media library add');
    const r = ref(mediaKey);
    refs.push(r);
    await ctx.onRef(r);
    status = added?.data?.media_status ? String(added.data.media_status) : pi && pi.state !== 'succeeded' ? 'PROCESSING' : 'TRANSCODE_COMPLETED';
  }
  platform_refs.x_media_key = mediaKey;
  if (status === 'TRANSCODE_FAILED') throw new AdsError('permanent', `X could not transcode ${mediaKey}`, { platform: PLATFORM, code: 'media_failed' });
  if (status !== 'TRANSCODE_COMPLETED') throw new AdsError('transient', `X is still processing ${mediaKey} (${status}); replay finds it by name`, { platform: PLATFORM, retryAfterS: waitS, code: 'media_processing' });

  // 3. The nullcast Tweet. Nothing here tells X to promote it.
  const text = (v.copy.primary_text ?? plan.creative.caption).slice(0, 280);
  const made = await call({
    method: 'POST', path: `${acct}/tweet`, category: 'reads',
    query: {
      text, media_keys: mediaKey, nullcast: true, as_user_id: userId, name,
      ...(v.copy.headline ? { video_title: v.copy.headline.slice(0, 70) } : {}),
      ...(v.copy.description ? { video_description: v.copy.description.slice(0, 200) } : {}),
      video_cta: 'VISIT_SITE', video_cta_value: plan.creative.landing_url,
    },
  });
  const tr = ref(idOf(made?.data?.id_str ?? made?.data?.id, 'a Tweet create'));
  refs.push(tr);
  await ctx.onRef(tr);
  return { ...base, refs, primary: tr, platform_refs, newly_created: true };
}

export async function readBackXCreative(up: UploadedCreative, ctx: ReadContext, env: XCreativeEnv): Promise<StoredCreative> {
  const userId = ctx.credentials?.promotable_user_id;
  const r = await env.call('read_back_creative', up.plan_id, { method: 'GET', path: `${env.account(ctx)}/tweets`, query: { tweet_ids: up.primary.platform_id, tweet_type: 'PUBLISHED', timeline_type: 'NULLCAST', ...(userId ? { user_id: userId } : {}) }, category: 'reads' });
  const t = (Array.isArray(r?.data) ? r.data : []).find((x: any) => String(x?.id_str ?? x?.id) === up.primary.platform_id); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!t) throw new AdsError('permanent', `Tweet ${up.primary.platform_id} not found among nullcast Tweets`, { platform: PLATFORM, code: 'not_found' });
  return {
    creative: up.creative, slot: up.slot, platform_id: String(t.id_str ?? t.id), name: String(t.name ?? ''), media: 'video',
    // no status: attachment state is not read. Not attached by construction (nothing here links it to an ad); shortcut: read it before a later slice attaches creatives.
    ...(typeof t.text === 'string' ? { copy: { primary_text: t.text } } : {}),
  };
}
