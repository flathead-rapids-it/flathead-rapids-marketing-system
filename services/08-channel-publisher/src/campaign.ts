// A real post must prove an approved campaign. The Planner is asked with the caller's own token,
// so the Planner's own role rules apply. Any doubt refuses the post (fail closed).
import type { FetchFn } from './graph.js';

/** An error that maps straight to an HTTP answer. */
export class PolicyError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** Throws 409 FB_REQUIRED when an approved channel list has Instagram without Facebook. Facebook posts first. */
export function requireFacebookWithInstagram(channels: unknown): void {
  if (Array.isArray(channels) && channels.includes('instagram') && !channels.includes('facebook')) {
    throw new PolicyError(409, 'FB_REQUIRED', 'Instagram needs Facebook on the same post. Facebook posts first. Nothing was posted.');
  }
}

const TIMEOUT_MS = 10_000;

async function get(f: FetchFn, url: string, authorization: string): Promise<any> {
  let res: Response;
  try {
    res = await f(url, { headers: { authorization }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new PolicyError(502, 'PLANNER_UNREACHABLE', 'Could not check the campaign with the Planner. Nothing was posted.');
  }
  if (res.status === 404) throw new PolicyError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
  if (res.status === 401 || res.status === 403) throw new PolicyError(403, 'FORBIDDEN', 'The Planner did not allow this caller to read the campaign');
  if (!res.ok) throw new PolicyError(502, 'PLANNER_ERROR', `Planner answered ${res.status}. Nothing was posted.`);
  return res.json().catch(() => null);
}

export interface Approval {
  campaignId: string;
  caption: string;
  variantIds: string[];
  targets: string[];
}

export interface ReelApproval extends Omit<Approval, 'variantIds'> {
  renderId: string;
  audio?: { audioId: string; audioVolume: number; videoVolume: number; offsetMs: number };
}

/** The shared first half: the campaign exists, is approved, and caption and targets match. Returns the Planner base URL. */
async function checkCampaign(
  f: FetchFn,
  plannerUrl: string | undefined,
  authorization: string | undefined,
  req: Pick<Approval, 'campaignId' | 'caption' | 'targets'>,
  kind: 'image' | 'reel'
): Promise<string> {
  if (!plannerUrl) throw new PolicyError(503, 'NOT_CONFIGURED', 'Approval check is not configured (PLANNER_API_URL). Real posts are refused.');
  if (!authorization) throw new PolicyError(401, 'UNAUTHORIZED', 'Missing token');
  const base = `${plannerUrl.replace(/\/+$/, '')}/campaigns/${encodeURIComponent(req.campaignId)}`;
  const c = await get(f, base, authorization);
  if (!c || c.id !== req.campaignId) throw new PolicyError(502, 'PLANNER_ERROR', 'Planner sent an unexpected answer. Nothing was posted.');
  if (c.status !== 'approved') throw new PolicyError(409, 'NOT_APPROVED', `Campaign is ${String(c.status)}; only an approved campaign can be posted`);
  if (c.caption !== req.caption) throw new PolicyError(422, 'MISMATCH', 'Caption does not match the approved campaign');
  const campaignTargets: unknown = c.targets;
  requireFacebookWithInstagram(campaignTargets);
  if (!Array.isArray(campaignTargets) || !req.targets.every((t) => campaignTargets.includes(t))) {
    throw new PolicyError(422, 'MISMATCH', 'Targets are not all approved for this campaign');
  }
  // A missing post_kind means a photo post.
  if ((c.post_kind ?? 'image') !== kind) throw new PolicyError(422, 'MISMATCH', `This campaign is not a ${kind} campaign`);
  return base;
}

/** Throws PolicyError unless the campaign is approved and the request matches it exactly. */
export async function requireApproval(
  f: FetchFn,
  plannerUrl: string | undefined,
  authorization: string | undefined,
  req: Approval
): Promise<void> {
  const base = await checkCampaign(f, plannerUrl, authorization, req, 'image');
  const a = await get(f, `${base}/assets`, authorization!);
  const approved: string[] = Array.isArray(a?.data) ? a.data.map((r: any) => String(r.asset_variant_id).toLowerCase()) : [];
  const asked = req.variantIds.map((v) => v.toLowerCase());
  if (!approved.length || approved.length !== asked.length || !asked.every((v) => approved.includes(v))) {
    throw new PolicyError(422, 'MISMATCH', 'Images do not match the approved campaign');
  }
}

/**
 * Reel version. The Planner's saved reel (GET /campaigns/:id/reel) must equal the request: render, track, volumes
 * and offset. Nobody can swap the track or the video after approval. Any doubt refuses the post.
 */
export async function requireReelApproval(
  f: FetchFn,
  plannerUrl: string | undefined,
  authorization: string | undefined,
  req: ReelApproval
): Promise<void> {
  const base = await checkCampaign(f, plannerUrl, authorization, req, 'reel');
  const r = await get(f, `${base}/reel`, authorization!);
  compareReel(r, req);
}

function compareReel(r: any, req: ReelApproval): void {
  if (!r || typeof r !== 'object') throw new PolicyError(502, 'PLANNER_ERROR', 'Planner sent an unexpected answer. Nothing was posted.');
  const mismatch = (what: string): never => { throw new PolicyError(422, 'MISMATCH', `${what} does not match the approved campaign`); };
  if (String(r.render_id ?? '').toLowerCase() !== req.renderId.toLowerCase()) mismatch('The Reel video');
  const approvedAudio = r.audio_id === null || r.audio_id === undefined ? null : String(r.audio_id);
  if (approvedAudio !== (req.audio?.audioId ?? null)) mismatch('The music track');
  if (req.audio) {
    if (Number(r.audio_volume) !== req.audio.audioVolume || Number(r.video_volume) !== req.audio.videoVolume) mismatch('The volumes');
    if (Number(r.audio_offset_ms ?? 0) !== req.audio.offsetMs) mismatch('The audio offset');
  }
}

export interface PostApproval {
  campaignId: string;
  postId: string;
  kind: 'image' | 'reel';
  caption: string;
  targets: string[];
  variantIds: string[];
  reel?: Pick<ReelApproval, 'renderId' | 'audio'>;
}

/**
 * Same promise as requireApproval / requireReelApproval, for an EXTRA post (post id is not the campaign id): the campaign is
 * approved, and the Planner's saved post (GET /campaigns/:id/posts/:postId) equals the request in kind, caption, channels
 * and content. Approval stays on the campaign, so a campaign that is not approved posts nothing. Any doubt refuses.
 */
export async function requirePostApproval(
  f: FetchFn,
  plannerUrl: string | undefined,
  authorization: string | undefined,
  req: PostApproval
): Promise<string[]> {
  if (!plannerUrl) throw new PolicyError(503, 'NOT_CONFIGURED', 'Approval check is not configured (PLANNER_API_URL). Real posts are refused.');
  if (!authorization) throw new PolicyError(401, 'UNAUTHORIZED', 'Missing token');
  const base = `${plannerUrl.replace(/\/+$/, '')}/campaigns/${encodeURIComponent(req.campaignId)}`;
  const c = await get(f, base, authorization);
  if (!c || c.id !== req.campaignId) throw new PolicyError(502, 'PLANNER_ERROR', 'Planner sent an unexpected answer. Nothing was posted.');
  if (c.status !== 'approved') throw new PolicyError(409, 'NOT_APPROVED', `Campaign is ${String(c.status)}; only an approved campaign can be posted`);
  const p = await get(f, `${base}/posts/${encodeURIComponent(req.postId)}`, authorization);
  if (!p || String(p.id).toLowerCase() !== req.postId.toLowerCase() || String(p.campaign_id).toLowerCase() !== req.campaignId.toLowerCase() || p.legacy !== false) {
    throw new PolicyError(502, 'PLANNER_ERROR', 'Planner sent an unexpected answer. Nothing was posted.');
  }
  const mismatch = (what: string): never => { throw new PolicyError(422, 'MISMATCH', `${what} does not match the approved post`); };
  if (p.kind !== req.kind) mismatch('The post kind');
  if (p.caption !== req.caption) mismatch('The caption');
  if (!Array.isArray(p.channels) || !req.targets.every((t) => p.channels.includes(t))) mismatch('The channels');
  requireFacebookWithInstagram(p.channels);
  if (req.kind === 'image') {
    const approved: string[] = Array.isArray(p.assets) ? p.assets.map((r: any) => String(r.asset_variant_id).toLowerCase()) : [];
    const asked = req.variantIds.map((v) => v.toLowerCase());
    if (!approved.length || approved.length !== asked.length || !asked.every((v) => approved.includes(v))) mismatch('The images');
  } else {
    compareReel(p.reel, { campaignId: req.campaignId, caption: req.caption, targets: req.targets, renderId: req.reel!.renderId, audio: req.reel!.audio });
  }
  return p.channels;
}

export interface ItemApproval {
  /** The objective id. Stored as published_posts.campaign_id. */
  objectiveId: string;
  /** The media item id. Stored as published_posts.post_id. */
  itemId: string;
  kind: 'image' | 'reel';
  caption: string;
  targets: string[];
  variantIds: string[];
  reel?: Pick<ReelApproval, 'renderId' | 'audio'>;
}

/** An objective in one of these states may post. A paused, ended or archived objective posts nothing. */
const POSTABLE_OBJECTIVE = ['draft', 'active'];

/**
 * The gate for a media item of an objective: ONE read of the Planner item (GET /objectives/:id/items/:itemId, with the
 * caller's own token). The item must be approved by an admin (state 'approved'), belong to this objective, sit in an
 * objective that may post, and equal the request in kind, caption, channels and content. Any doubt refuses (fail closed).
 */
export async function requireItemApproval(
  f: FetchFn,
  plannerUrl: string | undefined,
  authorization: string | undefined,
  req: ItemApproval
): Promise<string[]> {
  if (!plannerUrl) throw new PolicyError(503, 'NOT_CONFIGURED', 'Approval check is not configured (PLANNER_API_URL). Real posts are refused.');
  if (!authorization) throw new PolicyError(401, 'UNAUTHORIZED', 'Missing token');
  const url = `${plannerUrl.replace(/\/+$/, '')}/objectives/${encodeURIComponent(req.objectiveId)}/items/${encodeURIComponent(req.itemId)}`;
  const p = await get(f, url, authorization);
  if (!p || String(p.id).toLowerCase() !== req.itemId.toLowerCase() || String(p.objective_id).toLowerCase() !== req.objectiveId.toLowerCase()) {
    throw new PolicyError(502, 'PLANNER_ERROR', 'Planner sent an unexpected answer. Nothing was posted.');
  }
  if (p.state !== 'approved') throw new PolicyError(409, 'NOT_APPROVED', `Post is ${String(p.state)}; only an approved post can be posted`);
  if (!POSTABLE_OBJECTIVE.includes(p.objective_status)) throw new PolicyError(409, 'NOT_APPROVED', `Objective is ${String(p.objective_status)}; nothing can be posted`);
  const mismatch = (what: string): never => { throw new PolicyError(422, 'MISMATCH', `${what} does not match the approved post`); };
  if (p.kind !== req.kind) mismatch('The post kind');
  if (p.caption !== req.caption) mismatch('The caption');
  if (!Array.isArray(p.channels) || !req.targets.every((t) => p.channels.includes(t))) mismatch('The channels');
  requireFacebookWithInstagram(p.channels);
  if (req.kind === 'image') {
    const approved: string[] = Array.isArray(p.assets) ? p.assets.map((r: any) => String(r.asset_variant_id).toLowerCase()) : [];
    const asked = req.variantIds.map((v) => v.toLowerCase());
    if (!approved.length || approved.length !== asked.length || !asked.every((v) => approved.includes(v))) mismatch('The images');
  } else {
    compareReel(p.reel, { campaignId: req.objectiveId, caption: req.caption, targets: req.targets, renderId: req.reel!.renderId, audio: req.reel!.audio });
  }
  return p.channels;
}
