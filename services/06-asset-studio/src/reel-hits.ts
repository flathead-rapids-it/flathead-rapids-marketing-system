// Hit points (beat design 4.3 and 4.4 item 8): a short accent on a beat, as an ffmpeg expression of the OUTPUT FRAME NUMBER.
// A zoom pulse adds A * exp(-(n - n_hit) / tau) to the zoom from the hit frame on. A flash adds the same decay to brightness.
// Frame numbers are integers, so the accent starts on exactly the planned frame.

/** Same number as PULSE_ZOOM in packages/reel-plan/src/styles.ts: the planner's face-safe limit assumes it. */
export const PULSE_ZOOM = 0.04;
/** Photosensitivity rule (design 3.3 rule 10): a flash changes brightness by at most this much. */
export const MAX_FLASH = 0.25;
/** At most this many hits are compiled into one photo clip (design 4.3). The rest are dropped and counted. */
export const MAX_HITS_PER_CLIP = 3;
export const FLASH_TAU_FRAMES = 4;

export interface HitInput {
  /** Output frame (Reel time) of the accent. */
  frame: number;
  type: 'zoom_pulse' | 'flash';
  strength: number;
}

const num = (v: number): string => String(Number(v.toFixed(6)));

/** tau = a quarter of a beat, in frames, never below 2 (a 1-frame decay would be a single-frame blink). */
export const tauFrames = (beatFrames: number): number => Math.max(2, Math.round(beatFrames / 4));

/** `gte(v,n)*exp(-max(0,v-n)/tau)`: 0 before the hit frame, 1 at it, then decays. max(0, ...) keeps exp from overflowing before the hit. */
const decay = (v: string, n: number, tau: number): string => `gte(${v},${n})*exp(-max(0,${v}-${n})/${tau})`;

/** Sum of pulse terms (empty string when there are none). `v` is the frame variable: `on` in zoompan, `n` in other filters. */
export function pulseExpr(hits: HitInput[], v: 'on' | 'n', tau: number): string {
  return hits
    .filter((h) => h.type === 'zoom_pulse' && h.strength > 0)
    .map((h) => `${num(Math.min(1, h.strength) * PULSE_ZOOM)}*${decay(v, h.frame, tau)}`)
    .join('+');
}

/** eq brightness expression for flash hits, or null. */
export function flashExpr(hits: HitInput[]): string | null {
  const parts = hits.filter((h) => h.type === 'flash' && h.strength > 0).map((h) => `${num(Math.min(MAX_FLASH, h.strength))}*${decay('n', h.frame, FLASH_TAU_FRAMES)}`);
  return parts.length ? parts.join('+') : null;
}

/** The first MAX_HITS_PER_CLIP hits (by frame) and how many were left out. */
export function limitHits<T extends HitInput>(hits: T[]): { kept: T[]; dropped: number } {
  const sorted = [...hits].sort((a, b) => a.frame - b.frame);
  return { kept: sorted.slice(0, MAX_HITS_PER_CLIP), dropped: Math.max(0, sorted.length - MAX_HITS_PER_CLIP) };
}

/** The zoom of a pulse hit as a plain number, for tests and the jitter harness (the expression's value at frame n). */
export function pulseValue(h: HitInput, n: number, tau: number): number {
  return n < h.frame ? 0 : Math.min(1, h.strength) * PULSE_ZOOM * Math.exp(-(n - h.frame) / tau);
}
