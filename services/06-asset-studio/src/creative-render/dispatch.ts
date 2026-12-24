// The dispatcher. One entry per job kind. V2 (images) adds `image_variant: imageVariantJob` below and one line in jobs.ts.
// A job handler gets (deps, {variant_id}) and returns a JobResult. It records its own result on the variant row and does not throw
// for a bad input or a failed render (a repeat would redo a long ffmpeg run). It throws only when it cannot reach the database.
import { CREATIVE_EVENT } from './jobs.js';
import type { JobHandler, RenderDeps } from './common.js';
import { videoRouterJob } from './video-reframe/index.js';
import { imageVariantJob } from './images/index.js';
import { isUuid } from '../creatives/master.js';

export const JOBS: Record<string, JobHandler> = {
  video_variant: videoRouterJob, // V3b: sends wide slots and clip or photo masters to the reframe job, the rest to V3a's videoVariantJob
  image_variant: imageVariantJob,
};

export interface QueueRecord {
  messageId: string;
  body: string;
}
export interface QueueEvent {
  Records?: QueueRecord[];
}

/** The job and variant id from a queue body: an EventBridge event {detail-type, detail:{job, variant_id}} or the bare {job, variant_id}. */
export function parseMessage(body: string): { job: string; variant_id: string } | null {
  try {
    const j = JSON.parse(body);
    const t = j?.['detail-type'];
    if (t !== undefined && t !== CREATIVE_EVENT) return null;
    const m = j?.detail ?? j;
    if (typeof m?.job !== 'string' || !isUuid(m?.variant_id)) return null;
    return { job: m.job, variant_id: m.variant_id };
  } catch {
    return null;
  }
}

/**
 * Runs each queued job. A bad or unknown message is dropped (logged, not retried: a retry cannot fix it).
 * A job that fails is recorded on its row by the job itself. Only a thrown error (database unreachable) is handed back to SQS.
 */
export async function handleCreativeMessages(d: RenderDeps, event: QueueEvent, jobs: Record<string, JobHandler> = JOBS): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const r of event.Records ?? []) {
    const m = parseMessage(r.body);
    const run = m && Object.prototype.hasOwnProperty.call(jobs, m.job) ? jobs[m.job] : null;
    if (!m || !run) {
      console.error('creative render: dropped a message', { messageId: r.messageId, job: m?.job });
      continue;
    }
    try {
      await run(d, { variant_id: m.variant_id });
    } catch (err) {
      console.error('creative render: job threw', { messageId: r.messageId, job: m.job, err: (err as Error)?.name });
      batchItemFailures.push({ itemIdentifier: r.messageId });
    }
  }
  return { batchItemFailures };
}

// Tier B: a slideshow Reel on a non-9:16 video slot is re-rendered from its photos (creative-canvas.ts). Other video jobs pass through.
import { withSlideshowCanvas } from '../creative-canvas.js';
JOBS.video_variant = withSlideshowCanvas(JOBS.video_variant);
