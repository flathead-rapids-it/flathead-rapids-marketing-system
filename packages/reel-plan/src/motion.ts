// Face-safe photo motion. A zoom or pan may never push the focus box (faces first, see focus.ts)
// outside the frame with a 6% margin, nor outside the middle 1080x1350 of a 1080x1920 Reel.
// Zoom and pan are linear in time and the mapped box is linear in zoom and window position,
// so checking the two end states is enough: the box stays inside in between.
import { PULSE_ZOOM } from './styles.js';
import type { Ease, Focus, Motion, Style } from './types.js';
import { STYLES } from './styles.js';
import { clamp, round } from './util.js';

const MARGIN = 0.06;
const SAFE_Y0 = (1 - 1350 / 1920) / 2;
const SAFE_Y1 = 1 - SAFE_Y0;

type Pt = { x: number; y: number };

/** The window that is shown at zoom z when it is centred on (cx, cy), kept inside the frame. */
function origin(c: number, z: number): number {
  return clamp(c - 0.5 / z, 0, 1 - 1 / z);
}

/** True when the box, as it appears after zoom z with the window centred on c, is inside the safe area. */
export function fits(box: Focus | undefined, z: number, c: Pt): boolean {
  // Zoom 1 is the photo as it is: if the box already breaks the margin, nothing we do can fix that.
  if (!box || z <= 1) return true;
  const ox = origin(c.x, z);
  const oy = origin(c.y, z);
  const x0 = (box.x - ox) * z;
  const x1 = (box.x + box.w - ox) * z;
  const y0 = (box.y - oy) * z;
  const y1 = (box.y + box.h - oy) * z;
  return x0 >= MARGIN && x1 <= 1 - MARGIN && y0 >= Math.max(MARGIN, SAFE_Y0) && y1 <= Math.min(1 - MARGIN, SAFE_Y1);
}

export const anchorOf = (focus?: Focus): Pt =>
  focus ? { x: round(clamp(focus.x + focus.w / 2, 0, 1), 3), y: round(clamp(focus.y + focus.h / 2, 0, 1), 3) } : { x: 0.5, y: 0.5 };

/** Centre of the window after zooming to z with the anchor point held fixed. */
export const zoomCentre = (a: Pt, z: number): Pt => ({ x: a.x + (0.5 - a.x) / z, y: a.y + (0.5 - a.y) / z });

/** Largest zoom up to `cap` (in steps of 0.001) at which the box stays safe. 1 when none does. */
export function maxZoom(focus: Focus | undefined, cap: number): number {
  const a = anchorOf(focus);
  for (let k = Math.floor(cap * 1000); k > 1000; k--) if (fits(focus, k / 1000, zoomCentre(a, k / 1000))) return k / 1000;
  return 1;
}

function maxPanScale(focus: Focus, to: Pt, cap: number): number {
  for (let k = Math.floor(cap * 1000); k > 1000; k--) {
    const z = k / 1000;
    if (fits(focus, z, { x: 0.5, y: 0.5 }) && fits(focus, z, to)) return z;
  }
  return 1;
}

/** The motion for one clip. `index` alternates calm clips between zoom and pan. */
export function planMotion(style: Style, index: number, durMs: number, focus?: Focus): Motion {
  const rules = STYLES[style];
  if (rules.zoomPerSec === 0) return { type: 'still' };
  const anchor = anchorOf(focus);
  if (style === 'calm' && index % 2 === 1 && focus) {
    const scale = maxPanScale(focus, anchor, 1.06);
    if (scale >= 1.005) return { type: 'pan', scale, from: { x: 0.5, y: 0.5 }, to: anchor };
  }
  const want = round(1 + Math.min(rules.zoomCap - 1, (rules.zoomPerSec * durMs) / 1000), 3);
  const to = Math.min(want, maxZoom(focus, want));
  return to >= 1.005 ? { type: 'zoom_in', from: 1, to, anchor } : { type: 'still' };
}

/** Progress (0 to 1) after the ease. Every ease is monotone, so the end states still bound the move. */
export function easeAt(ease: Ease, u: number): number {
  switch (ease) {
    case 'in': return u * u;
    case 'out': return u * (2 - u);
    case 'in_out': return u * u * (3 - 2 * u);
    default: return u;
  }
}

/** Does this motion keep the focus box safe? Used by check for edited plans. */
export function motionSafe(m: Motion, focus?: Focus): boolean {
  if (!focus || m.type === 'still') return true;
  if (m.type === 'zoom_in') return fits(focus, m.to, zoomCentre(m.anchor, m.to)) && fits(focus, m.from, zoomCentre(m.anchor, m.from));
  if (m.type === 'frames') return fits(focus, m.from.zoom, { x: m.from.cx, y: m.from.cy }) && fits(focus, m.to.zoom, { x: m.to.cx, y: m.to.cy });
  return m.scale <= 1 || (fits(focus, m.scale, m.from) && fits(focus, m.scale, m.to));
}

/** Zoom level at `frac` (0 to 1) through the clip. */
export function zoomAt(m: Motion, frac: number): number {
  if (m.type === 'zoom_in') return m.from + (m.to - m.from) * frac;
  if (m.type === 'frames') return m.from.zoom + (m.to.zoom - m.from.zoom) * easeAt(m.ease, frac);
  return m.type === 'pan' ? m.scale : 1;
}

/**
 * Pulse strength after the face-safe limit. shortcut: the pulse is treated as extra zoom on top of
 * the motion's current zoom, held at the focus anchor; upgrade if the render does it differently.
 */
export function pulseStrength(m: Motion, frac: number, focus: Focus | undefined, wanted: number): number {
  const room = maxZoom(focus, 1.2) - zoomAt(m, frac);
  return round(clamp(Math.min(wanted, room / PULSE_ZOOM), 0, 1), 2);
}

/** Largest pulse strength the checker accepts at this point. */
export function pulseLimit(m: Motion, frac: number, focus: Focus | undefined): number {
  return clamp((maxZoom(focus, 1.2) - zoomAt(m, frac)) / PULSE_ZOOM, 0, 1) + 0.01;
}
