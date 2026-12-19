import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { drawableText, isDrawableText, overlayAlpha } from '@frys/reel-plan';
import { handleCorner, makeOverlay, overlayProblems, viewMs, type Overlay } from '../lib/reel-overlays';
import { parseReopen } from '../lib/reel-reopen';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const ID = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const stamp: Overlay = { id: ID, kind: 'stamp', name: 'star', x: 0.5, y: 0.4, width: 0.28, rotation: 0, start_ms: 1000, end_ms: 3000, fade_ms: 300 };

describe('S2-1 word stamps are outlines, not text', () => {
  it('no stamp or frame SVG uses a <text> element, in the portal copy and the server copy', () => {
    for (const dir of ['public/reel-stamps', '../../services/06-asset-studio/assets/stamps', '../../services/06-asset-studio/assets/frames']) {
      for (const f of readdirSync(join(__dirname, '..', dir))) expect(src(`${dir}/${f}`)).not.toMatch(/<text|font-family/);
    }
  });
  it('both copies of the word stamps are identical', () => {
    for (const n of ['live', 'new', 'winner']) expect(src(`public/reel-stamps/${n}.svg`)).toBe(src(`../../services/06-asset-studio/assets/stamps/${n}.svg`));
  });
});

describe('S2-2 a new overlay is visible where the playhead goes', () => {
  it('viewMs is past the fade-in for every kind of new overlay', () => {
    for (const pick of [{ kind: 'stamp', name: 'star' }, { kind: 'text' }, { kind: 'logo', asset_id: ID }, { kind: 'frame', name: 'film' }] as const) {
      const o = makeOverlay(pick, 0, 9000, 0)!;
      const at = viewMs(o);
      expect(at).toBeGreaterThan(o.start_ms - 1);
      expect(at).toBeLessThan(o.end_ms);
      expect(overlayAlpha(o, at)).toBeGreaterThanOrEqual(o.fade_ms ? 0.99 : 1);
    }
  });
  it('never goes past the end of a very short overlay', () => {
    expect(viewMs({ start_ms: 0, end_ms: 300, fade_ms: 150 })).toBe(150);
    expect(viewMs({ start_ms: 0, end_ms: 100, fade_ms: 300 })).toBe(99);
  });
  it('the editor seeks with viewMs when adding and picking', () => {
    const s = src('components/reel/useOverlayEditor.ts');
    expect(s).toContain('seek(viewMs(o));');
    expect(s).toContain('Math.max(viewMs(o), headMs)');
  });
});

describe('S3-2 text only has characters the fonts have', () => {
  it('accepts Latin, digits, accents and common punctuation', () => {
    for (const t of ['GO TEAM!', 'Café 2026 – “Final” …', 'Ñandú €5', "Don't stop"]) expect(isDrawableText(t)).toBe(true);
  });
  it('refuses emoji, CJK, zero-width and control characters', () => {
    for (const t of ['⚽', 'GO 🏆', '日本', 'a\u200bb', '\u200b', 'a\nb', 'a\u00a0b', 'a\u00adb']) expect(isDrawableText(t)).toBe(false);
  });
  it('drawableText strips what cannot be drawn', () => {
    expect(drawableText('GO 🏆 TEAM\u200b')).toBe('GO  TEAM');
  });
  it('Make is blocked for a text with such a character', () => {
    const t: Overlay = { ...stamp, kind: 'text', name: undefined, text: 'WIN 🏆', style: { font: 'bold', color: 'white', outline: true } };
    expect(overlayProblems([t]).join(' ')).toMatch(/cannot be drawn/);
    expect(overlayProblems([{ ...t, text: 'WIN' }])).toEqual([]);
  });
  it('the text box strips them as you type', () => {
    expect(src('components/reel/OverlayPanel.tsx')).toContain('drawableText(e.target.value)');
  });
});

describe('S3-3 the step change clears the overlay view from the address', () => {
  it('goTo clears panel and overlay when the step changes', () => {
    expect(src('components/ReelBuilder.tsx')).toMatch(/changed \? \{ panel: null, overlay: null \}/);
  });
});

describe('S3-5 and the Undo name', () => {
  it('the corner handle sits outside the box so it cannot cover a small stamp', () => {
    const s = src('components/reel/OverlayHandles.tsx');
    expect(s).toContain("'-bottom-12' : '-top-12'");
    expect(s).toContain('size-11');
  });
  it('the corner handle moves to a corner that stays on the stage (polish)', () => {
    expect(handleCorner(100, 100, 40, 40, 0, 270, 480)).toEqual({ sx: 1, sy: 1 }); // roomy: bottom right
    expect(handleCorner(250, 100, 40, 40, 0, 270, 480)).toEqual({ sx: -1, sy: 1 }); // near the right edge
    expect(handleCorner(250, 460, 40, 40, 0, 270, 480)).toEqual({ sx: -1, sy: -1 }); // bottom right corner of the stage
    expect(handleCorner(135, 440, 40, 40, 0, 270, 480)).toEqual({ sx: 1, sy: -1 }); // near the bottom edge
  });
  it('the removal bar button has its own name', () => {
    expect(src('components/reel/OverlayDesk.tsx')).toContain('aria-label={`Undo removing ${ed.removed.name}`}');
  });
});

describe('reopening a finished Reel restores its overlays', () => {
  const text: Overlay = { ...stamp, id: '8a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f', kind: 'text', name: undefined, text: 'GO', style: { font: 'bold', color: 'gold', outline: false } };
  it('plain Reel: spec.overlays comes back', () => {
    const r = parseReopen({ kind: 'slideshow', spec: { photos: [{ variant_id: 'v1', ms: 3000 }], overlays: [stamp, text, { junk: 1 }] } } as never);
    expect(r?.overlays).toEqual([stamp, text]);
  });
  it('beat Reel: spec.overlays comes back', () => {
    const clip = { photo_id: 'a', start_beat_idx: 0, length_beats: 4, motion: { type: 'zoom_in', from: 1, to: 1.08 } };
    const r = parseReopen({ kind: 'slideshow', spec: { beat: { plan: { clips: [clip] } }, overlays: [stamp] } } as never);
    expect(r?.overlays).toEqual([stamp]);
  });
  it('a Reel without overlays gives an empty list', () => {
    expect(parseReopen({ kind: 'slideshow', spec: { photos: [{ variant_id: 'v1', ms: 3000 }] } } as never)?.overlays).toEqual([]);
  });
  it('the maker hands them to the Timing step', () => {
    expect(src('components/ReelBuilder.tsx')).toContain('overlays: re.overlays });');
  });
});
