import { readFileSync } from 'fs';
import { join } from 'path';
import { LOOKS, LOOK_NAMES, applyLook } from '@frys/reel-plan';
import { initialLook, lookCss, lookOf, lookParam, lookSvg, readPhotoLooks, withLook, type LookName } from '../lib/reel-look';
import { parseReopen } from '../lib/reel-reopen';

const A = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e01';
const B = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e02';
const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('reading and sending a look', () => {
  it('readPhotoLooks keeps known names for photos of this Reel only', () => {
    expect(readPhotoLooks({ [A]: 'bw', [B]: 'neon', other: 'warm' }, [A, B])).toEqual({ [A]: 'bw' });
    expect(readPhotoLooks('x')).toEqual({});
    expect(readPhotoLooks(null)).toEqual({});
  });
  it('a photo look wins over the Reel look, and none on a photo switches it off', () => {
    expect(lookOf('warm', { [A]: 'bw' }, A)).toBe('bw');
    expect(lookOf('warm', { [A]: 'none' }, A)).toBe('none');
    expect(lookOf('warm', {}, B)).toBe('warm');
  });
  it('withLook adds nothing for no look, so old requests are unchanged', () => {
    expect(withLook({ kind: 'slideshow' }, 'none', {})).toEqual({ kind: 'slideshow' });
    expect(withLook({ kind: 'slideshow' }, 'warm', { [A]: 'bw', [B]: 'none' }, [A])).toEqual({ kind: 'slideshow', look: 'warm', looks: { [A]: 'bw' } });
    expect(withLook({ kind: 'video' }, 'vivid')).toEqual({ kind: 'video', look: 'vivid' });
  });
  it('the address: ?look= wins, an unknown value is ignored, none leaves it out', () => {
    expect(initialLook('?step=timing&look=cool', 'warm')).toBe('cool');
    expect(initialLook('?look=neon', 'warm')).toBe('warm');
    expect(initialLook('', undefined)).toBe('none');
    expect(lookParam('none')).toBeNull();
    expect(lookParam('faded')).toBe('faded');
  });
});

describe('the SVG filter used on a plain <video> is the same recipe', () => {
  // The browser runs: matrix, clamp, slope * m + intercept, clamp. Run that here and compare with the shared pixel maths.
  const run = (name: LookName, rgb: number[]): number[] => {
    const f = lookSvg(name)!;
    const v = f.matrix.split(' ').map(Number);
    const c01 = (x: number) => Math.min(1, Math.max(0, x));
    return [0, 1, 2].map((ch) => 255 * c01(f.slope[ch] * c01(v[ch * 5] * (rgb[0] / 255) + v[ch * 5 + 1] * (rgb[1] / 255) + v[ch * 5 + 2] * (rgb[2] / 255)) + f.intercept[ch]));
  };
  it('matches applyLook within rounding of the printed numbers (0.01 of a level)', () => {
    for (const name of LOOK_NAMES.filter((n) => n !== 'none')) {
      for (const rgb of [[0, 0, 0], [255, 255, 255], [200, 100, 50], [60, 120, 200], [128, 128, 128], [250, 10, 240]]) {
        const a = run(name, rgb);
        const b = applyLook(name, rgb[0], rgb[1], rgb[2]);
        for (let c = 0; c < 3; c++) expect(Math.abs(a[c] - b[c])).toBeLessThan(0.01);
      }
    }
  });
  it('has 20 matrix numbers, one filter per look but none', () => {
    expect(lookSvg('none')).toBeNull();
    expect(lookCss('none')).toBeUndefined();
    expect(lookCss('warm')).toBe('url(#reel-look-warm)');
    for (const n of Object.keys(LOOKS) as (keyof typeof LOOKS)[]) expect(lookSvg(n)!.matrix.split(' ')).toHaveLength(20);
  });
});

describe('a re-opened Reel keeps its look', () => {
  const plain = { kind: 'slideshow' as const, spec: { photos: [{ variant_id: A, ms: 3000 }, { variant_id: B, ms: 3000 }], motion: 'still', fade_ms: 0, look: 'warm', looks: { [B]: 'bw', zzz: 'cool' } } };
  it('plain Reel', () => {
    const r = parseReopen(plain)!;
    expect(r.look).toBe('warm');
    expect(r.looks).toEqual({ [B]: 'bw' });
  });
  it('a Reel from before Looks, or with a bad name, opens with none', () => {
    expect(parseReopen({ kind: 'slideshow', spec: { ...plain.spec, look: 'neon', looks: undefined } })!.look).toBe('none');
    const { look: _l, looks: _s, ...old } = plain.spec;
    expect(parseReopen({ kind: 'slideshow', spec: old })!.look).toBe('none');
  });
});

describe('wiring (read from the source)', () => {
  it('the maker sends the look and keeps it in the draft and the address', () => {
    const b = src('components/ReelBuilder.tsx');
    expect(b).toMatch(/withLook\(body,/);
    expect(b).toContain('look: re.look, looks: re.looks');
    expect(b).toContain('readLook(d.look)');
    expect(src('components/reel/LookRow.tsx')).toContain('setParams({ look: lookParam(n) })');
  });
  it('the Look row is in the Motion sheet and shows a spinner while it paints', () => {
    expect(src('components/SlideshowTimeline.tsx')).toMatch(/<LookRow look=\{look\}/);
    const row = src('components/reel/LookRow.tsx');
    expect(row).toContain('Applying the look');
    expect(row).toContain('Different on this photo');
  });
  it('the look is painted before the overlays, in the stage and in the video preview', () => {
    const s = src('components/ReelStage.tsx');
    expect(s.indexOf('applyLookToData')).toBeGreaterThan(-1);
    expect(s.indexOf("L.look !== 'none'")).toBeLessThan(s.indexOf('drawOverlays(c, L.overlays'));
    expect(src('components/ReelTrim.tsx')).toContain('filter: lookCss(look)');
  });
  it('no consent text', () => {
    for (const f of ['components/reel/LookRow.tsx', 'lib/reel-look.ts', 'components/reel/useLookedPhotos.ts']) expect(src(f)).not.toMatch(/consent/i);
  });
});
