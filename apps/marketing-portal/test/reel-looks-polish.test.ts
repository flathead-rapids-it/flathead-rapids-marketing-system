import { readFileSync } from 'fs';
import { join } from 'path';
import { drawOverlay, type OverlayArt } from '../lib/preview/overlays';
import type { Overlay } from '../lib/reel-overlays';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('S2-2: a selected stamp with Pop in is never empty', () => {
  const calls: string[] = [];
  const ctx = new Proxy({ alpha: 1 } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => { calls.push(`${k}:${a.map((x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : '')).join(',')}`); return {}; }),
    set: (t, k: string, v) => { t[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  const img = { width: 200, height: 200 } as unknown as CanvasImageSource;
  const art: OverlayArt = { stamp: () => img, frame: () => img, logo: () => null };
  const o = { id: 'a', kind: 'stamp', name: 'star', x: 0.5, y: 0.5, width: 0.4, rotation: 0, start_ms: 0, end_ms: 2000, fade_ms: 0, motion: 'pop-in' } as unknown as Overlay;
  beforeEach(() => { calls.length = 0; });

  it('not selected: at its start the pop-in scale is 0', () => {
    drawOverlay(ctx, o, 0, 540, 960, art);
    expect(calls).toContain('scale:0,0');
  });
  it('selected: drawn at full size at its start', () => {
    drawOverlay(ctx, o, 0, 540, 960, art, true);
    expect(calls).toContain('scale:1,1');
  });
  it('the stage gets the selected id', () => {
    expect(src('components/ReelPreviewPane.tsx')).toContain('selectedOverlayId={overlayLayer?.selectedId}');
    expect(src('components/ReelStage.tsx')).toContain('L.selectedOverlayId');
  });
});

describe('S3-1: the balloon stamp fits its box', () => {
  const a = readFileSync(join(__dirname, '../../../services/06-asset-studio/assets/stamps/balloon.svg'), 'utf8');
  const b = src('public/reel-stamps/balloon.svg');
  it('both copies are the same file and are scaled in from the edge', () => {
    expect(a).toBe(b);
    // The string reaches y=192, with a 12 stroke and the 6 drop shadow that is 204 > 200: the art is scaled to .94 and moved by 2.
    expect(a).toContain('translate(10 2) scale(.94)');
  });
});

describe('S2-1: picking a Look brings the picture into view on wide screens', () => {
  it('the pane can reveal its stage, and the Look row calls it when not on a phone', () => {
    expect(src('components/ReelPreviewPane.tsx')).toMatch(/reveal: \(\) => revealSection\(wideStage\.current/);
    const t = src('components/SlideshowTimeline.tsx');
    expect(t).toMatch(/onLook=\{\(n\) => \{ setLook\(n\); if \(!phone\) pane\.current\?\.reveal\(\); \}\}/);
    expect(t).toMatch(/if \(!phone\) pane\.current\?\.reveal\(\); \} : undefined/);
  });
});

describe('S3-2: ?look= follows the look after a draft or reopen', () => {
  it('the maker keeps the address equal to the look (photo and video Reels)', () => {
    expect(src('components/reel/LookRow.tsx')).toMatch(/useEffect\(\(\) => \{ if \(on\) setParams\(\{ look: lookParam\(look\) \}\); \}, \[look, on\]\)/);
    expect(src('components/SlideshowTimeline.tsx')).toContain('useLookInUrl(look);');
    expect(src('components/ReelBuilder.tsx')).toContain("useLookInUrl(vLook, ready && step === 'timing' && kind === 'video');");
  });
});

describe('S3-3: phone Look row', () => {
  it('chips wrap instead of scrolling sideways out of sight', () => {
    const r = src('components/reel/LookRow.tsx');
    expect(r).toContain('data-testid="look-chips" className="flex flex-wrap');
    expect(r).not.toContain('overflow-x-auto');
  });
  it('the Reel-level Motion sheet is kept in the address as ?panel=look', () => {
    const t = src('components/SlideshowTimeline.tsx');
    expect(t).toContain("get('panel') === 'look' ? 'motion' : null");
    expect(t).toContain("setParams({ panel: 'look' })");
  });
});

describe('S3-4: a photo used twice shares one look, and the label says so', () => {
  it('the label names both places', () => {
    const t = src('components/SlideshowTimeline.tsx');
    expect(t).toContain('the same photo, so both change');
    expect(t).toContain('photoLabel={lookPhoto ? lookLabel : undefined}');
  });
});

describe('S3-5: Undo keys do not fire twice', () => {
  it('the toast Undo is a bare Z; every speed and timeline Undo needs Ctrl or Cmd', () => {
    expect(src('components/Toast.tsx')).toMatch(/toLowerCase\(\) !== 'z' \|\| e\.ctrlKey \|\| e\.metaKey/);
    expect(src('components/beat/VideoBeatPlan.tsx')).toContain('!(e.ctrlKey || e.metaKey)');
    expect(src('components/SlideshowTimeline.tsx')).toContain("(e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z'");
  });
});
