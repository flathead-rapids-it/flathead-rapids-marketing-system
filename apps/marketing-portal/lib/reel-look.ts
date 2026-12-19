// Looks in the portal (O6): reading a look from a URL, a draft or a saved Reel; the request fields; and the same recipe as an SVG filter
// (for a plain <video>, which the stage cannot read per pixel). The maths is @frys/reel-plan looks.ts, shared with the render.
import { LOOKS, LOOK_NAMES, isLookName, lookMatrix, readLook, type LookName } from '@frys/reel-plan';

export { LOOK_LABELS, LOOK_NAMES, applyLook, applyLookToData, readLook, type LookName } from '@frys/reel-plan';

/** A look per photo (variant id). 'none' on a photo switches the Reel look off for it. */
export type PhotoLooks = Record<string, LookName>;

/** Reads `looks` of a draft or a saved Reel: known names only, and (when `ids` is given) photos of this Reel only. */
export function readPhotoLooks(v: unknown, ids?: string[]): PhotoLooks {
  const out: PhotoLooks = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) if (isLookName(n) && (!ids || ids.includes(k))) out[k] = n;
  return out;
}

/** The look a photo is shown with: its own, else the Reel's. */
export const lookOf = (look: LookName, looks: PhotoLooks | undefined, id: string): LookName => looks?.[id] ?? look;

/** Adds `look` and `looks` to a make-Reel body. Nothing is added for no look, so an old Reel's request is unchanged. */
export function withLook<B extends object>(body: B, look: LookName, looks: PhotoLooks = {}, ids?: string[]): B & { look?: LookName; looks?: PhotoLooks } {
  const per = readPhotoLooks(looks, ids);
  return { ...body, ...(look !== 'none' ? { look } : {}), ...(Object.keys(per).length ? { looks: per } : {}) };
}

/** The `?look=` value of a look, or null for none (so the address stays short). */
export const lookParam = (look: LookName): string | null => (look === 'none' ? null : look);
export const lookFromParam = (v: string | null | undefined): LookName => readLook(v);

/**
 * The look as SVG filter numbers: a 3x3 colour matrix, then a straight line per channel. Contrast around mid grey, gain and lift are
 * ((m - 0.5) * c + 0.5) * g + l = m * (c * g) + ((0.5 - 0.5 * c) * g + l), so each channel is slope * m + intercept. Both steps clamp to 0..1, as the render does.
 */
export function lookSvg(name: LookName): { matrix: string; slope: number[]; intercept: number[] } | null {
  if (name === 'none') return null;
  const k = LOOKS[name];
  const m = lookMatrix(k);
  const matrix = [...m.flatMap((row) => [...row, 0, 0]), 0, 0, 0, 1, 0].map((v) => Number(v.toFixed(6))).join(' ');
  return {
    matrix,
    slope: k.gain.map((g) => Number((k.contrast * g).toFixed(6))),
    intercept: k.gain.map((g, i) => Number(((0.5 - 0.5 * k.contrast) * g + k.lift[i]).toFixed(6))),
  };
}

export const LOOK_FILTER_ID = (name: LookName): string => `reel-look-${name}`;
export const lookCss = (name: LookName): string | undefined => (name === 'none' ? undefined : `url(#${LOOK_FILTER_ID(name)})`);

export const SWATCH_LOOKS: readonly LookName[] = LOOK_NAMES;

/** The look at the start of a maker: `?look=` when the address has a known one, else the saved one (draft or re-opened Reel), else none. */
export function initialLook(search: string, saved: LookName | undefined): LookName {
  const v = new URLSearchParams(search).get('look');
  return isLookName(v) ? v : saved ?? 'none';
}
