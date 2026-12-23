// The nightly sweep: finds photos that should have a face scan and have none (a lost event, a dead lease, a failed
// try with attempts left, a photo the cap paused, a copy that is no longer hidden), and queues them. It also finishes
// face ops a crash left half done and ends expired undo windows. It never calls Rekognition itself.
import { LEASE_MINUTES, MAX_ATTEMPTS, SWEEP_LIMIT, VIDEO_LEASE_MINUTES, SWEEP_WINDOW_DAYS, WORST_CASE_PHOTO_USD, monthlyCapUsd } from './face-config.js';
import { finishErase } from './face-erase.js';
import { recoverOps, retireExpired } from './face-ops.js';
import { monthOf, monthSpend, scanEnabled, videoEnabled } from './face-spend.js';
import type { FaceDeps } from './faces.js';

/**
 * Photos (or videos) that should have a face scan and have none. A video also needs its playback copy, or to be an hour old
 * (a video that cannot be converted still gets scanned from the original).
 */
export async function findScanCandidates(db: FaceDeps['db'], limit = SWEEP_LIMIT, media: 'photo' | 'video' = 'photo'): Promise<{ id: string; storage_key: string }[]> {
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key
       FROM media_assets m LEFT JOIN face_scans s ON s.asset_id = m.id
      WHERE m.media_type = $4 AND m.status = 'active'
        AND ($4 = 'photo' OR EXISTS (SELECT 1 FROM asset_playback p WHERE p.asset_id = m.id) OR m.created_at < NOW() - INTERVAL '1 hour')
        AND NOT EXISTS (SELECT 1 FROM asset_dup_links dl WHERE dl.asset_id = m.id AND dl.state = 'hidden')
        AND ( (s.asset_id IS NULL AND m.created_at > NOW() - ($5::int * INTERVAL '1 day'))
           OR s.status = 'budget_paused'
           OR (s.status = 'queued' AND (s.reason IS DISTINCT FROM 'deadline' OR COALESCE(s.attempts, 0) < $2))
           OR (s.status = 'failed' AND COALESCE(s.attempts, 0) < $2)
           OR (s.status = 'scanning' AND (s.claimed_at IS NULL OR s.claimed_at < NOW() - ($3::int * INTERVAL '1 minute')))
           OR (s.status = 'skipped' AND s.reason = 'hidden_duplicate') )
      ORDER BY m.sort_at DESC NULLS LAST, m.id
      LIMIT $1`,
    [limit, MAX_ATTEMPTS, media === 'video' ? VIDEO_LEASE_MINUTES : LEASE_MINUTES, media, SWEEP_WINDOW_DAYS]
  );
  return rows;
}

export interface SweepResult {
  queued: number;
  recovered: number;
  retired: number;
  /** Why no photo was queued, when none was. */
  held?: 'disabled' | 'monthly_cap';
}

/** `enqueue` sends photo ids to the scan queue (10 at a time is fine). */
export async function runSweep(d: FaceDeps, enqueue: (assetIds: string[]) => Promise<void>, limit = SWEEP_LIMIT, enqueueVideo?: (assetIds: string[]) => Promise<void>): Promise<SweepResult> {
  // An erase that a crash left half done is finished first: the family asked for this data to be gone.
  const { rows: erasing } = await d.db.query("SELECT id FROM face_ops WHERE kind = 'person_erase' AND status = 'applying' AND created_at < NOW() - INTERVAL '10 minutes' LIMIT 5");
  for (const e of erasing) await finishErase(d, e.id);
  const recovered = (await recoverOps(d)) + erasing.length;
  const retired = await retireExpired(d);
  if (!(await scanEnabled(d.db))) return { queued: 0, recovered, retired, held: 'disabled' };
  // Not even one more photo fits under the cap: queue nothing (the scans would only pause themselves).
  if ((await monthSpend(d.db, monthOf())) + WORST_CASE_PHOTO_USD > monthlyCapUsd()) return { queued: 0, recovered, retired, held: 'monthly_cap' };
  const found = await findScanCandidates(d.db, limit);
  for (let i = 0; i < found.length; i += 10) await enqueue(found.slice(i, i + 10).map((r) => r.id));
  let queued = found.length;
  if (enqueueVideo && (await videoEnabled(d.db))) {
    const videos = await findScanCandidates(d.db, Math.max(10, Math.floor(limit / 10)), 'video'); // videos cost up to 11x a photo: fewer per night
    for (let i = 0; i < videos.length; i += 10) await enqueueVideo(videos.slice(i, i + 10).map((r) => r.id));
    queued += videos.length;
  }
  return { queued, recovered, retired };
}
