// SQL for beat grids and offset calibrations. Parameterised; column lists are fixed.
import type { Queryable } from '../store.js';

/** The analyzer writes this number into every grid. A newer analyzer recomputes lazily on the next pick. */
export const CURRENT_ANALYZER_VERSION = Number(process.env.BEAT_ANALYZER_VERSION ?? 3); // 3: second finder (deploy the analyzer first); 2: mood_features
/** A 'pending' row older than this counts as failed and may be taken over. */
export const PENDING_TIMEOUT_MINUTES = 3;
export const RETENTION_DAYS = 90;

export interface GridRow {
  audio_id: string;
  status: 'pending' | 'ready' | 'failed';
  analyzer_version: number;
  grid: any;
  error: string | null;
  job_id: string | null;
  /** True when a pending row is older than the timeout. Computed in SQL so the clock is the database's. */
  stale: boolean;
  /** True when the 90-day retention has passed. */
  expired: boolean;
}

const COLS = `audio_id, status, analyzer_version, grid, error, job_id,
  (status = 'pending' AND requested_at < NOW() - INTERVAL '${PENDING_TIMEOUT_MINUTES} minutes') AS stale,
  (expires_at IS NOT NULL AND expires_at < NOW()) AS expired`;

export async function getGrid(db: Queryable, audioId: string): Promise<GridRow | null> {
  const { rows } = await db.query(`SELECT ${COLS} FROM audio_beat_grids WHERE audio_id = $1`, [audioId]);
  return rows[0] ?? null;
}

/** Inserts a pending row. Returns false when a row already exists (someone else got there first). */
export async function insertPending(db: Queryable, audioId: string, jobId: string, by: string): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO audio_beat_grids (audio_id, status, analyzer_version, job_id, requested_by)
     VALUES ($1, 'pending', $2, $3, $4) ON CONFLICT (audio_id) DO NOTHING RETURNING audio_id`,
    [audioId, CURRENT_ANALYZER_VERSION, jobId, by]
  );
  return rows.length === 1;
}

/**
 * Takes over an existing row for a new job. One guarded UPDATE: it refuses while a fresh pending job runs,
 * so two callers cannot both start an analysis. Returns false when it lost.
 */
export async function takeOver(db: Queryable, audioId: string, jobId: string, by: string): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE audio_beat_grids
        SET status = 'pending', analyzer_version = $2, job_id = $3, requested_by = $4, requested_at = NOW(),
            error = NULL, grid = NULL, analyzed_at = NULL
      WHERE audio_id = $1
        AND (status <> 'pending' OR requested_at < NOW() - INTERVAL '${PENDING_TIMEOUT_MINUTES} minutes')
      RETURNING audio_id`,
    [audioId, CURRENT_ANALYZER_VERSION, jobId, by]
  );
  return rows.length === 1;
}

/** Marks the job failed. Guarded by job_id so a newer job is never overwritten. */
export async function markFailed(db: Queryable, audioId: string, jobId: string, error: string): Promise<void> {
  await db.query(
    `UPDATE audio_beat_grids SET status = 'failed', error = $3, analyzed_at = NOW()
      WHERE audio_id = $1 AND job_id = $2 AND status = 'pending'`,
    [audioId, jobId, error.slice(0, 300)]
  );
}

/** Reading a ready grid extends its life. */
export async function touch(db: Queryable, audioId: string): Promise<void> {
  await db.query(`UPDATE audio_beat_grids SET expires_at = NOW() + INTERVAL '${RETENTION_DAYS} days' WHERE audio_id = $1 AND status = 'ready'`, [audioId]);
}

export async function deleteGrid(db: Queryable, audioId: string): Promise<void> {
  await db.query('DELETE FROM audio_beat_grids WHERE audio_id = $1', [audioId]);
}

// ---- calibrations -------------------------------------------------------------------------------------------

export interface NewCalibration {
  offsetMs: number;
  avErrorMs?: number | null;
  method: 'screen_recording' | 'ear_countdown' | 'manual';
  audioId?: string | null;
  igMediaId?: string | null;
  notes?: string | null;
  by: string;
}

const CAL_COLS = 'id, offset_ms, av_error_ms, method, audio_id, ig_media_id, status, notes, measured_by, measured_at';

export async function insertCalibration(db: Queryable, c: NewCalibration) {
  const { rows } = await db.query(
    `INSERT INTO audio_offset_calibrations (offset_ms, av_error_ms, method, audio_id, ig_media_id, notes, measured_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${CAL_COLS}`,
    [c.offsetMs, c.avErrorMs ?? null, c.method, c.audioId ?? null, c.igMediaId ?? null, c.notes ?? null, c.by]
  );
  return rows[0];
}

export async function setCalibrationStatus(db: Queryable, id: string, status: 'accepted' | 'rejected') {
  const { rows } = await db.query(
    `UPDATE audio_offset_calibrations SET status = $2 WHERE id = $1 RETURNING ${CAL_COLS}`,
    [id, status]
  );
  return rows[0] ?? null;
}

/** The current global offset: the latest accepted row, or 0 when none. */
export async function currentOffset(db: Queryable): Promise<{ offset_ms: number; calibration_id: string | null; measured_at: string | null }> {
  const { rows } = await db.query(
    `SELECT id, offset_ms, measured_at FROM audio_offset_calibrations WHERE status = 'accepted' ORDER BY measured_at DESC LIMIT 1`
  );
  const r = rows[0];
  return r ? { offset_ms: Number(r.offset_ms), calibration_id: r.id, measured_at: r.measured_at } : { offset_ms: 0, calibration_id: null, measured_at: null };
}
