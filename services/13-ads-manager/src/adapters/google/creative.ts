/**
 * Google creative upload (U1). Makes ASSETS only: an image asset (bytes) or, for video, a YouTube video asset that
 * points at a YouTube video uploaded through ./youtube: PRIVATE first, unlisted only after the asset exists, deleted if the create fails (review M5). No ad is made and nothing is linked to a campaign or ad group,
 * so nothing can serve. An asset has no PAUSED state; "paused" here means "not linked to any ad".
 *
 * Demand Gen has no asset groups (those are Performance Max): its ads (demandGenVideoResponsiveAd, demandGenMultiAssetAd)
 * link assets in the ad group. Making that ad is NOT in this slice; the asset ids returned here are what it will link.
 *
 * Calls (each preceded by ctx.guard()): GAQL search of asset by name (replay), GoogleAdsService.Mutate with one
 * assetOperation create (partialFailure=false). Video first goes up through YouTubeUploader (own guard call, own quota).
 */
import { AdsError, assertUploadable, creativeName, creativeUnitKey } from '@frys/ads-core';
import type { AdPlan, CallOp, CreativeVariant, PlatformRef, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative } from '@frys/ads-core';
import type { ReadContext } from '@frys/ads-core';
import type { Json } from './api.js';
import { YouTubeUploader } from './youtube/index.js';

const PLATFORM = 'google_ads' as const;
const ASSET_NAME_MAX = 100; // our own cap; Google's real limit was not read (UNVERIFIED)

/**
 * Slots whose core rules are vendor-stated (V), so they can reach 'valid': two images and the logo. A video slot is added only
 * for a video_views plan (it costs a YouTube upload from the 100 per day).
 */
export function googleRequiredSlots(plan: AdPlan): SlotSpecRef[] {
  const base = ['google.dg.image_191x100', 'google.dg.image_1x1', 'google.dg.logo_1x1'];
  return plan.objective_type === 'video_views' ? [...base, 'google.dg.video_16x9'] : base;
}

export interface GoogleCreativeEnv {
  /** ctx.guard() then one Ads API request; same as the adapter's own helper. */
  call: (ctx: UploadContext | ReadContext, op: CallOp, planId: string, path: string, body: Json, ops: number, mutating: boolean) => Promise<Json>;
  /** ctx.guard() then GAQL. */
  query: (ctx: UploadContext | ReadContext, op: CallOp, planId: string, cid: string, gaql: string) => Promise<Json[]>;
  /** Customer id plus the sandbox/production lane check (one lookup, cached). */
  customer: (ctx: UploadContext | ReadContext, op: CallOp, planId: string) => Promise<{ cid: string }>;
  youtube: YouTubeUploader;
}

const refuse = (code: string, message: string): never => { throw new AdsError('refused', message, { platform: PLATFORM, code }); };
const gaqlString = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const b64 = (u: Uint8Array): string => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');
const assetIdOf = (rn: unknown): string => {
  const id = String(rn ?? '').split('/').pop() ?? '';
  // A 200 without an asset id means we cannot tell what was made: never retry blind.
  if (!/^\d{1,20}$/.test(id)) throw new AdsError('unknown', 'Google answered an asset create without a resource name', { platform: PLATFORM });
  return id;
};

export async function uploadGoogleCreative(plan: AdPlan, v: CreativeVariant, ctx: UploadContext, env: GoogleCreativeEnv): Promise<UploadedCreative> {
  assertUploadable(plan, v, ctx, googleRequiredSlots(plan));
  if (!v.slot.startsWith('google.dg.')) refuse('not_a_google_slot', `slot ${v.slot} is not a Google Demand Gen slot`);
  const isVideo = v.media === 'video';
  if (isVideo && !/^video\//.test(v.mime)) refuse('bad_mime', 'a video variant needs a video/* MIME type');
  if (!isVideo && v.mime !== 'image/jpeg' && v.mime !== 'image/png') refuse('bad_mime', 'Google images must be jpg or png');
  const name = creativeName(plan, v, ASSET_NAME_MAX);
  const unit = creativeUnitKey(v);
  const { cid } = await env.customer(ctx, 'upload_creative', plan.id);
  const ref = (id: string, label = name): PlatformRef => ({ platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: 'creative', platform_id: id, name: label, status: 'paused', unit_key: unit });
  const base = { creative: v.creative, slot: v.slot, spec_hash: v.spec_hash, plan_id: plan.id, name };

  // Replay: an asset with this exact name exists.
  const rows = await env.query(ctx, 'upload_creative', plan.id, cid, `SELECT asset.resource_name, asset.id, asset.name, asset.type FROM asset WHERE asset.name = ${gaqlString(name)}`);
  if (rows.length > 1) refuse('duplicate_objects', `more than one asset carries the name ${name}; resolve by hand`);
  if (rows[0]) {
    const r = ref(String(rows[0].asset?.id ?? assetIdOf(rows[0].asset?.resourceName)));
    if (isVideo && v.platform_refs?.youtube_video_id) await env.youtube.setUnlisted(ctx, v.platform_refs.youtube_video_id); // an earlier try may have stopped before the switch
    return { ...base, refs: [r], primary: r, platform_refs: v.platform_refs?.youtube_video_id ? { youtube_video_id: v.platform_refs.youtube_video_id } : {}, newly_created: false };
  }

  const refs: PlatformRef[] = [];
  const platform_refs: Record<string, string> = {};
  let asset: Json;
  let uploadedHere: string | undefined; // a video this call made: ours to delete when the asset fails
  if (isVideo) {
    // The video must be on YouTube first. Reuse the id the variant already carries; otherwise upload (PRIVATE) and record it at once.
    let ytId = v.platform_refs?.youtube_video_id;
    if (!ytId) {
      await ctx.guard({ op: 'upload_creative', platform: PLATFORM, plan_id: plan.id });
      const bytes = await ctx.readObject(v.storage_key);
      ytId = await env.youtube.uploadPrivate(ctx, { title: name, description: v.copy.description ?? plan.creative.caption, bytes, mime: v.mime });
      uploadedHere = ytId;
      const yr = ref(ytId, `YouTube ${ytId} (private)`);
      refs.push(yr);
      await ctx.onRef(yr);
    }
    platform_refs.youtube_video_id = ytId;
    asset = { name, youtubeVideoAsset: { youtubeVideoId: ytId } };
  } else {
    const bytes = await ctx.readObject(v.storage_key);
    asset = { name, imageAsset: { data: b64(bytes) } };
  }

  let ar: PlatformRef;
  try {
    const res = await env.call(ctx, 'upload_creative', plan.id, `/customers/${cid}/googleAds:mutate`, { mutateOperations: [{ assetOperation: { create: asset } }], partialFailure: false }, 1, true);
    ar = ref(assetIdOf(res.mutateOperationResponses?.[0]?.assetResult?.resourceName));
  } catch (e) {
    // 'unknown' = the asset may exist and point at the video: keep it (private is safe). Any other failure: nothing uses the video, delete it.
    if (uploadedHere && !(e instanceof AdsError && e.kind === 'unknown')) {
      try {
        await env.youtube.deleteVideo(ctx, uploadedHere);
        await ctx.onRef(ref(uploadedHere, `YouTube ${uploadedHere} (deleted)`));
      } catch { /* the video stays private and its ref stays on the plan; the owner removes it in YouTube Studio */ }
    }
    throw e;
  }
  refs.push(ar);
  await ctx.onRef(ar);
  // The asset exists: now the video may become unlisted. If this fails the video stays private (safe) and the create fails loudly.
  if (isVideo) await env.youtube.setUnlisted(ctx, platform_refs.youtube_video_id!);
  return { ...base, refs, primary: ar, platform_refs, newly_created: true };
}

export async function readBackGoogleCreative(up: UploadedCreative, ctx: ReadContext, env: GoogleCreativeEnv): Promise<StoredCreative> {
  const { cid } = await env.customer(ctx, 'read_back_creative', up.plan_id);
  if (!/^\d{1,20}$/.test(up.primary.platform_id)) refuse('bad_asset_id', 'asset id must be numeric');
  const rows = await env.query(ctx, 'read_back_creative', up.plan_id, cid, `SELECT asset.id, asset.name, asset.type, asset.youtube_video_asset.youtube_video_id FROM asset WHERE asset.id = ${up.primary.platform_id}`);
  const a = rows[0]?.asset;
  if (!a) throw new AdsError('permanent', `Google asset ${up.primary.platform_id} was not found`, { platform: PLATFORM, code: 'not_found' });
  return {
    creative: up.creative, slot: up.slot, platform_id: String(a.id), name: String(a.name ?? ''),
    media: a.type === 'YOUTUBE_VIDEO' ? 'video' : 'image',
    // no status: attachment state is not read. Not attached by construction (nothing here links it to an ad); shortcut: read it before a later slice attaches creatives.
  };
}

