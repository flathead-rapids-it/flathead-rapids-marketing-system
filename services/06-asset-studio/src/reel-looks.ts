// Looks in the render (O6): one ffmpeg filter text per look, built from the same recipe the browser preview uses (@frys/reel-plan looks.ts).
// colorchannelmixer does the colour (saturation) and lutrgb does contrast, gain and lift, in RGB. No files, no LUT images.
import { LOOKS, LOOK_NAMES, isLookName, lookMatrix, type LookName } from '@frys/reel-plan';

const n = (v: number): string => String(Number(v.toFixed(6)));

/** The ffmpeg filter text for a look, or null for 'none' and for any name that is not a look. Goes in a chain before NORMALISE (RGB maths, full range for stills). */
export function lookFilter(name: string | undefined): string | null {
  if (!name || name === 'none' || !isLookName(name)) return null;
  const k = LOOKS[name as keyof typeof LOOKS];
  const m = lookMatrix(k);
  const keys = ['r', 'g', 'b'];
  const mix = keys.flatMap((o, row) => keys.map((i, col) => `${o}${i}=${n(m[row][col])}`)).join(':');
  // +0.5 rounds to the nearest level (lutrgb cuts the decimals off).
  const lut = keys.map((c, ch) => `${c}='clip(clip(((val/maxval-0.5)*${n(k.contrast)}+0.5)*${n(k.gain[ch])}+${n(k.lift[ch])},0,1)*maxval+0.5,0,maxval)'`).join(':');
  return `colorchannelmixer=${mix},lutrgb=${lut}`;
}

/** The look of one photo: its own, else the Reel's. */
export function lookFor(look: string | undefined, looks: Record<string, string> | undefined, variantId: string): string | undefined {
  return looks?.[variantId] ?? look;
}

/** Joins a look with the filters after it ("look,NORMALISE"), or returns them unchanged for no look. */
export const withLook = (name: string | undefined, rest: string): string => {
  const f = lookFilter(name);
  return f ? `${f},${rest}` : rest;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks `look` and `looks` of a request (a trust boundary): known names only; photo ids from this Reel only (others are dropped).
 * 'none' is stored as nothing. Returns a clean copy to merge into the spec.
 */
export function checkLooks(look: unknown, looks: unknown, keep: string[]): { look?: LookName; looks?: Record<string, LookName> } | { error: string } {
  const known = `Look must be one of: ${LOOK_NAMES.join(', ')}`;
  const out: { look?: LookName; looks?: Record<string, LookName> } = {};
  if (look !== undefined && look !== null) {
    if (!isLookName(look)) return { error: known };
    if (look !== 'none') out.look = look;
  }
  if (looks !== undefined && looks !== null) {
    if (typeof looks !== 'object' || Array.isArray(looks)) return { error: 'looks must be an object of photo ids' };
    const per: Record<string, LookName> = {};
    for (const [id, v] of Object.entries(looks as Record<string, unknown>)) {
      if (!UUID.test(id)) return { error: 'looks keys must be photo ids' };
      if (!isLookName(v)) return { error: known };
      // Ids match without regard to case (stored under the Reel's own spelling). A photo used twice in one Reel has one look: it is keyed by photo id, so both uses follow it.
      const own = keep.find((k) => k.toLowerCase() === id.toLowerCase());
      if (own) per[own] = v; // a photo's own 'none' is kept: it overrides the Reel look
    }
    if (Object.keys(per).length) out.looks = per;
  }
  return out;
}
