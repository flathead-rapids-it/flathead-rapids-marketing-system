// Overlay data model (design 3.3): stamps, text, logo and frames drawn over a Reel, in Reel time.
// Pure types and name lists. The server check lives in services/06-asset-studio/src/reel-overlays-check.ts.
// Overlays sit next to `crops` in the Reel spec, outside the plan, so a style change never invalidates them.

export const OVERLAY_KINDS = ['stamp', 'text', 'logo', 'frame'] as const;
export type OverlayKind = (typeof OVERLAY_KINDS)[number];

export const MAX_OVERLAYS = 20;
export const MAX_OVERLAY_TEXT = 40;

/**
 * Characters all three text fonts (Anton, Nunito, Pacifico) have: Latin letters, digits, common punctuation, accents, curly quotes, dashes, ellipsis, euro.
 * Anything else (emoji, CJK, zero-width and other invisible characters) has no glyph in the render, which has no system fonts.
 */
const OVERLAY_TEXT_CHAR = /^[\u0020-\u007e\u00a1-\u00ac\u00ae-\u00ff\u0100-\u0131\u0134-\u017e\u2018\u2019\u201c\u201d\u2013\u2014\u2026\u20ac]$/;
/** True when every character of `t` can be drawn in all three fonts. */
export const isDrawableText = (t: string): boolean => [...t].every((c) => OVERLAY_TEXT_CHAR.test(c));
/** `t` with the characters that cannot be drawn taken out. */
export const drawableText = (t: string): string => [...t].filter((c) => OVERLAY_TEXT_CHAR.test(c)).join('');

/** Fixed name lists. A stamp or frame name outside the list is refused. The art arrives in a later PR (O5) and extends these lists. */
export const STAMP_NAMES = [
  'star', 'heart', 'fire', 'trophy', 'medal', 'ball', 'goal', 'whistle',
  'confetti', 'balloon', 'arrow-up', 'arrow-right', 'arrow-down', 'new', 'live', 'winner',
] as const;
export const FRAME_NAMES = ['border-white', 'border-gold', 'film', 'corners'] as const;
export type StampName = (typeof STAMP_NAMES)[number];
export type FrameName = (typeof FRAME_NAMES)[number];

/** Three fonts and six colours on purpose: the browser and ffmpeg must draw the same thing. */
export const TEXT_FONTS = ['bold', 'clean', 'hand'] as const;
export const TEXT_COLORS = ['white', 'black', 'red', 'gold', 'blue', 'green'] as const;
export type TextFont = (typeof TEXT_FONTS)[number];
export type TextColor = (typeof TEXT_COLORS)[number];
export type TextStyle = { font: TextFont; color: TextColor; outline: boolean };

export const OVERLAY_MOTIONS = ['none', 'pop-in'] as const;
export type OverlayMotion = (typeof OVERLAY_MOTIONS)[number];

export type Overlay = {
  id: string; // uuid
  kind: OverlayKind;
  /** stamp or frame: a name from the lists above */
  name?: string;
  /** text: 1 to 40 characters */
  text?: string;
  style?: TextStyle;
  /** logo: id of an active Library image (media_assets) */
  asset_id?: string;
  /** centre of the overlay and its width, as fractions (0 to 1) of the frame */
  x: number;
  y: number;
  width: number;
  /** degrees, -180 to 180 */
  rotation: number;
  /** Reel time */
  start_ms: number;
  end_ms: number;
  fade_ms: number;
  motion?: OverlayMotion;
};

/**
 * How visible an overlay is at Reel time `ms`, 0 to 1. The preview and the render both follow this:
 * hidden outside [start_ms, end_ms), a linear fade in over fade_ms and a linear fade out over the last fade_ms.
 */
export function overlayAlpha(o: Pick<Overlay, 'start_ms' | 'end_ms' | 'fade_ms'>, ms: number): number {
  if (ms < o.start_ms || ms >= o.end_ms) return 0;
  if (o.fade_ms <= 0) return 1;
  return Math.max(0, Math.min(1, (ms - o.start_ms) / o.fade_ms, (o.end_ms - ms) / o.fade_ms));
}
