// Draws Reel overlays on the preview canvas from the same data the render uses (services/06-asset-studio/src/reel-overlays.ts).
// Same rules: stamps and frames are the same SVG files, text uses the same three fonts and six colours with a 14-unit outline on a 120-unit font,
// and overlayAlpha decides when and how strongly an overlay shows. Text is scaled so its ink is exactly `width` of the frame wide.
import { overlayAlpha, overlayScale, type Overlay, type TextFont } from '@frys/reel-plan';
import { FRAME_W, boxPx, estimateAspect } from '../reel-overlays';

export const FONT_FAMILY: Record<TextFont, { family: string; weight: number; file: string }> = {
  bold: { family: 'Anton', weight: 400, file: 'Anton-Regular.ttf' },
  clean: { family: 'Nunito', weight: 800, file: 'Nunito.ttf' },
  hand: { family: 'Pacifico', weight: 400, file: 'Pacifico-Regular.ttf' },
};
export const COLOR_HEX = { white: '#ffffff', black: '#111111', red: '#e5383b', gold: '#ffc414', blue: '#2f80ed', green: '#2dc653' } as const;
export const TEXT_SIZE = 120;
export const OUTLINE = 14;

/** The pictures the canvas needs, by name or Library id. null while one has not loaded. */
export interface OverlayArt {
  stamp(name: string): CanvasImageSource | null;
  frame(name: string): CanvasImageSource | null;
  logo(assetId: string): CanvasImageSource | null;
}

export const stampUrl = (name: string) => `/reel-stamps/${name}.svg`;
export const frameUrl = (name: string) => `/reel-stamps/${name}.svg`;
export const fontUrl = (f: TextFont) => `/reel-fonts/${FONT_FAMILY[f].file}`;

/** The size of a loaded picture, for its shape. */
const sizeOf = (img: CanvasImageSource | null): { w: number; h: number } | null => {
  const s = img as { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number } | null;
  const w = s?.naturalWidth || s?.width || 0;
  const h = s?.naturalHeight || s?.height || 0;
  return w > 0 && h > 0 ? { w, h } : null;
};

let scratch: CanvasRenderingContext2D | null | undefined;
const scratchCtx = () => {
  if (scratch === undefined) scratch = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  return scratch;
};

/** What the text looks like at the unit size: the ink width (with outline) and height, and where the baseline sits from the middle. */
export function textInk(c: CanvasRenderingContext2D, text: string, font: TextFont, outline: boolean) {
  const f = FONT_FAMILY[font];
  c.font = `${f.weight} ${TEXT_SIZE}px "${f.family}"`;
  const m = c.measureText(text);
  const pad = outline ? OUTLINE : 0;
  const asc = m.actualBoundingBoxAscent || TEXT_SIZE * 0.8;
  const desc = m.actualBoundingBoxDescent || TEXT_SIZE * 0.2;
  return { w: m.width + pad, h: asc + desc + pad, baseline: (asc - desc) / 2 };
}

/** Width over height of an overlay's art. Text is measured with the real font once it is loaded; others use their picture. */
export function aspectOf(o: Overlay, art?: OverlayArt): number {
  if (o.kind === 'text' && o.text && o.style) {
    const c = scratchCtx();
    if (c) {
      const ink = textInk(c, o.text, o.style.font, o.style.outline);
      if (ink.w > 0 && ink.h > 0) return ink.w / ink.h;
    }
  }
  if (o.kind === 'logo' && o.asset_id) {
    const s = sizeOf(art?.logo(o.asset_id) ?? null);
    if (s) return s.w / s.h;
  }
  return estimateAspect(o);
}

/** Draws one overlay at Reel time `ms`. Does nothing outside its window. `W` and `H` are the canvas size. */
export function drawOverlay(c: CanvasRenderingContext2D, o: Overlay, ms: number, W: number, H: number, art: OverlayArt, selected = false): void {
  const a = overlayAlpha(o, ms);
  if (a <= 0) return;
  c.save();
  c.globalAlpha = a;
  if (o.kind === 'frame') {
    const img = art.frame(o.name ?? '');
    if (img) c.drawImage(img, 0, 0, W, H);
  } else {
    const cx = o.x * W;
    const cy = o.y * H;
    const tw = o.width * W;
    c.translate(cx, cy);
    c.rotate((o.rotation * Math.PI) / 180);
    // pop-in: grows around the centre, same rule as the render. The selected overlay is shown full size while it would still be growing, so it never looks deleted.
    const pop = selected ? 1 : overlayScale(o, ms);
    c.scale(pop, pop);
    if (o.kind === 'text' && o.text && o.style) {
      const ink = textInk(c, o.text, o.style.font, o.style.outline);
      const s = tw / ink.w;
      c.scale(s, s);
      c.textAlign = 'center';
      c.textBaseline = 'alphabetic';
      c.lineJoin = 'round';
      if (o.style.outline) {
        c.lineWidth = OUTLINE;
        c.strokeStyle = o.style.color === 'black' ? '#ffffff' : '#111111';
        c.strokeText(o.text, 0, ink.baseline);
      }
      c.fillStyle = COLOR_HEX[o.style.color];
      c.fillText(o.text, 0, ink.baseline);
    } else {
      const img = o.kind === 'stamp' ? art.stamp(o.name ?? '') : o.kind === 'logo' ? art.logo(o.asset_id ?? '') : null;
      const s = sizeOf(img);
      if (img && s) c.drawImage(img, -tw / 2, -(tw * s.h) / s.w / 2, tw, (tw * s.h) / s.w);
    }
  }
  c.restore();
}

/** Draws every overlay in list order (the render stacks them in the same order). */
export function drawOverlays(c: CanvasRenderingContext2D, list: Overlay[] | undefined, ms: number, W: number, H: number, art: OverlayArt, selectedId: string | null = null): void {
  for (const o of list ?? []) drawOverlay(c, o, ms, W, H, art, o.id === selectedId);
}

/** The box of an overlay on a stage `stageW` px wide, for the touch handles: centre and size of the box that holds the turned art. */
export function handleBox(o: Overlay, stageW: number, art?: OverlayArt) {
  const b = boxPx(o, aspectOf(o, art));
  const k = stageW / FRAME_W;
  return { cx: b.cx * k, cy: b.cy * k, w: b.w * k, h: b.h * k, bw: b.bw * k, bh: b.bh * k };
}

/** Loads the three fonts the text overlays need. Resolves when done or when the browser has no FontFace. Safe to call twice. */
const loaded = new Set<string>();
export async function ensureFonts(fonts: TextFont[]): Promise<void> {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return;
  await Promise.all([...new Set(fonts)].filter((f) => !loaded.has(f)).map(async (f) => {
    const spec = FONT_FAMILY[f];
    try {
      const face = new FontFace(spec.family, `url(${fontUrl(f)})`, { weight: f === 'clean' ? '200 1000' : String(spec.weight) });
      document.fonts.add(await face.load());
      loaded.add(f);
    } catch { /* font file missing: the browser draws a fallback font */ }
  }));
}
