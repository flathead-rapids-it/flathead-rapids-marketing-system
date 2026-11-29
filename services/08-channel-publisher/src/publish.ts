// The publish flow. Order matters: validate, write 'pending' rows, call Meta, record the result.
import { GraphError, planFor, type Graph, type PlannedRequest, type FetchFn } from './graph.js';
import { checkInstagramRatio, ImageError, inspectImage } from './image.js';
import { scrub } from './redact.js';
import * as store from './store.js';

export class ValidationError extends Error {}

export type Channel = 'facebook' | 'instagram';

export interface PublishInput {
  campaignId: string;
  caption: string;
  variants: { variantId: string; imageUrl: string }[];
  targets: Channel[];
  dryRun: boolean;
  key?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

/** Checks the request body. dry_run is true unless the caller sends exactly false. */
export function parseInput(body: any): PublishInput {
  const bad = (m: string): never => { throw new ValidationError(m); };
  if (!body || typeof body !== 'object') bad('Body must be a JSON object');
  if (typeof body.campaign_id !== 'string' || !UUID.test(body.campaign_id)) bad('campaign_id must be a UUID');
  if (typeof body.caption !== 'string' || !body.caption.trim()) bad('caption is required');
  if (body.caption.length > 2200) bad('caption is longer than 2200 characters');
  if (!Array.isArray(body.variants) || body.variants.length < 1) bad('variants needs at least one image');
  // shortcut: one image per post. Carousels need a different Meta flow; add when Asset Studio needs them.
  if (body.variants.length > 1) bad('Only one image per post is supported');
  const v = body.variants[0];
  if (typeof v?.variant_id !== 'string' || !UUID.test(v.variant_id)) bad('variant_id must be a UUID');
  if (typeof v?.image_url !== 'string') bad('image_url is required');
  if (!Array.isArray(body.targets) || body.targets.length < 1) bad('targets needs facebook and/or instagram');
  for (const t of body.targets) if (t !== 'facebook' && t !== 'instagram') bad(`Unknown target: ${String(t).slice(0, 20)}`);
  const targets = [...new Set<Channel>(body.targets)];
  const dryRun = body.dry_run !== false;
  const key = body.idempotency_key;
  if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) bad('idempotency_key must be 8-128 letters, digits, _ . : -');
  if (!dryRun && !key) bad('idempotency_key is required for a real post');
  return {
    campaignId: body.campaign_id,
    caption: body.caption,
    variants: [{ variantId: v.variant_id, imageUrl: v.image_url }],
    targets,
    dryRun,
    key,
  };
}

export interface PublishDeps {
  db: store.Queryable;
  fetch: FetchFn;
  graph: Graph | null; // null when the Meta token is not configured
  graphConfig: { version: string; pageId: string; igUserId: string };
}

export type PublishOutcome =
  | { status: 200; body: { dry_run: true; posts: any[]; planned_requests: PlannedRequest[] } }
  | { status: 201 | 409; body: { dry_run: false; posts: any[] } };

export async function publish(deps: PublishDeps, input: PublishInput, userOid: string): Promise<PublishOutcome> {
  const { db } = deps;
  const url = input.variants[0].imageUrl;

  // 1. Reject bad images before anything is stored or sent.
  try {
    const size = await inspectImage(deps.fetch, url);
    if (input.targets.includes('instagram')) checkInstagramRatio(size);
  } catch (err) {
    if (err instanceof ImageError) throw new ValidationError(err.message);
    throw err;
  }

  const variantIds = input.variants.map((v) => v.variantId);
  const base = { campaignId: input.campaignId, variantIds, caption: input.caption, attemptedBy: userOid };

  // 2. Dry run: no Meta call at all. Show the requests and keep a history row.
  if (input.dryRun) {
    const posts = [];
    const planned: PlannedRequest[] = [];
    for (const channel of input.targets) {
      planned.push(...planFor(channel, deps.graphConfig, input.caption, url));
      posts.push(await store.insertPost(db, { ...base, attemptId: null, channel, status: 'dry_run' }));
    }
    return { status: 200, body: { dry_run: true, posts, planned_requests: planned } };
  }

  // 3. Real post. The attempt row is the lock: a repeated key never reaches Meta.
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

  const posts = [];
  for (const row of rows) {
    posts.push(await postOne(deps, row, input.caption, url));
  }
  await store.finishAttempt(db, attemptId);
  return { status: 201, body: { dry_run: false, posts } };
}

async function postOne(deps: PublishDeps, row: any, caption: string, url: string) {
  const { db, graph } = deps;
  try {
    if (!graph) throw new GraphError('Meta token is not configured', 'api');
    const id = row.channel === 'facebook' ? await graph.postFacebook(caption, url) : await graph.postInstagram(caption, url);
    return await store.setPostResult(db, row.id, { status: 'published', channelPostId: id });
  } catch (err) {
    // 'unknown' (no answer from Meta) is final. We never retry it: the post may exist.
    const status = err instanceof GraphError && err.kind === 'unknown' ? 'unknown' : 'failed';
    const message = scrub(err instanceof Error ? err.message : 'Unexpected error');
    return await store.setPostResult(db, row.id, { status, error: message });
  }
}
