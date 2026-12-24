// Who is in the picture, and did the crop keep them (H4). Shared by the image, reframe and slideshow-canvas jobs.
//   resolveFocal  the master's focal box, else the union of the confirmed faces stored for its photo or clip.
//   focusCheck    the 'focus_kept' check: an error for faces and hand-drawn boxes, a warn for a guess from labels.
//   gateStatus    a row is never 'valid' while faces were detected and no focal box could be used to place the crop.
import type { CheckResult, SlotStatus } from '@frys/ad-specs';
import { union, type Box } from '../crop.js';
import type { RenderDeps } from './common.js';

/** A focal box that is cut by the window fails this check: the subject must stay in the picture. */
export const KEPT_MIN = 0.98;

export interface Focal { box: Box; source: string }
export interface FocusInfo {
  /** Fractions (0..1) of the upright frame, the shape of creative_masters.focal. */
  focal: Focal | null;
  /** Faces exist for this master but no box could be used: the crop was placed blind. */
  unverified: boolean;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const validBox = (b: any): b is Box => !!b && num(b.x) && num(b.y) && num(b.w) && num(b.h) && b.w > 0 && b.h > 0 && b.x >= 0 && b.y >= 0 && b.x + b.w <= 1.0001 && b.y + b.h <= 1.0001;

/** Stored face boxes ({left, top, width, height} fractions) of one Library asset. Only confirmed faces count. */
async function storedFaces(d: RenderDeps, assetId: unknown, range?: { from: number; to: number }): Promise<Box[]> {
  if (typeof assetId !== 'string') return [];
  const { rows } = await d.db.query("SELECT bbox, frame_ms FROM face_detections WHERE asset_id = $1 AND (review_state IS NULL OR review_state = 'confirmed')", [assetId]);
  return rows
    .filter((r: any) => !range || r.frame_ms === null || r.frame_ms === undefined || (Number(r.frame_ms) >= range.from && Number(r.frame_ms) <= range.to))
    .map((r: any) => r.bbox)
    .filter((b: any) => b && [b.left, b.top, b.width, b.height].every(num) && b.width > 0 && b.height > 0)
    .map((b: any): Box => {
      const x = Math.min(Math.max(b.left, 0), 1);
      const y = Math.min(Math.max(b.top, 0), 1);
      return { x, y, w: Math.min(b.width, 1 - x), h: Math.min(b.height, 1 - y) };
    })
    .filter((b: Box) => b.w > 0 && b.h > 0);
}

/**
 * A box a person drew (or one stored on the master) wins. Else a photo or clip master gets the union of its faces (source 'faces').
 * A video Reel master has faces in the ORIGINAL frame while its clean file is already a 9:16 crop, so the box cannot be mapped here:
 * it reports `unverified` instead. shortcut: map the Reel's own crop onto the face boxes to fill the focal box for video Reels too.
 */
export async function resolveFocal(d: RenderDeps, master: any): Promise<FocusInfo> {
  if (validBox(master.focal?.box)) return { focal: { box: master.focal.box, source: typeof master.focal.source === 'string' ? master.focal.source : 'default' }, unverified: false };
  const src = master.source ?? {};
  if (src.kind === 'photo' || src.kind === 'clip') {
    const range = src.kind === 'clip' && Number.isInteger(src.start_ms) && Number.isInteger(src.end_ms) ? { from: src.start_ms, to: src.end_ms } : undefined;
    const box = union(await storedFaces(d, src.asset_id, range));
    return { focal: box ? { box, source: 'faces' } : null, unverified: false };
  }
  if (src.kind === 'reel' && typeof src.reel_render_id === 'string') {
    const { rows } = await d.db.query('SELECT kind, spec FROM reel_renders WHERE id = $1', [src.reel_render_id]);
    if (rows[0]?.kind === 'video') return { focal: null, unverified: (await storedFaces(d, rows[0].spec?.asset_id)).length > 0 };
  }
  return { focal: null, unverified: false };
}

/** The 'focus_kept' check. `kept` is the share (0..1) of the focus box inside the window. */
export function focusCheck(kept: number, source: string, ok = kept >= KEPT_MIN): CheckResult {
  // Faces and a hand-drawn box are a promise to the person; a guess from labels is only a hint.
  const strict = source === 'faces' || source === 'manual';
  return {
    id: 'focus_kept' as CheckResult['id'], rule: null, level: strict ? 'error' : 'warn', ok, tag: 'house',
    message: ok ? 'the main subject is inside the crop' : `the crop cuts the main subject (${Math.round(kept * 100)}% kept). Move the focal box or pick another photo`,
    evidence: Math.round(kept * 100),
  };
}

/** Warn: faces were found but nothing placed the crop on them, so the row cannot be called valid. */
export const focusUnknownCheck = (): CheckResult => ({
  id: 'focus_unknown' as CheckResult['id'], rule: null, level: 'warn', ok: false, tag: 'house',
  message: 'people were found in this picture but no focal box is set, so the crop was not placed on them. Set a focal box to confirm',
});

/** 'valid' becomes 'valid_unverified' while a focus_unknown check is open. Every other status is left alone. */
export function gateStatus(status: SlotStatus, checks: readonly CheckResult[]): SlotStatus {
  return status === 'valid' && checks.some((c) => (c.id as string) === 'focus_unknown' && !c.ok) ? 'valid_unverified' : status;
}
