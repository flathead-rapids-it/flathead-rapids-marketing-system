/**
 * TikTok creative upload (U1). Video only. Puts one file in the advertiser's creative library. A library video is not an
 * ad: it has no status, serves nowhere and costs nothing until an ad uses it, and this adapter never makes an ad.
 * So "paused" here means "not attached to any ad".
 *
 * Flow (UNVERIFIED, from memory of the v1.3 docs; the doc pages were not readable, see ads-tiktok-handover.md):
 *   GET  file/video/ad/search/   filtering {video_name}   replay lookup, compared locally on file_name
 *   POST file/video/ad/upload/   multipart: advertiser_id, upload_type=UPLOAD_BY_FILE, video_signature (md5), file_name, video_file
 *   GET  file/video/ad/info/     video_ids=[id]          read back
 * The copy (caption, display name) belongs to the ad, so it is not sent here.
 */
import { createHash } from 'node:crypto';
import { AdsError, assertUploadable, creativeName, creativeUnitKey } from '@frys/ads-core';
import type { AdPlan, CallOp, CreativeVariant, PlatformRef, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative, ReadContext } from '@frys/ads-core';
import type { TikTokRequest } from './http.js';

const PLATFORM = 'tiktok_ads' as const;
export const TIKTOK_VIDEO_SLOT: SlotSpecRef = 'tiktok.in_feed.video_9x16';
/** shortcut: one multipart request, so a file over 100 MB is refused (the single-request limit is UNVERIFIED); chunked upload is a later slice. */
const MAX_SINGLE_UPLOAD = 100 * 1024 * 1024;
const NAME_MAX = 100;
const MAX_PAGES = 25;

export type TikTokCall = (op: CallOp, plan_id: string | undefined, r: TikTokRequest) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const tiktokRequiredSlots = (_plan: AdPlan): SlotSpecRef[] => [TIKTOK_VIDEO_SLOT];

const refuse = (code: string, message: string): never => { throw new AdsError('refused', message, { platform: PLATFORM, code }); };
const idOf = (v: unknown, what: string): string => {
  if ((typeof v !== 'string' && typeof v !== 'number') || !/^[A-Za-z0-9_-]{1,64}$/.test(String(v))) throw new AdsError('unknown', `TikTok answered ${what} without a usable id; look it up by name`, { platform: PLATFORM, code: 'no_id' });
  return String(v);
};

/** Multipart body with one file part. Fields are plain text. */
export function multipart(fields: Record<string, string>, file: { name: string; filename: string; bytes: Uint8Array; mime: string }, boundary: string): { body: Uint8Array; contentType: string } {
  const head = (s: string) => Buffer.from(s, 'utf8');
  const parts: Uint8Array[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(head(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(head(`--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename.replace(/[\r\n"]/g, '_')}"\r\nContent-Type: ${file.mime}\r\n\r\n`), file.bytes, head(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export interface TikTokCreativeEnv { call: TikTokCall; advertiser: (ctx: { account: { platform_account_id: string } }) => string }

const listOf = (j: any): any[] => (Array.isArray(j?.data?.list) ? j.data.list : []); // eslint-disable-line @typescript-eslint/no-explicit-any

export async function uploadTikTokCreative(plan: AdPlan, v: CreativeVariant, ctx: UploadContext, env: TikTokCreativeEnv): Promise<UploadedCreative> {
  assertUploadable(plan, v, ctx, tiktokRequiredSlots(plan));
  if (v.media !== 'video' || v.slot !== TIKTOK_VIDEO_SLOT) refuse('unsupported_slot', `TikTok upload is built for the video slot ${TIKTOK_VIDEO_SLOT} only`);
  if (!['video/mp4', 'video/quicktime'].includes(v.mime)) refuse('bad_mime', 'TikTok upload takes mp4 or mov');
  if (v.size_bytes > MAX_SINGLE_UPLOAD) refuse('too_big', `file is over ${MAX_SINGLE_UPLOAD} bytes; chunked upload is not built`);
  const name = creativeName(plan, v, NAME_MAX);
  const unit = creativeUnitKey(v);
  const advertiser = env.advertiser(ctx);
  const op = 'upload_creative' as const;
  const call = (r: TikTokRequest) => env.call(op, plan.id, r);
  const ref = (id: string): PlatformRef => ({ platform: PLATFORM, account_id: advertiser, ref_type: 'creative', platform_id: id, name, status: 'paused', unit_key: unit });
  const base = { creative: v.creative, slot: v.slot, spec_hash: v.spec_hash, plan_id: plan.id, name };

  // 1. Replay: the library already holds a video with this exact file name.
  const found: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let page = 1; page <= MAX_PAGES; page++) {
    const j = await call({ method: 'GET', path: 'file/video/ad/search/', query: { advertiser_id: advertiser, filtering: { video_name: name }, page, page_size: 100 } });
    found.push(...listOf(j).filter((r) => r?.file_name === name));
    const total = Number(j?.data?.page_info?.total_page ?? 1);
    if (page >= total) break;
    if (page === MAX_PAGES) throw new AdsError('permanent', 'TikTok library search has more than 25 pages; refusing to guess', { platform: PLATFORM, code: 'too_many_pages' });
  }
  if (found.length > 1) refuse('duplicate_objects', `more than one library video carries the name ${name}; resolve by hand`);
  if (found[0]) { const r = ref(idOf(found[0].video_id, 'a library search')); return { ...base, refs: [r], primary: r, platform_refs: { tiktok_video_id: r.platform_id }, newly_created: false }; }

  // 2. Upload.
  const bytes = await ctx.readObject(v.storage_key);
  const md5 = createHash('md5').update(bytes).digest('hex'); // TikTok's own integrity field (video_signature), not a security use
  const mp = multipart({ advertiser_id: advertiser, upload_type: 'UPLOAD_BY_FILE', video_signature: md5, file_name: name }, { name: 'video_file', filename: `${unit}.mp4`, bytes, mime: v.mime }, `frys${md5.slice(0, 16)}`);
  const up = await call({ method: 'POST', path: 'file/video/ad/upload/', bytes: { fetch: ctx.fetchBytes, body: mp.body, contentType: mp.contentType } });
  const first = Array.isArray(up?.data) ? up.data[0] : up?.data;
  const r = ref(idOf(first?.video_id, 'a video upload'));
  await ctx.onRef(r);
  return { ...base, refs: [r], primary: r, platform_refs: { tiktok_video_id: r.platform_id }, newly_created: true };
}

export async function readBackTikTokCreative(up: UploadedCreative, ctx: ReadContext, env: TikTokCreativeEnv): Promise<StoredCreative> {
  const j = await env.call('read_back_creative', up.plan_id, { method: 'GET', path: 'file/video/ad/info/', query: { advertiser_id: env.advertiser(ctx), video_ids: [up.primary.platform_id] } });
  const row = listOf(j).find((x) => String(x?.video_id) === up.primary.platform_id);
  if (!row) throw new AdsError('permanent', `video ${up.primary.platform_id} not found in the TikTok library`, { platform: PLATFORM, code: 'not_found' });
  return {
    creative: up.creative, slot: up.slot, platform_id: String(row.video_id), name: String(row.file_name ?? ''), media: 'video',
    // no status: attachment state is not read. Not attached by construction (nothing here links it to an ad); shortcut: read it before a later slice attaches creatives.
    ...(Number.isFinite(Number(row.size)) && Number(row.size) > 0 ? { size_bytes: Number(row.size) } : {}),
  };
}
