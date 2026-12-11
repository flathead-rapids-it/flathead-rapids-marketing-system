import { PACING } from './pacing.js';
import type { Style } from './types.js';

export interface StyleRules {
  /** Shortest hold of one photo (design 3.3 style table). Never below 4 frames. */
  minHoldMs: number;
  /** Cost of a cut that is not on a downbeat. Higher keeps more cuts on bar lines. */
  offDownbeatPenalty: number;
  /** Share of cuts that should land on a downbeat. Reported by check as a warning when missed. */
  downbeatShare: number;
  /** Zoom per second of hold and its ceiling. 0 means photos stay still. */
  zoomPerSec: number;
  zoomCap: number;
  /** Speed-ramp groups: how many bars must lie between two groups, 0 = only one group in total. */
  rampSpacingBars: number;
}

export const STYLES: Record<Style, StyleRules> = {
  // minHoldMs comes from PACING (pacing.ts), the one table for hold times.
  calm: { minHoldMs: PACING.calm.minHoldMs, offDownbeatPenalty: 40, downbeatShare: 0.8, zoomPerSec: 0.02, zoomCap: 1.08, rampSpacingBars: 0 },
  punchy: { minHoldMs: PACING.punchy.minHoldMs, offDownbeatPenalty: 25, downbeatShare: 0.6, zoomPerSec: 0.03, zoomCap: 1.08, rampSpacingBars: 4 },
  hype: { minHoldMs: PACING.hype.minHoldMs, offDownbeatPenalty: 15, downbeatShare: 0.4, zoomPerSec: 0, zoomCap: 1, rampSpacingBars: 2 },
};

export const MAX_HOLD_MS = 8000;
export const MIN_FRAMES = 4;
export const MAX_CLIPS = 48;
export const MAX_RAMPS = 8;
/** One hit-pulse step is this much zoom at strength 1. */
export const PULSE_ZOOM = 0.04;
export const MAX_FLASH = 0.25;
