import type { Box, SafeZone } from './types.js';
import { READ_ON } from './sources.js';

/**
 * The universal 9:16 safe box (HOUSE rule, not a vendor rule).
 * Keep text and logos inside x 6% to 82%, y 15% to 65% of the frame.
 * It is the intersection of Meta's UI zones (14% top, 35% bottom, 6% sides; vendor advice)
 * and the third-party right margin for Google and TikTok (about 18%).
 * Not yet tested against real overlay sizes from the Reel overlay code: see the handover.
 */
export const UNIVERSAL_SAFE_BOX: Readonly<Box> = Object.freeze({ x: 0.06, y: 0.15, w: 0.76, h: 0.5 });

export const UNIVERSAL_SAFE_ZONE: SafeZone = {
  id: 'universal_9x16',
  tag: 'house',
  severity: 'warn',
  box: { ...UNIVERSAL_SAFE_BOX },
  source_url: null,
  verified_on: READ_ON,
  note: 'house rule: intersection of Meta advice and third-party Google/TikTok margins',
};

const EPS = 1e-9;

/** True when `inner` lies fully inside `outer` (edges touching is inside). */
export function boxInside(inner: Box, outer: Box): boolean {
  return (
    inner.w >= 0 &&
    inner.h >= 0 &&
    inner.x >= outer.x - EPS &&
    inner.y >= outer.y - EPS &&
    inner.x + inner.w <= outer.x + outer.w + EPS &&
    inner.y + inner.h <= outer.y + outer.h + EPS
  );
}
