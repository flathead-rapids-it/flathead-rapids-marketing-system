// The money side of face scans: an append-only ledger (face_spend), a monthly cap, and a kill switch.
//
// Reserve, then settle: before any Rekognition call a scan reserves its worst case; when it ends (any way it ends) it
// adds one settle row of (what it really used - what it reserved). The month's spend is the SUM of the rows. Rows are
// never updated or deleted (the database role has no UPDATE or DELETE on face_spend). A scan that dies without settling
// keeps its reservation: the ledger errs on the side of too much spend, never too little.
//
// The cap check, the lock bump and the reserve row are one transaction. Every reservation writes the same face_flags
// row (spend_lock), so two scans at the cap cannot both pass: DSQL fails the second at commit and it runs again.
import { COST_PER_CALL_USD, monthlyCapUsd } from './face-config.js';
import type { Db } from './routes/variants.js';

export const monthOf = (d: Date = new Date()): string => d.toISOString().slice(0, 7);

export interface SpendOpts {
  /** 'YYYY-MM' (UTC). Defaults to now. */
  month?: string;
  /** Marks test spend so it can be counted on its own (for example 'test-round1'). */
  tag?: string;
  cap?: number;
}

export async function monthSpend(db: Pick<Db, 'query'>, month: string = monthOf(), tag?: string): Promise<number> {
  const { rows } = await db.query(`SELECT COALESCE(SUM(usd), 0) AS usd FROM face_spend WHERE month = $1 ${tag ? 'AND tag = $2' : ''}`, tag ? [month, tag] : [month]);
  return Number(rows[0].usd);
}

/** The scan switch. FACE_SCAN_ENABLED=false (environment) or face_flags scan_enabled='false' (database, no deploy) stops every new call. */
export async function scanEnabled(db: Pick<Db, 'query'>, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (env.FACE_SCAN_ENABLED === 'false') return false;
  const { rows } = await db.query("SELECT value FROM face_flags WHERE key = 'scan_enabled'");
  return rows[0]?.value !== 'false';
}

/**
 * Video scans are OFF until the owner turns them on (face_flags video_enabled = 'true', or FACE_VIDEO_ENABLED=true): the owner's recorded decision on AWS using face images (see docs/faces-backfill.md) comes first, and a video costs up to 11 times a photo. Photos are not affected.
 */
export async function videoEnabled(db: Pick<Db, 'query'>, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (env.FACE_VIDEO_ENABLED === 'true') return true;
  const { rows } = await db.query("SELECT value FROM face_flags WHERE key = 'video_enabled'");
  return rows[0]?.value === 'true';
}

/** Reserves `usd` for a scan of `assetId`. False when the month would go over the cap (nothing is written then). */
export async function reserve(db: Db, assetId: string, usd: number, calls: number, o: SpendOpts = {}): Promise<boolean> {
  if (!db.transaction) throw new Error('This database handle has no transaction support');
  const month = o.month ?? monthOf();
  const cap = o.cap ?? monthlyCapUsd();
  return db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO face_flags (key, value, updated_at) VALUES ('spend_lock', '1', NOW())
       ON CONFLICT (key) DO UPDATE SET value = CASE WHEN face_flags.value = '1' THEN '2' ELSE '1' END, updated_at = NOW()`
    );
    const { rows } = await tx.query('SELECT COALESCE(SUM(usd), 0) AS usd FROM face_spend WHERE month = $1', [month]);
    // Round to the ledger's six decimals so 0.051 + 19.949 is exactly the cap.
    if (Math.round((Number(rows[0].usd) + usd) * 1e6) / 1e6 > cap) return false;
    await tx.query("INSERT INTO face_spend (month, asset_id, kind, usd, calls, tag) VALUES ($1, $2, 'reserve', $3, $4, $5)", [month, assetId, usd, calls, o.tag ?? null]);
    return true;
  });
}

/** Closes a reservation: one row of (actual - reserved), in dollars and in calls, so SUM(calls) is the real call count. Call it on every exit of a scan. */
export async function settle(db: Pick<Db, 'query'>, assetId: string, reserved: { usd: number; calls: number }, actualCalls: number, o: SpendOpts = {}): Promise<void> {
  const delta = Math.round((actualCalls * COST_PER_CALL_USD - reserved.usd) * 1e6) / 1e6;
  await db.query("INSERT INTO face_spend (month, asset_id, kind, usd, calls, tag) VALUES ($1, $2, 'settle', $3, $4, $5)", [o.month ?? monthOf(), assetId, delta, actualCalls - reserved.calls, o.tag ?? null]);
}

/**
 * The owner's recorded decision on AWS using face images (face_flags owner_decision). Only 'accept' opens the gate.
 * Same row the backfill tool reads (scripts/lib/backfill-faces.mjs decisionStatus); a missing row means closed.
 */
export async function ownerDecisionAccepted(db: Pick<Db, 'query'>): Promise<boolean> {
  const { rows } = await db.query("SELECT value FROM face_flags WHERE key = 'owner_decision'");
  return rows[0]?.value === 'accept';
}
