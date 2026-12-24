/**
 * Meta creative upload (U1). Makes inert objects only: a video or image in the ad account library and an
 * ad creative (object_story_spec). Nothing is attached to an ad set or an ad, so nothing can serve or spend.
 * An ad creative has no PAUSED state; "paused" here means "not attached to any ad".
 *
 * Flow, each call preceded by ctx.guard() (through MetaGraph):
 *   image: POST act_/adimages (bytes, base64)            -> image hash
 *   video: POST act_/advideos upload_phase start/transfer/finish (chunked), poster via adimages -> video id
 *   then:  POST act_/adcreatives (object_story_spec link_data or video_data)
 * Replay: the creative is found by its name tag; a video by its title. Image upload is replay-safe by content (UNVERIFIED).
 */
import { AdsError, assertUploadable, creativeName, creativeUnitKey } from '@frys/ads-core';
import type { AdPlan, CreativeVariant, PlatformRef, SlotSpecRef, StoredCreative, UploadContext, UploadedCreative } from '@frys/ads-core';
import type { ReadContext } from '@frys/ads-core';
import { DEFAULT_PLACEMENTS, META_CHANNELS, NAME_MAX } from './constants.js';
import type { PlacementName } from './constants.js';
import { MetaGraph, accountPath, objectPath } from './graph.js';
import type { Json } from './graph.js';

const PLATFORM = 'meta_ads' as const;

/**
 * Slot per placement. Only slots whose core rules are vendor-stated (V) are listed: a U or S slot can only reach
 * valid_unverified, which cannot be uploaded, so listing it would make the plan impossible to approve.
 * Left out on purpose: facebook_reels (meta.fb_reels.video is U).
 */
const SLOT_BY_PLACEMENT: Partial<Record<PlacementName, SlotSpecRef[]>> = {
  facebook_feed: ['meta.fb_feed.image_4x5'],
  instagram_stream: ['meta.ig_feed.image_4x5'],
  instagram_reels: ['meta.ig_reels.video'],
};

export function metaRequiredSlots(plan: AdPlan): SlotSpecRef[] {
  const names: PlacementName[] = plan.placements?.length ? (plan.placements as PlacementName[]) : plan.channels.flatMap((c) => DEFAULT_PLACEMENTS[c as (typeof META_CHANNELS)[number]] ?? []);
  return [...new Set(names.flatMap((n) => SLOT_BY_PLACEMENT[n] ?? []))].sort();
}

/** 4 MiB per chunk. UNVERIFIED: Meta's chunk size limits were not readable. The start answer's offsets decide the real size. */
const CHUNK = 4 * 1024 * 1024;

const refuse = (code: string, message: string): never => { throw new AdsError('refused', message, { platform: PLATFORM, code }); };
const asId = (res: Json, field: string, what: string): string => {
  const v = res[field];
  // A 200 without an id means we cannot tell what was made: never retry blind.
  if (typeof v !== 'string' && typeof v !== 'number') throw new AdsError('unknown', `Meta answered ${what} without ${field}`, { platform: PLATFORM });
  return String(v);
};
const b64 = (u: Uint8Array): string => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');

function link(plan: AdPlan): string {
  const u = new URL(plan.creative.landing_url);
  for (const [k, v] of Object.entries(plan.creative.utm ?? {})) u.searchParams.set(k, v);
  return u.toString();
}

export async function uploadMetaCreative(plan: AdPlan, v: CreativeVariant, ctx: UploadContext, g: MetaGraph): Promise<UploadedCreative> {
  assertUploadable(plan, v, ctx, metaRequiredSlots(plan));
  if (!v.slot.startsWith('meta.')) refuse('not_a_meta_slot', `slot ${v.slot} is not a Meta slot`);
  const pageId = ctx.credentials?.page_id;
  if (!pageId || !/^\d{1,25}$/.test(pageId)) refuse('no_page_id', 'the Meta secret needs a numeric page_id: an ad creative must name the Page it is posted as');
  if (v.media === 'video' && !v.poster_key) refuse('no_poster', 'a Meta video creative needs a poster image (poster_key)');
  const igId = ctx.credentials?.instagram_user_id;
  if (igId && !/^\d{1,25}$/.test(igId)) refuse('bad_instagram_user_id', 'instagram_user_id must be numeric');
  const acct = accountPath(ctx.account.platform_account_id);
  const name = creativeName(plan, v, NAME_MAX);
  const unit = creativeUnitKey(v);
  const op = 'upload_creative' as const;
  const guarded = { ctx, op, plan_id: plan.id };
  const ref = (type: 'creative', id: string): PlatformRef => ({ platform: PLATFORM, account_id: ctx.account.platform_account_id, ref_type: type, platform_id: id, name, status: 'paused', unit_key: unit });
  const base = { creative: v.creative, slot: v.slot, spec_hash: v.spec_hash, plan_id: plan.id, name };

  // 1. Replay: an ad creative with this name tag already exists.
  const creatives = await pages(g, `${acct}/adcreatives`, { fields: 'id,name' }, guarded);
  const same = creatives.filter((c) => String(c.name ?? '') === name);
  if (same.length > 1) refuse('duplicate_objects', `more than one ad creative carries the name ${name}; resolve by hand`);
  if (same[0]) {
    const r = ref('creative', String(same[0].id));
    return { ...base, refs: [r], primary: r, platform_refs: {}, newly_created: false };
  }

  const refs: PlatformRef[] = [];
  const platform_refs: Record<string, string> = {};
  const uploadImage = async (key: string, label: string): Promise<string> => {
    const bytes = await ctx.readObject(key);
    const res = await g.send<Json>({ method: 'POST', path: `${acct}/adimages`, form: { bytes: b64(bytes), name: label } }, guarded);
    const images = (res.images ?? {}) as Record<string, { hash?: string }>;
    const hash = Object.values(images)[0]?.hash;
    if (typeof hash !== 'string' || !/^[0-9a-f]{16,64}$/i.test(hash)) throw new AdsError('unknown', 'Meta answered an image upload without a hash', { platform: PLATFORM });
    return hash;
  };

  let story: Json;
  const cta = { type: 'LEARN_MORE', value: { link: link(plan) } };
  if (v.media === 'image') {
    const hash = await uploadImage(v.storage_key, name);
    platform_refs.meta_image_hash = hash;
    story = { page_id: pageId, ...(igId ? { instagram_user_id: igId } : {}), link_data: { image_hash: hash, link: link(plan), message: v.copy.primary_text ?? plan.creative.caption, ...(v.copy.headline ? { name: v.copy.headline } : {}), ...(v.copy.description ? { description: v.copy.description } : {}), call_to_action: cta } };
  } else {
    // 2. Video: reuse one already uploaded under this title (resume after a crash), else upload in chunks.
    const videos = await pages(g, `${acct}/advideos`, { fields: 'id,title' }, guarded);
    const mine = videos.filter((x) => String(x.title ?? '') === name);
    if (mine.length > 1) refuse('duplicate_objects', `more than one video carries the title ${name}; resolve by hand`);
    let videoId: string;
    if (mine[0]) videoId = String(mine[0].id);
    else {
      const bytes = await ctx.readObject(v.storage_key);
      const start = await g.send<Json>({ method: 'POST', path: `${acct}/advideos`, form: { upload_phase: 'start', file_size: String(bytes.byteLength), title: name } }, guarded);
      videoId = asId(start, 'video_id', 'a video upload start');
      const session = asId(start, 'upload_session_id', 'a video upload start');
      const vr = ref('creative', videoId);
      refs.push(vr);
      await ctx.onRef(vr);
      let from = Number(start.start_offset ?? 0);
      let to = Number(start.end_offset ?? Math.min(CHUNK, bytes.byteLength));
      for (let i = 0; from < bytes.byteLength; i++) {
        if (i > Math.ceil(bytes.byteLength / 1024) + 8 || !(to > from) || to > bytes.byteLength) throw new AdsError('permanent', 'Meta chunk offsets did not advance', { platform: PLATFORM, code: 'bad_offsets' });
        const next = await g.sendMultipart<Json>(`${acct}/advideos`, { upload_phase: 'transfer', upload_session_id: session, start_offset: String(from) }, { field: 'video_file_chunk', filename: 'chunk', bytes: bytes.subarray(from, to) }, ctx.fetchBytes, guarded);
        from = Number(next.start_offset);
        to = Number(next.end_offset);
        if (!Number.isFinite(from) || !Number.isFinite(to)) throw new AdsError('unknown', 'Meta answered a chunk without offsets', { platform: PLATFORM });
      }
      const fin = await g.send<Json>({ method: 'POST', path: `${acct}/advideos`, form: { upload_phase: 'finish', upload_session_id: session, title: name } }, guarded);
      if (fin.success === false) throw new AdsError('permanent', 'Meta did not accept the finished video upload', { platform: PLATFORM, code: 'finish_failed' });
    }
    platform_refs.meta_video_id = videoId;
    // 3. Meta transcodes after finish; an ad creative needs a ready video. UNVERIFIED field names (status.video_status).
    const st = await g.send<Json>({ method: 'GET', path: objectPath(videoId), query: { fields: 'status' } }, guarded);
    const vs = st.status?.video_status;
    if (vs === 'error') throw new AdsError('permanent', `Meta could not process video ${videoId}`, { platform: PLATFORM, code: 'video_error' });
    if (vs !== 'ready') throw new AdsError('transient', `Meta is still processing video ${videoId} (${String(vs)}); replay finds it by title`, { platform: PLATFORM, retryAfterS: 60, code: 'video_processing' });
    const thumb = await uploadImage(v.poster_key!, `${name} poster`);
    platform_refs.meta_image_hash = thumb;
    story = { page_id: pageId, ...(igId ? { instagram_user_id: igId } : {}), video_data: { video_id: videoId, image_hash: thumb, message: v.copy.primary_text ?? plan.creative.caption, ...(v.copy.headline ? { title: v.copy.headline } : {}), ...(v.copy.description ? { link_description: v.copy.description } : {}), call_to_action: cta } };
  }

  const made = await g.send<Json>({ method: 'POST', path: `${acct}/adcreatives`, form: { name, object_story_spec: JSON.stringify(story) } }, guarded);
  const cr = ref('creative', asId(made, 'id', 'an ad creative create'));
  refs.push(cr);
  await ctx.onRef(cr);
  return { ...base, refs, primary: cr, platform_refs, newly_created: true };
}

export async function readBackMetaCreative(up: UploadedCreative, ctx: ReadContext, g: MetaGraph): Promise<StoredCreative> {
  const guarded = { ctx, op: 'read_back_creative' as const, plan_id: up.plan_id };
  const c = await g.send<Json>({ method: 'GET', path: objectPath(up.primary.platform_id), query: { fields: 'id,name,object_story_spec' } }, guarded);
  const spec = (c.object_story_spec ?? {}) as Json;
  const data = (spec.video_data ?? spec.link_data ?? {}) as Json;
  const media = spec.video_data ? 'video' : 'image';
  return {
    creative: up.creative, slot: up.slot, platform_id: String(c.id), name: String(c.name ?? ''), media,
    // no status: attachment state is not read. Not attached by construction (nothing here links it to an ad); shortcut: read it before a later slice attaches creatives.
    copy: { ...(data.message ? { primary_text: String(data.message) } : {}), ...((data.name ?? data.title) ? { headline: String(data.name ?? data.title) } : {}) },
  };
}

/** Cursor paging, never following paging.next (it carries a token). shortcut: 100 pages x 100 rows. */
async function pages(g: MetaGraph, path: string, query: Record<string, string>, guarded: Parameters<MetaGraph['send']>[1]): Promise<Json[]> {
  const rows: Json[] = [];
  let after: string | undefined;
  for (let i = 0; i < 100; i++) {
    const res = await g.send<Json>({ method: 'GET', path, query: { ...query, limit: '100', ...(after ? { after } : {}) } }, guarded);
    rows.push(...(Array.isArray(res.data) ? res.data : []));
    after = res.paging?.next ? res.paging?.cursors?.after : undefined;
    if (!after) return rows;
  }
  throw new AdsError('transient', 'too many pages', { platform: PLATFORM });
}
