// The Reel poller. One SQS message = one poll of one reel_jobs row.
// It reads Meta's status. Still working: queue the next poll. Ready: claim the job with ONE guarded UPDATE,
// then publish. Error: record 'failed'. A publish with no answer is 'unknown' and is never retried.
import { GraphError, type Graph } from './graph.js';
import { log, scrub } from './redact.js';
import { claimForPublish, finishJob, getJob, recordPoll, type ReelJob } from './reel-store.js';
import { POLL_DELAY_SECONDS, type PollQueue } from './reel-publish.js';
import { FB_DID_NOT_POST } from './fb-first.js';
import * as store from './store.js';

/** shortcut: 10 polls at 60 s. A long clip may need more than Meta's suggested 5 minutes (unverified); raise when real Reels show it. */
export const MAX_POLLS = 10;
/** An Instagram Reel that is ready may wait for Facebook this long (25 polls at 60 s). The Instagram container expires after 24 h. */
export const MAX_POLLS_FB_WAIT = 25;

export interface PollerDeps {
  db: store.Queryable;
  /** Null when the Meta token is not configured: the message is retried and ends in the DLQ. */
  graph: () => Graph | null;
  queue: PollQueue;
  /** Called once with the final post row (published, failed or unknown). Errors from it are logged and ignored. */
  onSettled?: (post: any) => Promise<void>;
  maxPolls?: number;
}

export type PollOutcome = 'skipped' | 'queued' | 'published' | 'failed' | 'unknown';

type Reading = { kind: 'working'; text: string } | { kind: 'ready' } | { kind: 'error'; text: string } | { kind: 'odd'; text: string };

async function read(g: Graph, job: ReelJob): Promise<Reading> {
  if (job.channel === 'instagram') {
    const s = await g.instagramStatus(job.container_id!);
    if (s.status_code === 'FINISHED') return { kind: 'ready' };
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') {
      return { kind: 'error', text: `Instagram could not process the Reel (${s.status_code}${s.status ? `: ${s.status}` : ''}). Nothing was posted.` };
    }
    if (s.status_code === 'PUBLISHED') return { kind: 'odd', text: 'Instagram says this Reel is already published' };
    return { kind: 'working', text: s.status_code || 'IN_PROGRESS' };
  }
  const s = await g.facebookReelStatus(job.container_id!);
  // Meta keeps a Facebook Reel at 'upload_complete' (processing 'not_started') until the finish call, so that
  // state means "ready to finish". Waiting for 'ready' never ends (found in production, 2026-12-19).
  if (['ready', 'upload_complete'].includes(s.video_status) && ['complete', 'completed'].includes(s.upload_status)) return { kind: 'ready' };
  if (['error', 'expired'].includes(s.video_status) || s.upload_status === 'error') {
    return { kind: 'error', text: `Facebook could not process the Reel (${s.video_status || s.upload_status})` };
  }
  return { kind: 'working', text: `${s.video_status || 'processing'}/${s.upload_status || 'uploading'}` };
}

/** A Meta refusal of the whole app (error 200, subcode 5258005) is a clear, temporary message. Never retried blindly. */
function failText(err: GraphError): string {
  return err.message.includes('5258005')
    ? 'Meta has blocked this app for now (error 5258005). Nothing was posted. Try again later.'
    : err.message;
}

async function settle(deps: PollerDeps, post: any): Promise<void> {
  if (!deps.onSettled || !post) return;
  try { await deps.onSettled(post); } catch (err) { log('settle hook failed', { post: post.id, error: scrub((err as Error).message) }); }
}

async function fail(deps: PollerDeps, postId: string, message: string, status: 'failed' | 'unknown' = 'failed'): Promise<PollOutcome> {
  const text = scrub(message);
  await finishJob(deps.db, postId, status, text);
  const post = await store.setPostResult(deps.db, postId, { status, error: text });
  log('reel job ended', { post: postId, status, error: text });
  await settle(deps, post);
  return status;
}

export async function pollReel(deps: PollerDeps, postId: string): Promise<PollOutcome> {
  const { db } = deps;
  const job = await getJob(db, postId);
  if (!job || (job.phase !== 'container' && job.phase !== 'processing')) return 'skipped'; // duplicate or late delivery
  const post = await store.getPost(db, postId);
  if (!post || post.status !== 'pending') return 'skipped';
  const g = deps.graph();
  if (!g) throw new Error('Meta is not configured'); // SQS retries, then the DLQ

  let r: Reading;
  try {
    r = await read(g, job);
  } catch (err) {
    if (err instanceof GraphError && err.kind !== 'network') return fail(deps, postId, failText(err));
    if (!(err instanceof GraphError)) throw err;
    r = { kind: 'working', text: 'Meta did not answer' }; // a failed read counts as a poll, so it cannot loop forever
  }

  if (r.kind === 'error') return fail(deps, postId, r.text);
  if (r.kind === 'odd') return fail(deps, postId, r.text, 'unknown'); // never publish on top of this

  // Instagram: stop on a copyright match. A check still running counts as "not ready yet".
  if (r.kind === 'ready' && job.channel === 'instagram') {
    try {
      const c = await g.copyrightStatus(job.container_id!);
      if (c.matches_found) return fail(deps, postId, 'Instagram found a copyright match in this Reel. Nothing was posted.');
      if (c.status === 'in_progress') r = { kind: 'working', text: 'copyright check running' };
    } catch (err) {
      // shortcut: a failed read of the copyright field does not block the post (Meta-attached tracks should not match). Logged.
      log('copyright read failed', { post: postId, error: scrub((err as Error).message) });
    }
  }

  // Facebook first. An Instagram Reel that is ready waits until the Facebook Reel of the same post is live.
  // Facebook failed, unknown or never started: Instagram ends 'failed' and nothing goes public.
  let waitingForFacebook = false;
  if (r.kind === 'ready' && job.channel === 'instagram') {
    const fb = await store.facebookState(db, post.post_id, job.attempt_id);
    if (fb === 'pending') { r = { kind: 'working', text: 'waiting for Facebook' }; waitingForFacebook = true; }
    else if (fb !== 'published') return fail(deps, postId, FB_DID_NOT_POST);
  }

  if (r.kind === 'working') {
    if (job.polls + 1 >= (deps.maxPolls ?? (waitingForFacebook ? MAX_POLLS_FB_WAIT : MAX_POLLS))) return fail(deps, postId, 'Meta did not finish the Reel in time. Nothing was posted.');
    await recordPoll(db, postId, r.text, POLL_DELAY_SECONDS);
    await deps.queue.send(postId, POLL_DELAY_SECONDS);
    return 'queued';
  }

  // Ready. Only the delivery that wins this UPDATE may publish.
  if (!(await claimForPublish(db, postId, 'FINISHED'))) return 'skipped';
  try {
    const id = job.channel === 'instagram' ? await g.publishInstagram(job.container_id!) : await g.finishFacebookReel(job.container_id!, post.caption);
    const permalink = await g.permalink(job.channel, id);
    const done = await store.setPostResult(db, postId, { status: 'published', channelPostId: id, permalink });
    await finishJob(db, postId, 'done');
    log('reel published', { post: postId, channel: job.channel });
    await settle(deps, done);
    return 'published';
  } catch (err) {
    // No answer from Meta (or anything else unexpected after the claim): the Reel may exist. Final, never retried.
    if (err instanceof GraphError && err.kind !== 'unknown') return fail(deps, postId, failText(err));
    return fail(deps, postId, err instanceof Error ? err.message : 'Unexpected error', 'unknown');
  }
}

/** SQS event handler (batch size 1). A thrown error returns the message to the queue. */
export async function handleReelPoll(deps: PollerDeps, event: { Records?: { body: string }[] }): Promise<PollOutcome[]> {
  const out: PollOutcome[] = [];
  for (const rec of event.Records ?? []) {
    let postId: unknown;
    try { postId = JSON.parse(rec.body)?.post_id; } catch { postId = undefined; }
    if (typeof postId !== 'string' || !/^[0-9a-f-]{36}$/i.test(postId)) { log('poll message ignored', { reason: 'bad body' }); continue; }
    out.push(await pollReel(deps, postId));
  }
  return out;
}
