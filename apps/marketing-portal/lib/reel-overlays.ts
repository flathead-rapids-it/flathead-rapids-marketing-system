// Stamps, text, logos and frames on a Reel (design 3.3). Pure functions: no React, no network.
// An overlay is one object (see Overlay in @frys/reel-plan). x and y are its centre and width its width, as fractions of the 1080x1920 frame.
// Times are Reel ms. The server checks every field again (services/06-asset-studio/src/reel-overlays-check.ts); this file keeps the editor inside those limits.
import { FRAME_NAMES, isDrawableText, MAX_OVERLAYS, MAX_OVERLAY_TEXT, STAMP_NAMES, TEXT_COLORS, TEXT_FONTS, type Overlay, type OverlayKind, type TextStyle } from '@frys/reel-plan';

export type { Overlay, OverlayKind, TextStyle };
export { MAX_OVERLAYS, MAX_OVERLAY_TEXT, TEXT_COLORS, TEXT_FONTS };

export const FRAME_W = 1080;
export const FRAME_H = 1920;
/** A new overlay shows for 2 s from the playhead. */
export const NEW_MS = 2000;
export const NEW_FADE_MS = 300;
/** Shortest an overlay may be. */
export const MIN_OVERLAY_MS = 300;
export const MIN_WIDTH = 0.05;

/** Where the app's own buttons and caption cover a Reel. Fractions of the frame. */
export const SAFE = { top: 0.14, bottom: 0.35, side: 0.06 };

export const STAMP_LABEL: Record<string, string> = {
  star: 'Star', heart: 'Heart', fire: 'Fire', trophy: 'Trophy', medal: 'Medal', ball: 'Ball', goal: 'Goal', whistle: 'Whistle',
  confetti: 'Confetti', balloon: 'Balloon', 'arrow-up': 'Arrow up', 'arrow-right': 'Arrow right', 'arrow-down': 'Arrow down', new: 'New', live: 'Live', winner: 'Winner',
};
export const FRAME_LABEL: Record<string, string> = { 'border-white': 'White border', 'border-gold': 'Gold border', film: 'Film strip', corners: 'Corners' };
export const FONT_LABEL: Record<string, string> = { bold: 'Bold', clean: 'Clean', hand: 'Handwritten' };
export const COLOR_LABEL: Record<string, string> = { white: 'White', black: 'Black', red: 'Red', gold: 'Gold', blue: 'Blue', green: 'Green' };

export const STAMP_GROUPS: { label: string; names: string[] }[] = [
  { label: 'Sports', names: ['trophy', 'medal', 'ball', 'goal', 'whistle'] },
  { label: 'Party', names: ['star', 'heart', 'fire', 'confetti', 'balloon'] },
  { label: 'Arrows', names: ['arrow-up', 'arrow-right', 'arrow-down'] },
  { label: 'Words', names: ['new', 'live', 'winner'] },
];

export { STAMP_NAMES, FRAME_NAMES };

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** A random UUID (version 4). `rand` is for tests. */
export function newOverlayId(rand: () => number = Math.random): string {
  const h = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
  return `${h(8)}-${h(4)}-4${h(3)}-${'89ab'[Math.floor(rand() * 4)]}${h(3)}-${h(12)}`;
}

/** What the person picked in the tray. */
export type NewOverlay =
  | { kind: 'stamp'; name: string }
  | { kind: 'frame'; name: string }
  | { kind: 'text' }
  | { kind: 'logo'; asset_id: string };

export const DEFAULT_TEXT = 'Your text';
export const DEFAULT_STYLE: TextStyle = { font: 'bold', color: 'white', outline: true };

/** Where the last logo went, kept on the device so the next Reel starts there (design owner choice 5). */
export type LogoSpot = { x: number; y: number; width: number };
const LOGO_KEY = 'reel.logoSpot';
export const DEFAULT_LOGO_SPOT: LogoSpot = { x: 0.82, y: 0.2, width: 0.22 };
type Store = Pick<Storage, 'getItem' | 'setItem'>;
export function recallLogoSpot(store: Store | null): LogoSpot {
  try {
    const v = JSON.parse(store?.getItem(LOGO_KEY) ?? 'null');
    if (v && [v.x, v.y, v.width].every((n: unknown) => typeof n === 'number' && Number.isFinite(n)) && v.x >= 0 && v.x <= 1 && v.y >= 0 && v.y <= 1 && v.width >= MIN_WIDTH && v.width <= 1) return { x: v.x, y: v.y, width: v.width };
  } catch { /* broken value: use the default */ }
  return DEFAULT_LOGO_SPOT;
}
export function rememberLogoSpot(store: Store | null, o: Pick<Overlay, 'x' | 'y' | 'width'>): void {
  try { store?.setItem(LOGO_KEY, JSON.stringify({ x: r4(o.x), y: r4(o.y), width: r4(o.width) })); } catch { /* storage blocked */ }
}

/** The text of an overlay cut to the limit, by characters (not UTF-16 units). */
export const cutText = (t: string): string => [...t].slice(0, MAX_OVERLAY_TEXT).join('');

/**
 * Keeps one overlay inside what the server accepts: position 0 to 1, width, rotation, whole ms inside the Reel, fade at most half the length, text length.
 * `totalMs` is the Reel length.
 */
export function fitOverlay(o: Overlay, totalMs: number): Overlay {
  const end0 = Math.round(clamp(o.end_ms, 0, totalMs));
  const start = Math.round(clamp(o.start_ms, 0, Math.max(0, end0 - MIN_OVERLAY_MS)));
  const end = Math.max(end0, Math.min(totalMs, start + MIN_OVERLAY_MS));
  const rot = Math.round(((((o.rotation + 180) % 360) + 360) % 360) - 180);
  const out: Overlay = {
    ...o,
    x: r4(clamp(o.x, 0, 1)), y: r4(clamp(o.y, 0, 1)),
    width: o.kind === 'frame' ? 1 : r4(clamp(o.width, MIN_WIDTH, 1)),
    rotation: o.kind === 'frame' ? 0 : rot,
    start_ms: start, end_ms: end,
    fade_ms: Math.round(clamp(o.fade_ms, 0, Math.floor((end - start) / 2))),
  };
  if (o.kind === 'text' && o.text !== undefined) out.text = cutText(o.text);
  return out;
}

/** A time at which the overlay can be seen: past its fade-in, so a just-added one is not at alpha 0. */
export const viewMs = (o: Pick<Overlay, 'start_ms' | 'end_ms' | 'fade_ms'>): number => Math.min(o.end_ms - 1, o.start_ms + Math.max(o.fade_ms, 1));

/** A new overlay at the playhead for 2 s, or null when the Reel already has the most it may. A logo stays 6 s from the start (or the whole Reel if shorter). */
export function makeOverlay(pick: NewOverlay, headMs: number, totalMs: number, count: number, logo: LogoSpot = DEFAULT_LOGO_SPOT, rand?: () => number): Overlay | null {
  if (count >= MAX_OVERLAYS || totalMs < MIN_OVERLAY_MS) return null;
  const head = clamp(Math.round(headMs), 0, Math.max(0, totalMs - NEW_MS));
  const base = { id: newOverlayId(rand), rotation: 0, start_ms: head, end_ms: Math.min(totalMs, head + NEW_MS), fade_ms: NEW_FADE_MS, x: 0.5, y: 0.4, width: 0.28 };
  if (pick.kind === 'stamp') return fitOverlay({ ...base, kind: 'stamp', name: pick.name }, totalMs);
  if (pick.kind === 'text') return fitOverlay({ ...base, kind: 'text', text: DEFAULT_TEXT, style: { ...DEFAULT_STYLE }, width: 0.6 }, totalMs);
  if (pick.kind === 'frame') return fitOverlay({ ...base, kind: 'frame', name: pick.name, x: 0.5, y: 0.5, width: 1, start_ms: 0, end_ms: totalMs, fade_ms: 0 }, totalMs);
  return fitOverlay({ ...base, kind: 'logo', asset_id: pick.asset_id, ...logo, start_ms: 0, end_ms: Math.min(totalMs, 6000), fade_ms: NEW_FADE_MS }, totalMs);
}

/**
 * The list ready to send for a Reel of `totalMs`: each overlay fitted, those that now start after the Reel's end dropped.
 * `dropped` tells how many were lost, so the page can say so.
 */
export function overlaysForLength(list: Overlay[], totalMs: number): { list: Overlay[]; dropped: number } {
  const kept = list.filter((o) => o.start_ms <= totalMs - MIN_OVERLAY_MS).slice(0, MAX_OVERLAYS).map((o) => fitOverlay(o, totalMs));
  return { list: kept, dropped: list.length - kept.length };
}

/** Reads overlays back from a draft or a saved Reel: only plausible objects survive, at most 20. Not a trust boundary: the server checks again. */
export function readOverlays(raw: unknown): Overlay[] {
  if (!Array.isArray(raw)) return [];
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return raw.filter((o): o is Overlay => !!o && typeof o.id === 'string' && ['stamp', 'text', 'logo', 'frame'].includes(o.kind) && [o.x, o.y, o.width, o.rotation, o.start_ms, o.end_ms, o.fade_ms].every(num)).slice(0, MAX_OVERLAYS);
}

/**
 * Which corner of a selected overlay's box carries the resize handle: bottom right unless that spot would leave the stage (`w` x `h` px),
 * then the next corner that stays inside (or the one that sticks out least). `bw`, `bh`: the box in px, `cx`, `cy`: its centre, `rot`: degrees.
 */
export function handleCorner(cx: number, cy: number, bw: number, bh: number, rot: number, w: number, h: number): { sx: 1 | -1; sy: 1 | -1 } {
  const r = (rot * Math.PI) / 180;
  const half = 22; // half of the 44 px handle
  const out = (sx: number, sy: number) => {
    const ox = sx * (bw / 2 + 26);
    const oy = sy * (bh / 2 + 26);
    const x = cx + ox * Math.cos(r) - oy * Math.sin(r);
    const y = cy + ox * Math.sin(r) + oy * Math.cos(r);
    return Math.max(0, half - x) + Math.max(0, x - (w - half)) + Math.max(0, half - y) + Math.max(0, y - (h - half));
  };
  const order: Array<{ sx: 1 | -1; sy: 1 | -1 }> = [{ sx: 1, sy: 1 }, { sx: -1, sy: 1 }, { sx: 1, sy: -1 }, { sx: -1, sy: -1 }];
  return order.reduce((best, c) => (out(c.sx, c.sy) < out(best.sx, best.sy) ? c : best), order[0]);
}

/** A short plain name for the lane and the panel. */
export function overlayName(o: Overlay): string {
  if (o.kind === 'stamp') return STAMP_LABEL[o.name ?? ''] ?? 'Stamp';
  if (o.kind === 'frame') return FRAME_LABEL[o.name ?? ''] ?? 'Frame';
  if (o.kind === 'text') return o.text ? `"${cutText(o.text)}"` : 'Text';
  return 'Logo';
}

/** Typical ink shape (width over height) of a text overlay when the browser has not measured it. */
const TEXT_EM = { bold: 0.46, clean: 0.58, hand: 0.5 } as const;
export function estimateAspect(o: Overlay): number {
  if (o.kind === 'text') return Math.max(0.5, ([...(o.text ?? 'x')].length * TEXT_EM[o.style?.font ?? 'bold']) / 0.95);
  if (o.kind === 'frame') return FRAME_W / FRAME_H;
  return 1; // stamps are square; a logo is measured once its picture loads
}

/** The box of an overlay in frame pixels, turned by its rotation: centre and size of the box that holds it. `aspect` is width over height of the art. */
export function boxPx(o: Pick<Overlay, 'x' | 'y' | 'width' | 'rotation'>, aspect: number) {
  const w = o.width * FRAME_W;
  const h = w / Math.max(0.05, aspect);
  const a = (o.rotation * Math.PI) / 180;
  const bw = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
  const bh = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a));
  return { cx: o.x * FRAME_W, cy: o.y * FRAME_H, w, h, bw, bh };
}

export type SafeSide = 'top' | 'bottom' | 'left' | 'right';

/** Which sides of the safe area the overlay crosses. A frame is meant to reach the edges, so it never counts. */
export function unsafeSides(o: Overlay, aspect = estimateAspect(o)): SafeSide[] {
  if (o.kind === 'frame') return [];
  const b = boxPx(o, aspect);
  const out: SafeSide[] = [];
  const eps = 1;
  if (b.cy - b.bh / 2 < SAFE.top * FRAME_H - eps) out.push('top');
  if (b.cy + b.bh / 2 > (1 - SAFE.bottom) * FRAME_H + eps) out.push('bottom');
  if (b.cx - b.bw / 2 < SAFE.side * FRAME_W - eps) out.push('left');
  if (b.cx + b.bw / 2 > (1 - SAFE.side) * FRAME_W + eps) out.push('right');
  return out;
}

const SIDE_WORDS: Record<SafeSide, string> = {
  top: 'the top, where the name and the close button sit',
  bottom: 'the bottom, where the caption and buttons sit',
  left: 'the left edge',
  right: 'the right edge, where the like and share buttons sit',
};

/** Plain words about a stamp in the unsafe band, or null when it is inside the safe area. */
export function safeWarning(o: Overlay, aspect?: number): string | null {
  const s = unsafeSides(o, aspect);
  if (!s.length) return null;
  return `Part of this is over ${s.map((x) => SIDE_WORDS[x]).join(' and ')}. The app may cover it. Move it into the safe area.`;
}

/** Moves (and, if it does not fit, shrinks) the overlay so it sits inside the safe area. */
export function moveIntoSafe(o: Overlay, aspect = estimateAspect(o)): Overlay {
  if (o.kind === 'frame') return o;
  const areaW = (1 - 2 * SAFE.side) * FRAME_W;
  const areaH = (1 - SAFE.top - SAFE.bottom) * FRAME_H;
  let w = o.width;
  const b = boxPx({ ...o, width: w }, aspect);
  const k = Math.min(1, areaW / b.bw, areaH / b.bh);
  if (k < 1) w = o.width * k;
  const nb = boxPx({ ...o, width: w }, aspect);
  const cx = clamp(nb.cx, SAFE.side * FRAME_W + nb.bw / 2, (1 - SAFE.side) * FRAME_W - nb.bw / 2);
  const cy = clamp(nb.cy, SAFE.top * FRAME_H + nb.bh / 2, (1 - SAFE.bottom) * FRAME_H - nb.bh / 2);
  return { ...o, width: r4(Math.max(MIN_WIDTH, w)), x: r4(cx / FRAME_W), y: r4(cy / FRAME_H) };
}

// ---- touch maths ----

export type Pinch = { dist: number; angle: number };
/** Two fingers: how far apart and the angle of the line between them, in degrees. */
export const pinchOf = (a: { x: number; y: number }, b: { x: number; y: number }): Pinch => ({ dist: Math.hypot(b.x - a.x, b.y - a.y), angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI });

/** Pinch changes the width by the ratio of finger distances and turns the overlay by the change of angle. */
export function applyPinch(start: Overlay, p0: Pinch, p1: Pinch): Overlay {
  if (p0.dist < 1) return start;
  return { ...start, width: start.width * (p1.dist / p0.dist), rotation: start.rotation + (p1.angle - p0.angle) };
}

/** Drag by a distance in px on a stage `stageW` px wide (the stage is 9:16). */
export function dragBy(o: Overlay, dxPx: number, dyPx: number, stageW: number): Overlay {
  const stageH = (stageW * FRAME_H) / FRAME_W;
  return { ...o, x: o.x + dxPx / stageW, y: o.y + dyPx / stageH };
}

/** The corner handle: width follows the distance of the finger from the overlay's centre, rotation follows its angle. `start` is the pointer when the handle was grabbed. */
export function applyCorner(start: Overlay, from: { x: number; y: number }, to: { x: number; y: number }, centre: { x: number; y: number }): Overlay {
  const a = pinchOf(centre, from);
  const b = pinchOf(centre, to);
  return applyPinch(start, a, b);
}

// ---- lane ----

/** Rows for the lane: each overlay goes on the first row where it does not overlap another. Stable: same list, same rows. */
export function laneRows(list: Overlay[]): { rows: Record<string, number>; count: number } {
  const ends: number[] = [];
  const rows: Record<string, number> = {};
  for (const o of [...list].sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms || a.id.localeCompare(b.id))) {
    let r = ends.findIndex((e) => e <= o.start_ms);
    if (r < 0) { r = ends.length; ends.push(0); }
    ends[r] = o.end_ms;
    rows[o.id] = r;
  }
  return { rows, count: ends.length };
}

/** Drag one edge to `ms`. The other edge stays; the overlay keeps at least MIN_OVERLAY_MS. */
export function moveEdge(o: Overlay, edge: 'start' | 'end', ms: number, totalMs: number): Overlay {
  const t = Math.round(ms);
  return fitOverlay(edge === 'start' ? { ...o, start_ms: Math.min(Math.max(0, t), o.end_ms - MIN_OVERLAY_MS) } : { ...o, end_ms: Math.max(Math.min(totalMs, t), o.start_ms + MIN_OVERLAY_MS) }, totalMs);
}

/** Slide the whole bar by `deltaMs`: the length stays, the bar stops at 0 and at the Reel's end. */
export function slide(o: Overlay, deltaMs: number, totalMs: number): Overlay {
  const len = o.end_ms - o.start_ms;
  const start = Math.round(clamp(o.start_ms + deltaMs, 0, Math.max(0, totalMs - len)));
  return { ...o, start_ms: start, end_ms: start + len };
}

/** A copy a little to the side and below, with its own ID. */
export function duplicateOverlay(o: Overlay, totalMs: number, rand?: () => number): Overlay {
  return fitOverlay({ ...o, id: newOverlayId(rand), x: o.x + 0.04, y: o.y + 0.03, ...(o.style ? { style: { ...o.style } } : {}) }, totalMs);
}

// ---- address ----

/** The overlay view kept in the address: `?panel=stamps&overlay=<id>`. `overlay` alone also opens the panel of that overlay. */
export type OverlayView = { panel: boolean; overlay: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseOverlayView(search: string): OverlayView {
  const p = new URLSearchParams(search);
  const id = p.get('overlay');
  const overlay = id && UUID.test(id) ? id.toLowerCase() : null;
  return { panel: p.get('panel') === 'stamps' || overlay !== null, overlay };
}

// ---- the request ----

/** Plain-words problems that stop a Reel being made with these overlays. Empty when it can go. */
export function overlayProblems(list: Overlay[]): string[] {
  const out: string[] = [];
  const empty = list.filter((o) => o.kind === 'text' && !(o.text ?? '').trim()).length;
  if (empty) out.push(`${empty === 1 ? 'A text overlay is' : `${empty} text overlays are`} empty. Type some text or delete ${empty === 1 ? 'it' : 'them'}.`);
  const odd = list.filter((o) => o.kind === 'text' && !isDrawableText(o.text ?? '')).length;
  if (odd) out.push(`${odd === 1 ? 'A text overlay has' : `${odd} text overlays have`} a character that cannot be drawn (such as an emoji). Use letters, numbers and common punctuation.`);
  if (list.length > MAX_OVERLAYS) out.push(`A Reel can have at most ${MAX_OVERLAYS} overlays.`);
  return out;
}

/**
 * The body of POST /reels with the overlays beside the spec (the server reads `overlays` next to `kind` and `spec`).
 * They are fitted to the Reel's length first. Without overlays the body is returned unchanged.
 */
export function withOverlays<B extends object>(body: B, list: Overlay[] | undefined, totalMs: number): B & { overlays?: Overlay[] } {
  const { list: fit } = overlaysForLength(list ?? [], totalMs);
  return fit.length ? { ...body, overlays: fit } : body;
}
