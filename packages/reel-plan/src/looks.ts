// Looks (design 3.3): six colour looks for a Reel. One recipe per look, used twice: the render turns it into an ffmpeg
// filter (services/06-asset-studio/src/reel-looks.ts) and the preview runs applyLook on the pixels of the canvas.
// Pure code. A look is data, not code, so the browser and ffmpeg cannot drift apart without a test noticing.

export const LOOK_NAMES = ['none', 'warm', 'cool', 'vivid', 'bw', 'faded'] as const;
export type LookName = (typeof LOOK_NAMES)[number];

export const LOOK_LABELS: Record<LookName, string> = { none: 'None', warm: 'Warm', cool: 'Cool', vivid: 'Vivid', bw: 'Black and white', faded: 'Faded' };

/** sat: 1 keeps colour, 0 is grey. contrast: 1 keeps it, pivot at mid grey. gain and lift are per channel R, G, B, in 0..1 units. */
export type LookRecipe = { sat: number; contrast: number; gain: [number, number, number]; lift: [number, number, number] };

export const LOOKS: Record<Exclude<LookName, 'none'>, LookRecipe> = {
  warm: { sat: 1.05, contrast: 1.04, gain: [1.08, 1.0, 0.9], lift: [0.01, 0.005, 0] },
  cool: { sat: 1.0, contrast: 1.04, gain: [0.93, 1.0, 1.1], lift: [0, 0, 0.01] },
  vivid: { sat: 1.4, contrast: 1.1, gain: [1, 1, 1], lift: [0, 0, 0] },
  bw: { sat: 0, contrast: 1.1, gain: [1, 1, 1], lift: [0, 0, 0] },
  faded: { sat: 0.8, contrast: 0.85, gain: [1, 1, 1], lift: [0.03, 0.03, 0.04] },
};

/** Rec. 709 luma weights. The colour matrix of every look uses them. */
export const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

export const isLookName = (v: unknown): v is LookName => typeof v === 'string' && (LOOK_NAMES as readonly string[]).includes(v);

/** The 3x3 colour matrix (rows R, G, B) of a recipe: sat * identity + (1 - sat) * luma. */
export function lookMatrix(r: LookRecipe): number[][] {
  return [0, 1, 2].map((row) => [0, 1, 2].map((col) => (row === col ? r.sat : 0) + (1 - r.sat) * LUMA[col]));
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** One pixel, channels 0..255 in and out (not rounded). The same order as the ffmpeg filter: colour matrix, then contrast, gain and lift per channel. */
export function applyLook(name: LookName, r: number, g: number, b: number): [number, number, number] {
  if (name === 'none') return [r, g, b];
  const k = LOOKS[name];
  const m = lookMatrix(k);
  const rgb = [r / 255, g / 255, b / 255];
  return [0, 1, 2].map((ch) => {
    const mixed = clamp01(m[ch][0] * rgb[0] + m[ch][1] * rgb[1] + m[ch][2] * rgb[2]);
    return clamp01(((mixed - 0.5) * k.contrast + 0.5) * k.gain[ch] + k.lift[ch]) * 255;
  }) as [number, number, number];
}

/** Changes RGBA bytes in place (a canvas ImageData.data). Alpha stays. Uses 256-entry tables when a look has no colour mixing; otherwise per pixel. */
export function applyLookToData(name: LookName, data: Uint8ClampedArray): void {
  if (name === 'none') return;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const p = applyLook(name, data[i], data[i + 1], data[i + 2]);
    data[i] = p[0];
    data[i + 1] = p[1];
    data[i + 2] = p[2];
  }
}

/** Reads a look from a URL or a saved draft: a known name, else 'none'. */
export const readLook = (v: unknown): LookName => (isLookName(v) ? v : 'none');
