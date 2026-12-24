// Draws Reel overlays (design 3.4 item 3): each overlay becomes a transparent PNG made before ffmpeg runs, and ffmpeg lays it over the
// joined picture with an `enable` window and an alpha fade. Our ffmpeg has no `drawtext`, so text is drawn here (sharp, SVG, a shipped font).
// Overlays add no frames: the main picture decides the length, so the frame-count check keeps working.
import { assetsDir } from './reel-fontenv.js'; // first: sets FONTCONFIG_FILE before sharp loads
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { FRAME_NAMES, STAMP_NAMES, popScaleExpr, type Overlay, type TextColor, type TextFont } from '@frys/reel-plan';
import { FPS, REEL_CANVAS, type Canvas } from './reel-args.js';

/** A box in pixels of the picture. */
export interface PxBox { x: number; y: number; w: number; h: number }

/** An overlay ready for ffmpeg: its PNG, where the top-left corner goes (pixels), and its times. */
export interface PreparedOverlay { file: string; x: number; y: number; /** size of the PNG, in pixels (a frame covers the picture) */ w?: number; h?: number; start_ms: number; end_ms: number; fade_ms: number; /** pop-in: the PNG's size, so it can grow around its centre */ pop?: { w: number; h: number; motion: Overlay['motion'] } }

export const FONT_FAMILY: Record<TextFont, { family: string; weight: number }> = {
  bold: { family: 'Anton', weight: 400 },
  clean: { family: 'Nunito', weight: 800 },
  hand: { family: 'Pacifico', weight: 400 },
};
export const COLOR_HEX: Record<TextColor, string> = { white: '#ffffff', black: '#111111', red: '#e5383b', gold: '#ffc414', blue: '#2f80ed', green: '#2dc653' };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The SVG for a text overlay, drawn large on a roomy canvas (the PNG is trimmed and scaled to the overlay's width afterwards). The preview can draw this same SVG. */
export function textSvg(text: string, style: NonNullable<Overlay['style']>): string {
  const { family, weight } = FONT_FAMILY[style.font];
  const size = 120;
  const w = Math.ceil([...text].length * size * 1.1) + 120;
  const h = size * 2;
  const fill = COLOR_HEX[style.color];
  const line = style.color === 'black' ? '#ffffff' : '#111111';
  const outline = style.outline ? ` stroke="${line}" stroke-width="14" stroke-linejoin="round" paint-order="stroke"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><text x="${w / 2}" y="${size * 1.3}" text-anchor="middle" font-family="${family}" font-weight="${weight}" font-size="${size}" fill="${fill}"${outline}>${esc(text)}</text></svg>`;
}

export { assetsDir };
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const MAX_PX = 4000;

/** Draws one overlay to a PNG buffer, rotated, and says where its top-left corner goes. `logo` is the bytes of a Library image. */
export async function drawOverlay(o: Overlay, logo?: Buffer, canvas: Canvas = REEL_CANVAS, box?: PxBox): Promise<{ png: Buffer; x: number; y: number; w: number; h: number }> {
  const { w: WIDTH, h: HEIGHT } = canvas;
  if (o.kind === 'frame') {
    if (!(FRAME_NAMES as readonly string[]).includes(o.name ?? '')) throw new Error('unknown frame');
    const svg = sharp(readFileSync(join(assetsDir(), 'frames', `${o.name}.svg`)), { density: 72 });
    // Another shape than 9:16: stretch the border to the picture (cover would cut its edges off).
    const png = await (canvas === REEL_CANVAS ? svg.resize(WIDTH, HEIGHT) : svg.resize(WIDTH, HEIGHT, { fit: 'fill' })).png().toBuffer();
    return { png, x: 0, y: 0, w: WIDTH, h: HEIGHT };
  }
  const tw = Math.max(8, Math.min(MAX_PX, Math.round(o.width * WIDTH)));
  let img: sharp.Sharp;
  if (o.kind === 'stamp') {
    if (!(STAMP_NAMES as readonly string[]).includes(o.name ?? '')) throw new Error('unknown stamp');
    const svg = readFileSync(join(assetsDir(), 'stamps', `${o.name}.svg`));
    img = sharp(await sharp(svg, { density: Math.max(72, (72 * tw) / 200 * 1.5) }).resize({ width: tw }).png().toBuffer());
  } else if (o.kind === 'text') {
    const big = await sharp(Buffer.from(textSvg(o.text ?? '', o.style!)), { density: 72 }).png().toBuffer();
    const trimmed = await sharp(big).trim({ background: CLEAR, threshold: 1 }).toBuffer();
    img = sharp(await sharp(trimmed).resize({ width: tw }).png().toBuffer());
  } else {
    if (!logo) throw new Error('logo bytes missing');
    img = sharp(await sharp(logo).rotate().resize({ width: tw }).ensureAlpha().png().toBuffer());
  }
  let png = o.rotation ? await img.rotate(o.rotation, { background: CLEAR }).png().toBuffer() : await img.png().toBuffer();
  const m = await sharp(png).metadata();
  let w = m.width ?? tw;
  let h = m.height ?? tw;
  if (box && (w > box.w || h > box.h)) {
    // Too big for the safe box of this picture: shrink it to fit (never grow).
    const k = Math.min(box.w / w, box.h / h);
    w = Math.max(2, Math.floor(w * k));
    h = Math.max(2, Math.floor(h * k));
    png = await sharp(png).resize(w, h, { fit: 'fill' }).png().toBuffer();
  }
  let x = Math.round(o.x * WIDTH - w / 2);
  let y = Math.round(o.y * HEIGHT - h / 2);
  if (box) {
    x = Math.max(box.x, Math.min(box.x + box.w - w, x));
    y = Math.max(box.y, Math.min(box.y + box.h - h, y));
  }
  return { png, x, y, w, h };
}

/** Makes every overlay's PNG inside `dir`. `loadLogo` fetches a Library image's bytes. */
export async function prepareOverlays(overlays: Overlay[] | undefined, dir: string, loadLogo: (assetId: string) => Promise<Buffer>, canvas: Canvas = REEL_CANVAS, box?: PxBox): Promise<PreparedOverlay[]> {
  const out: PreparedOverlay[] = [];
  for (const [k, o] of (overlays ?? []).entries()) {
    const d = await drawOverlay(o, o.kind === 'logo' ? await loadLogo(o.asset_id!) : undefined, canvas, box);
    const file = join(dir, `overlay-${k}.png`);
    writeFileSync(file, d.png);
    out.push({ file, x: d.x, y: d.y, w: d.w, h: d.h, start_ms: o.start_ms, end_ms: o.end_ms, fade_ms: o.fade_ms, ...(o.motion === 'pop-in' && o.kind !== 'frame' ? { pop: { w: d.w, h: d.h, motion: o.motion } } : {}) });
  }
  return out;
}

const sec = (ms: number): string => String(Number((ms / 1000).toFixed(3)));

/** ffmpeg input arguments for the overlay PNGs, in order. Each input ends when its overlay does. */
export function overlayInputArgs(ov?: PreparedOverlay[]): string[] {
  return (ov ?? []).flatMap((o) => ['-loop', '1', '-framerate', String(FPS), '-t', sec(o.end_ms), '-i', o.file]);
}

/**
 * Filter parts that lay the overlays over `inLabel`, in order. `firstInput` is the ffmpeg input index of the first overlay PNG.
 * Returns the label to continue from. With no overlays: no parts and the same label, so the graph is unchanged.
 * The fade follows overlayAlpha: the PNG stream starts at 0, so fade `st` is the Reel time. `enable` hides it outside its window.
 */
export function overlayParts(ov: PreparedOverlay[] | undefined, inLabel: string, firstInput: number): { parts: string[]; out: string } {
  const parts: string[] = [];
  let prev = inLabel;
  (ov ?? []).forEach((o, k) => {
    const f = o.fade_ms > 0 ? `,fade=t=in:st=${sec(o.start_ms)}:d=${sec(o.fade_ms)}:alpha=1,fade=t=out:st=${sec(o.end_ms - o.fade_ms)}:d=${sec(o.fade_ms)}:alpha=1` : '';
    // pop-in: the size follows popScaleExpr (shared with the preview) and the centre stays put
    const S = o.pop ? popScaleExpr(o) : '';
    const grow = o.pop ? `,scale=w='max(2,trunc(${o.pop.w}*${S}/2)*2)':h='max(2,trunc(${o.pop.h}*${S}/2)*2)':eval=frame` : '';
    const at = o.pop ? `x=${o.x + o.pop.w / 2}-overlay_w/2:y=${o.y + o.pop.h / 2}-overlay_h/2` : `x=${o.x}:y=${o.y}`;
    parts.push(`[${firstInput + k}:v]format=rgba${f}${grow}[ov${k}]`);
    parts.push(`[${prev}][ov${k}]overlay=${at}:eof_action=pass:enable='gte(t,${sec(o.start_ms)})*lt(t,${sec(o.end_ms)})'[m${k}]`);
    prev = `m${k}`;
  });
  return { parts, out: prev };
}

/** For a one-input path (a video): the same `-vf` chain moved into a graph with the overlays. Returns `-filter_complex` text and the map label. */
export function videoWithOverlays(vf: string, ov: PreparedOverlay[], firstInput: number): { graph: string; label: string } {
  const o = overlayParts(ov, 'xout', firstInput);
  return { graph: [`[0:v:0]${vf}[xout]`, ...o.parts, `[${o.out}]format=yuv420p[vout]`].join(';'), label: '[vout]' };
}
