// The Reel branch of POST /publish. A Reel is made by Meta in minutes, so the call only STARTS it:
// it creates the Meta container (or Facebook video), stores a reel_jobs row and queues the first poll.
// The reel-poller Lambda finishes the job. A container is not a post, so a failure here is always 'failed', never 'unknown'.
import { randomUUID } from 'node:crypto';
import { audioConfiguration, GraphError, planForReel, type Graph, type PlannedRequest, type ReelRequest } from './graph.js';
import { PolicyError, requireItemApproval, requirePostApproval, requireReelApproval } from './campaign.js';
import { inspectReel, ReelError } from './reel.js';
import { finishJob, insertJob } from './reel-store.js';
import { log, scrub } from './redact.js';
import { requireFacebookPublished, requireInstagramRoom } from './fb-first.js';
import * as store from './store.js';
import type { PublishDeps, PublishInput, PublishOutcome } from './publish.js';

/** Sends a "poll this post's job" message to the reel-poller queue after a delay (SQS max delay is 900 s). */
export interface PollQueue {
  send(postId: string, delaySeconds: number): Promise<void>;
}

export const POLL_DELAY_SECONDS = 60;

const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function publishReel(deps: PublishDeps, input: PublishInput, userOid: string, authorization?: string): Promise<PublishOutcome> {
  const { db } = deps;
  const reel = input.reel!;
  const rr: ReelRequest = {
    videoUrl: reel.videoUrl,
    caption: input.caption,
    shareToFeed: reel.shareToFeed,
    coverMs: reel.coverMs,
    audio: reel.audio ? { audioId: reel.audio.audioId, audioVolume: reel.audio.audioVolume, videoVolume: reel.audio.videoVolume } : undefined,
  };

  // 0. A real post needs an approved Reel campaign that matches the request exactly.
  let approvedChannels: unknown = null;
  if (!input.dryRun) {
    if (input.itemId) {
      approvedChannels = await requireItemApproval(deps.fetch, deps.plannerUrl, authorization, {
        objectiveId: input.campaignId, itemId: input.itemId, kind: 'reel', caption: input.caption, targets: input.targets, variantIds: [],
        reel: { renderId: reel.renderId, audio: reel.audio },
      });
    } else if (input.postId.toLowerCase() === input.campaignId.toLowerCase()) {
      await requireReelApproval(deps.fetch, deps.plannerUrl, authorization, {
        campaignId: input.campaignId,
        caption: input.caption,
        targets: input.targets,
        renderId: reel.renderId,
        audio: reel.audio,
      });
    } else {
      approvedChannels = await requirePostApproval(deps.fetch, deps.plannerUrl, authorization, {
        campaignId: input.campaignId, postId: input.postId, kind: 'reel', caption: input.caption, targets: input.targets, variantIds: [],
        reel: { renderId: reel.renderId, audio: reel.audio },
      });
    }
  }

  // 1. Look at the file (Range request) before anything is stored or sent.
  try {
    await inspectReel(deps.fetch, reel.videoUrl, { bucket: deps.imageBucket, storageKey: reel.storageKey });
  } catch (err) {
    if (err instanceof ReelError) {
      log('reel refused', { code: 'BAD_REQUEST', message: err.message, campaign: input.campaignId });
    }
    throw err;
  }

  const base = { campaignId: input.campaignId, postId: input.postId, variantIds: [] as string[], caption: input.caption, attemptedBy: userOid };

  // 2. Plain dry run: no Meta call at all.
  if (input.dryRun && !input.containerMode) {
    const attemptId = await store.createAttempt(db, { key: `dry-run:${randomUUID()}`, campaignId: input.campaignId, attemptedBy: userOid, targets: input.targets, status: 'done' });
    const posts = [];
    const planned: PlannedRequest[] = [];
    for (const channel of input.targets) {
      planned.push(...planForReel(channel, deps.graphConfig, rr));
      posts.push(await store.insertPost(db, { ...base, attemptId, channel, status: 'dry_run' }));
    }
    return { status: 200, body: { dry_run: true, posts, planned_requests: planned } };
  }

  // 3. Container dry run (admin, one Meta write, no post): proves the file and the audio_id are accepted.
  if (input.dryRun) {
    if (input.targets.some((t) => t !== 'instagram')) throw new ReelError('dry_run "container" works for instagram only');
    if (!deps.graph) throw new PolicyError(503, 'NOT_CONFIGURED', 'Meta is not configured');
    const attemptId = await store.createAttempt(db, { key: `dry-run:${randomUUID()}`, campaignId: input.campaignId, attemptedBy: userOid, targets: input.targets, status: 'done' });
    const posts = [await store.insertPost(db, { ...base, attemptId, channel: 'instagram', status: 'dry_run' })];
    try {
      const containerId = await deps.graph.createInstagramReel(rr);
      const attempts = deps.container?.attempts ?? 5;
      const sleep = deps.container?.sleep ?? sleepDefault;
      let s = await deps.graph.instagramStatus(containerId);
      for (let i = 1; i < attempts && s.status_code === 'IN_PROGRESS'; i++) {
        await sleep(deps.container?.intervalMs ?? 3_000);
        s = await deps.graph.instagramStatus(containerId);
      }
      const copyright = s.status_code === 'FINISHED' ? await deps.graph.copyrightStatus(containerId) : null;
      // The container is left to expire (about 24 hours). Nothing is published.
      return { status: 200, body: { dry_run: 'container', posts, container: { container_id: containerId, status_code: s.status_code, status: s.status, copyright_check_status: copyright, audio_configuration: rr.audio ? JSON.parse(audioConfiguration(rr.audio)) : null } } };
    } catch (err) {
      if (err instanceof GraphError) throw new PolicyError(502, 'META_ERROR', scrub(err.message));
      throw err;
    }
  }

  // 4. Real post. Facebook first: Instagram alone needs a live Facebook post. Checked before the key is spent.
  await requireFacebookPublished(db, input.postId, input.targets, true);
  if (!input.targets.includes('instagram')) await requireInstagramRoom(deps.graph, approvedChannels, input.targets);
  // The attempt row is the lock: a repeated key never reaches Meta.
  if (!deps.queue) throw new PolicyError(503, 'NOT_CONFIGURED', 'The Reel queue is not configured (REEL_POLL_QUEUE_URL). Reels are refused.');
  const attemptId = await store.createAttempt(db, { key: input.key!, campaignId: input.campaignId, attemptedBy: userOid, targets: input.targets });
  if (!attemptId) return { status: 409, body: { dry_run: false, posts: await store.postsForKey(db, input.key!) } };
  const rows = [];
  for (const channel of input.targets) rows.push(await store.insertPost(db, { ...base, attemptId, channel, status: 'pending' }));

  // Instagram allows a fixed number of posts per 24 h. Meta's two pages disagree on the cap, so read the live number.
  let igFull: string | null = null;
  if (input.targets.includes('instagram') && deps.graph) {
    const lim = await deps.graph.publishingLimit().catch(() => null); // fail open: Meta refuses at the cap anyway
    if (lim && lim.used >= lim.total) igFull = `Instagram's daily publishing limit is reached (${lim.used} of ${lim.total}). Nothing was posted.`;
  }

  const posts = [];
  let started = 0;
  for (const row of rows) {
    try {
      if (!deps.graph) throw new GraphError('Meta token is not configured', 'api');
      if (igFull) throw new GraphError(row.channel === 'instagram' ? igFull : `Not posted because ${igFull}`, 'api');
      const containerId = row.channel === 'instagram' ? await deps.graph.createInstagramReel(rr) : await deps.graph.startFacebookReel(reel.videoUrl);
      // Facebook gets no Meta track: audio is accepted in the request and ignored there.
      await insertJob(db, { postId: row.id, attemptId, channel: row.channel, containerId, audioConfig: row.channel === 'instagram' ? rr.audio : null, delaySeconds: POLL_DELAY_SECONDS });
      await deps.queue.send(row.id, POLL_DELAY_SECONDS);
      started++;
      posts.push(row);
    } catch (err) {
      // Instagram refusing the container (a bad track included) fails the post. It is never retried without the music.
      const message = scrub(`${err instanceof Error ? err.message : 'Unexpected error'}${row.channel === 'instagram' && rr.audio ? ' Instagram did not accept the Reel with its music. Nothing was posted.' : ''}`);
      log('reel start failed', { channel: row.channel, post: row.id, error: message });
      await finishJob(db, row.id, 'failed', message); // no-op when no job row was written
      posts.push(await store.setPostResult(db, row.id, { status: 'failed', error: message }));
    }
  }
  await store.finishAttempt(db, attemptId);
  return started
    ? { status: 202, body: { dry_run: false, status: 'processing', posts } }
    : { status: 201, body: { dry_run: false, posts } };
}
