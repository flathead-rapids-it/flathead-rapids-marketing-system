// SQL for reel_jobs. Parameterised; column lists are fixed.
import type { Queryable } from './store.js';

export type JobPhase = 'container' | 'processing' | 'publishing' | 'done' | 'failed' | 'unknown';

export interface ReelJob {
  post_id: string;
  attempt_id: string;
  channel: 'facebook' | 'instagram';
  phase: JobPhase;
  container_id: string | null;
  polls: number;
  next_poll_at: string | null;
  audio_config: unknown;
  last_status: string | null;
}

const COLS = 'post_id, attempt_id, channel, phase, container_id, polls, next_poll_at, audio_config, last_status';

export async function insertJob(
  db: Queryable,
  j: { postId: string; attemptId: string; channel: string; containerId: string; audioConfig: unknown; delaySeconds: number }
): Promise<void> {
  await db.query(
    `INSERT INTO reel_jobs (post_id, attempt_id, channel, phase, container_id, audio_config, next_poll_at)
     VALUES ($1, $2, $3, 'container', $4, $5, NOW() + ($6 || ' seconds')::interval)
     ON CONFLICT (post_id) DO NOTHING`,
    [j.postId, j.attemptId, j.channel, j.containerId, j.audioConfig ? JSON.stringify(j.audioConfig) : null, String(j.delaySeconds)]
  );
}

export async function getJob(db: Queryable, postId: string): Promise<ReelJob | null> {
  const { rows } = await db.query(`SELECT ${COLS} FROM reel_jobs WHERE post_id = $1`, [postId]);
  return rows[0] ?? null;
}

/** Records one poll that found the container still working. Only an open job is touched. */
export async function recordPoll(db: Queryable, postId: string, lastStatus: string, delaySeconds: number): Promise<ReelJob | null> {
  const { rows } = await db.query(
    `UPDATE reel_jobs
        SET phase = 'processing', polls = polls + 1, last_status = $2,
            next_poll_at = NOW() + ($3 || ' seconds')::interval, updated_at = NOW()
      WHERE post_id = $1 AND phase IN ('container', 'processing') RETURNING ${COLS}`,
    [postId, lastStatus.slice(0, 200), String(delaySeconds)]
  );
  return rows[0] ?? null;
}

/**
 * The one guard that stops a double publish: only the delivery that moves the job from an open phase
 * to 'publishing' may call Meta's publish step. A duplicate SQS delivery gets false.
 */
export async function claimForPublish(db: Queryable, postId: string, lastStatus: string): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE reel_jobs SET phase = 'publishing', last_status = $2, updated_at = NOW()
      WHERE post_id = $1 AND phase IN ('container', 'processing') RETURNING post_id`,
    [postId, lastStatus.slice(0, 200)]
  );
  return rows.length === 1;
}

export async function finishJob(db: Queryable, postId: string, phase: 'done' | 'failed' | 'unknown', lastStatus?: string): Promise<void> {
  await db.query(
    `UPDATE reel_jobs SET phase = $2, last_status = COALESCE($3, last_status), next_poll_at = NULL, updated_at = NOW()
      WHERE post_id = $1 AND phase IN ('container', 'processing', 'publishing')`,
    [postId, phase, lastStatus ? lastStatus.slice(0, 200) : null]
  );
}
