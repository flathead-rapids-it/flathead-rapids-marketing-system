// The publish flow. Order matters: validate, write 'pending' rows, call Meta, record the result.
import { randomUUID } from 'node:crypto';
import { GraphError, planFor, type Graph, type PlannedRequest, type FetchFn } from './graph.js';
import { requireApproval, requireItemApproval, requirePostApproval } from './campaign.js';
import { parseReel, ReelError, type ReelInput } from './reel.js';
import { publishReel, type PollQueue } from './reel-publish.js';
import { facebookFirst, FB_DID_NOT_POST, requireFacebookPublished, requireInstagramRoom } from './fb-first.js';
import { checkInstagramRatio, ImageError, inspectImage } from './image.js';
import { log, scrub } from './redact.js';
import { parseAudience, AUDIENCE_NO_INSTAGRAM, AUDIENCE_NO_REEL, type Audience } from './audience.js';
import * as store from './store.js';

export class ValidationError extends Error {}

export type Channel = 'facebook' | 'instagram';

export interface PublishInput {
  campaignId: string;
  /** The campaign post. Defaults to the campaign id: a legacy campaign is one post with the same id. */
  postId: string;
  /** Set for a media item of an objective (campaignId is then the objective id). The approval gate reads the item. */
  itemId?: string;
  caption: string;
  kind: 'image' | 'reel';
  variants: { variantId: string; imageUrl: string; storageKey: string }[]; // empty for a reel
  reel?: ReelInput;
  targets: Channel[];
  /** Optional free location limit for the Facebook post. Unset: the post is unchanged. */
  audience?: Audience;
  dryRun: boolean;
  /** dry_run "container": a Reel container is created at Meta but not published (admin only). */
  containerMode: boolean;
  key?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Studio layout: variants/<asset_id>/<preset>.jpg
const STORAGE_KEY = /^variants\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[a-z0-9_-]{1,40}\.jpg$/i;
const KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

/** Checks the request body. dry_run is true unless the caller sends exactly false. */
export function parseInput(body: any): PublishInput {
  const bad = (m: string): never => { throw new ValidationError(m); };
  if (!body || typeof body !== 'object') bad('Body must be a JSON object');
  if (typeof body.campaign_id !== 'string' || !UUID.test(body.campaign_id)) bad('campaign_id must be a UUID');
  if (body.post_id !== undefined && (typeof body.post_id !== 'string' || !UUID.test(body.post_id))) bad('post_id must be a UUID');
  if (body.item_id !== undefined && (typeof body.item_id !== 'string' || !UUID.test(body.item_id))) bad('item_id must be a UUID');
  if (body.item_id !== undefined && body.post_id !== undefined) bad('Send item_id or post_id, not both');
  if (typeof body.caption !== 'string' || !body.caption.trim()) bad('caption is required');
  if (body.caption.length > 2200) bad('caption is longer than 2200 characters');
  if (body.kind !== undefined && body.kind !== 'image' && body.kind !== 'reel') bad('kind must be image or reel');
  const kind: 'image' | 'reel' = body.kind ?? 'image';
  let reel: ReelInput | undefined;
  if (kind === 'reel') {
    if (body.variants !== undefined && !(Array.isArray(body.variants) && body.variants.length === 0)) bad('variants must be empty for a reel');
    reel = parseReel(body.reel, bad);
  } else {
    if (!Array.isArray(body.variants) || body.variants.length < 1) bad('variants needs at least one image');
    // shortcut: one image per post. Carousels need a different Meta flow; add when Asset Studio needs them.
    if (body.variants.length > 1) bad('Only one image per post is supported');
    for (const v of body.variants) {
      if (typeof v?.variant_id !== 'string' || !UUID.test(v.variant_id)) bad('variant_id must be a UUID');
      if (typeof v?.image_url !== 'string') bad('image_url is required');
      if (typeof v?.storage_key !== 'string' || !STORAGE_KEY.test(v.storage_key)) bad('storage_key must look like variants/<asset_id>/<preset>.jpg');
    }
  }
  if (body.dry_run === 'container' && kind !== 'reel') bad('dry_run "container" is only for a reel');
  if (!Array.isArray(body.targets) || body.targets.length < 1) bad('targets needs facebook and/or instagram');
  for (const t of body.targets) if (t !== 'facebook' && t !== 'instagram') bad(`Unknown target: ${String(t).slice(0, 20)}`);
  const targets = facebookFirst([...new Set<Channel>(body.targets)]);
  const audience = parseAudience(body.audience, bad);
  if (audience && kind === 'reel') bad(AUDIENCE_NO_REEL);
  if (audience && targets.includes('instagram')) bad(AUDIENCE_NO_INSTAGRAM);
  const dryRun = body.dry_run !== false;
  const containerMode = body.dry_run === 'container';
  const key = body.idempotency_key;
  if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) bad('idempotency_key must be 8-128 letters, digits, _ . : -');
  if (!dryRun && !key) bad('idempotency_key is required for a real post');
  return {
    campaignId: body.campaign_id,
    postId: body.item_id ?? body.post_id ?? body.campaign_id,
    itemId: body.item_id,
    caption: body.caption,
    kind,
    reel,
    containerMode,
    variants: (body.variants ?? []).map((v: any) => ({ variantId: v.variant_id, imageUrl: v.image_url, storageKey: v.storage_key })),
    targets,
    audience,
    dryRun,
    key,
  };
}

export interface PublishDeps {
  db: store.Queryable;
  fetch: FetchFn;
  graph: Graph | null; // null when the Meta token is not configured
  graphConfig: { version: string; pageId: string; igUserId: string };
  /** Library bucket the image must come from. Unset: every publish request is refused. */
  imageBucket?: string;
  /** Base URL of the Planner API. Unset: real posts are refused. */
  plannerUrl?: string;
  /** Where the first Reel poll is queued. Unset: real Reels are refused. */
  queue?: PollQueue;
  /** Called after a post goes live. Analytics then links it at once. */
  onPublished?: (post: any) => Promise<void>;
  /** Timing of the container dry run's status reads (tests shorten it). */
  container?: { attempts?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void> };
}

export type PublishOutcome =
  | { status: 200; body: { dry_run: true; posts: any[]; planned_requests: PlannedRequest[] } }
  | { status: 200; body: { dry_run: 'container'; posts: any[]; container: Record<string, unknown> } }
  | { status: 202; body: { dry_run: false; status: 'processing'; posts: any[] } }
  | { status: 201 | 409; body: { dry_run: false; posts: any[] } };

export async function publish(deps: PublishDeps, input: PublishInput, userOid: string, authorization?: string): Promise<PublishOutcome> {
  const { db } = deps;
  if (input.kind === 'reel') {
    try {
      return await publishReel(deps, input, userOid, authorization);
    } catch (err) {
      if (err instanceof ReelError) throw new ValidationError(err.message);
      throw err;
    }
  }
  const url = input.variants[0].imageUrl;

  // 0. A real post needs an approved campaign that matches the request. Dry runs may skip this.
  // approvedChannels: the channels the Planner saved for an item. Instagram there means the photo must pass Instagram's checks now,
  // even when this call is Facebook only, so Facebook is never posted with a photo Instagram would refuse later.
  let approvedChannels: unknown = null;
  if (!input.dryRun) {
    const variantIds = input.variants.map((v) => v.variantId);
    if (input.itemId) {
      approvedChannels = await requireItemApproval(deps.fetch, deps.plannerUrl, authorization, { objectiveId: input.campaignId, itemId: input.itemId, kind: 'image', caption: input.caption, variantIds, targets: input.targets });
    } else if (input.postId.toLowerCase() === input.campaignId.toLowerCase()) {
      await requireApproval(deps.fetch, deps.plannerUrl, authorization, { campaignId: input.campaignId, caption: input.caption, variantIds, targets: input.targets });
    } else {
      // An extra post: the Planner's saved post must equal the request.
      approvedChannels = await requirePostApproval(deps.fetch, deps.plannerUrl, authorization, { campaignId: input.campaignId, postId: input.postId, kind: 'image', caption: input.caption, variantIds, targets: input.targets });
    }
  }

  // 1. Reject bad images before anything is stored or sent. Every image is checked, not just the first.
  try {
    for (const v of input.variants) {
      const size = await inspectImage(deps.fetch, v.imageUrl, { bucket: deps.imageBucket, storageKey: v.storageKey });
      if (input.targets.includes('instagram') || (Array.isArray(approvedChannels) && approvedChannels.includes('instagram'))) checkInstagramRatio(size);
    }
  } catch (err) {
    if (err instanceof ImageError) {
      log('image refused', { code: 'BAD_REQUEST', message: err.message, campaign: input.campaignId });
      throw new ValidationError(err.message);
    }
    throw err;
  }

  const variantIds = input.variants.map((v) => v.variantId);
  const base = { campaignId: input.campaignId, postId: input.postId, variantIds, caption: input.caption, attemptedBy: userOid };

  // 2. Dry run: no Meta call at all. Show the requests and keep a history row.
  if (input.dryRun) {
    // The attempt row gets its own key, so repeated dry runs never collide with each other or with a real key.
    const attemptId = await store.createAttempt(db, {
      key: `dry-run:${randomUUID()}`,
      campaignId: input.campaignId,
      attemptedBy: userOid,
      targets: input.targets,
      // shortcut: the attempts CHECK allows only pending/done and DSQL cannot alter it cheaply. A dry run is 'done' with a 'dry-run:' key.
      status: 'done',
    });
    const posts = [];
    const planned: PlannedRequest[] = [];
    for (const channel of input.targets) {
      planned.push(...planFor(channel, deps.graphConfig, input.caption, url, input.audience));
      posts.push(await store.insertPost(db, { ...base, attemptId, channel, status: 'dry_run' }));
    }
    return { status: 200, body: { dry_run: true, posts, planned_requests: planned } };
  }

  // 3. Real post. Facebook first: Instagram alone needs a live Facebook post. Checked before the key is spent.
  await requireFacebookPublished(db, input.postId, input.targets);
  await requireInstagramRoom(deps.graph, approvedChannels, input.targets);
  // The attempt row is the lock: a repeated key never reaches Meta.
  const attemptId = await store.createAttempt(db, {
    key: input.key!,
    campaignId: input.campaignId,
    attemptedBy: userOid,
    targets: input.targets,
  });
  if (!attemptId) {
    return { status: 409, body: { dry_run: false, posts: await store.postsForKey(db, input.key!) } };
  }
  const rows = [];
  for (const channel of input.targets) {
    rows.push(await store.insertPost(db, { ...base, attemptId, channel, status: 'pending' }));
  }

  // The Instagram container is made BEFORE anything goes public. A container is not a post, so if Instagram
  // refuses the image, nothing is posted anywhere (Facebook included, because this call asked for both).
  let container: string | null = null;
  const igRow = rows.find((r) => r.channel === 'instagram');
  if (igRow) {
    try {
      if (!deps.graph) throw new GraphError('Meta token is not configured', 'api');
      container = await deps.graph.prepareInstagramImage(input.caption, url);
    } catch (err) {
      const message = scrub(err instanceof Error ? err.message : 'Unexpected error');
      const failed = [];
      for (const row of rows) {
        failed.push(await store.setPostResult(db, row.id, { status: 'failed', error: row.channel === 'instagram' ? message : `Not posted because Instagram could not prepare the image. ${message}` }));
      }
      await store.finishAttempt(db, attemptId);
      return { status: 201, body: { dry_run: false, posts: failed } };
    }
  }

  const posts = [];
  for (const row of rows) {
    if (row.channel === 'instagram' && rows.some((r) => r.channel === 'facebook') && posts.find((p) => p.channel === 'facebook')?.status !== 'published') {
      posts.push(await store.setPostResult(db, row.id, { status: 'failed', error: FB_DID_NOT_POST }));
      continue;
    }
    posts.push(await postOne(deps, row, input.caption, url, container, input.audience));
  }
  await store.finishAttempt(db, attemptId);
  return { status: 201, body: { dry_run: false, posts } };
}

async function postOne(deps: PublishDeps, row: any, caption: string, url: string, container: string | null, audience?: Audience) {
  const { db, graph } = deps;
  try {
    if (!graph) throw new GraphError('Meta token is not configured', 'api');
    const id = row.channel === 'facebook' ? await graph.postFacebook(caption, url, audience) : await graph.publishInstagram(container!);
    const permalink = await graph.permalink(row.channel, id);
    const done = await store.setPostResult(db, row.id, { status: 'published', channelPostId: id, permalink });
    try { await deps.onPublished?.(done); } catch { /* the post is already live: a failure here must not change the answer */ }
    return done;
  } catch (err) {
    // 'unknown' (no answer from Meta) is final. We never retry it: the post may exist.
    const status = err instanceof GraphError && err.kind === 'unknown' ? 'unknown' : 'failed';
    const message = scrub(err instanceof Error ? err.message : 'Unexpected error');
    return await store.setPostResult(db, row.id, { status, error: message });
  }
}
