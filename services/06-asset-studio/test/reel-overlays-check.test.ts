import { checkLogosActive, checkOverlays } from '../src/reel-overlays-check';
import { checkAnyReelRequest } from '../src/reel-beat-request';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DUR = 10_000;
const stamp = (n = 1, over: Record<string, unknown> = {}) => ({ id: ID(n), kind: 'stamp', name: 'star', x: 0.5, y: 0.5, width: 0.3, rotation: 0, start_ms: 0, end_ms: 2000, fade_ms: 200, ...over });
const text = (over: Record<string, unknown> = {}) => ({ id: ID(2), kind: 'text', text: 'GO TEAM', style: { font: 'bold', color: 'white', outline: true }, x: 0.5, y: 0.2, width: 0.8, rotation: 0, start_ms: 1000, end_ms: 4000, fade_ms: 0, ...over });
const logo = (over: Record<string, unknown> = {}) => ({ id: ID(3), kind: 'logo', asset_id: ID(99), x: 0.9, y: 0.1, width: 0.15, rotation: 0, start_ms: 0, end_ms: 6000, fade_ms: 500, ...over });
const msg = (raw: unknown) => { const r = checkOverlays(raw, DUR); return r.ok ? 'ok' : r.message; };

describe('checkOverlays', () => {
  it('accepts none, and one of each kind', () => {
    expect(checkOverlays(undefined, DUR)).toEqual({ ok: true, value: [] });
    expect(msg([stamp(), text(), logo(), { ...stamp(4), kind: 'frame', name: 'film', x: 0.5, y: 0.5, width: 1 }])).toBe('ok');
  });
  it('a frame is saved clean: whole picture, no turn, no motion, whatever was sent', () => {
    const r = checkOverlays([{ ...stamp(4), kind: 'frame', name: 'film', x: 0.2, y: 0.9, width: 0.3, rotation: 45, motion: 'pop-in' }], DUR);
    expect(r.ok && r.value[0]).toMatchObject({ x: 0.5, y: 0.5, width: 1, rotation: 0 });
    expect(r.ok && 'motion' in r.value[0]).toBe(false);
    expect(msg([{ ...stamp(4), kind: 'frame', name: 'film' }])).toBe('ok');
  });
  it('keeps pop-in on a stamp and refuses an unknown motion', () => {
    const r = checkOverlays([stamp(1, { motion: 'pop-in' })], DUR);
    expect(r.ok && r.value[0].motion).toBe('pop-in');
    expect(msg([stamp(1, { motion: 'spin' })])).toMatch(/unknown motion/);
  });
  it('refuses the 21st overlay', () => {
    expect(msg(Array.from({ length: 20 }, (_, i) => stamp(i + 1)))).toBe('ok');
    expect(msg(Array.from({ length: 21 }, (_, i) => stamp(i + 1)))).toMatch(/at most 20/);
  });
  it('refuses text over 40 characters, empty text and control characters', () => {
    expect(msg([text({ text: 'x'.repeat(40) })])).toBe('ok');
    expect(msg([text({ text: 'x'.repeat(41) })])).toMatch(/40 characters/);
    expect(msg([text({ text: '   ' })])).toMatch(/some text/);
    expect(msg([text({ text: 'a\nb' })])).toMatch(/cannot be drawn/);
  });
  it('refuses invisible text and characters the fonts do not have, accepts accents', () => {
    expect(msg([text({ text: '\u200b' })])).toMatch(/cannot be drawn/);
    expect(msg([text({ text: 'GO \u{1F3C6}' })])).toMatch(/cannot be drawn/);
    expect(msg([text({ text: '日本' })])).toMatch(/cannot be drawn/);
    expect(msg([text({ text: 'Café “Final” – 5€' })])).toBe('ok');
  });
  it('refuses positions outside 0 to 1, NaN and zero width', () => {
    expect(msg([stamp(1, { x: 1.01 })])).toMatch(/inside the picture/);
    expect(msg([stamp(1, { y: -0.1 })])).toMatch(/inside the picture/);
    expect(msg([stamp(1, { x: NaN })])).toMatch(/inside the picture/);
    expect(msg([stamp(1, { width: 0 })])).toMatch(/width/);
  });
  it('refuses an end after the Reel and bad times', () => {
    expect(msg([stamp(1, { end_ms: DUR })])).toBe('ok');
    expect(msg([stamp(1, { end_ms: DUR + 1 })])).toMatch(/after the Reel ends/);
    expect(msg([stamp(1, { start_ms: 2000, end_ms: 2000 })])).toMatch(/end after/);
    expect(msg([stamp(1, { fade_ms: 1001, end_ms: 2000, start_ms: 0 })])).toMatch(/fade/);
  });
  it('refuses stamps and frames that are not on the list', () => {
    expect(msg([stamp(1, { name: '../../etc/passwd' })])).toMatch(/not on the list/);
    expect(msg([stamp(1, { kind: 'frame', name: 'star' })])).toMatch(/not on the list/);
  });
  it('refuses a bad style, a missing logo id, repeated ids and unknown fields are dropped', () => {
    expect(msg([text({ style: { font: 'comic', color: 'white', outline: true } })])).toMatch(/font/);
    expect(msg([logo({ asset_id: 'x' })])).toMatch(/Library image/);
    expect(msg([stamp(1), stamp(1)])).toMatch(/repeats/);
    const r = checkOverlays([stamp(1, { evil: 'x' })], DUR);
    expect(r.ok && (r.value[0] as any).evil).toBeUndefined();
  });
});

describe('checkLogosActive', () => {
  const o = [logo() as any];
  it('passes an active photo, refuses a missing or non-photo asset', async () => {
    expect((await checkLogosActive(o, async () => ({ rows: [{ media_type: 'photo' }] }))).ok).toBe(true);
    expect(await checkLogosActive(o, async () => ({ rows: [] }))).toEqual({ ok: false, message: 'A logo is not in the Library' });
    expect((await checkLogosActive(o, async () => ({ rows: [{ media_type: 'video' }] }))).ok).toBe(false);
  });
  it('asks the Library for the logo id only, and skips other kinds', async () => {
    const calls: unknown[][] = [];
    await checkLogosActive([stamp() as any, logo() as any, logo({ id: ID(5) }) as any], async (_s, p) => { calls.push(p); return { rows: [{ media_type: 'photo' }] }; });
    expect(calls).toEqual([[ID(99)]]);
  });
});

describe('checkAnyReelRequest with overlays', () => {
  const video = { kind: 'video', spec: { asset_id: ID(50), start_ms: 2000, end_ms: 12000, crop: { x: 100, y: 0, w: 1080, h: 1920 } } };
  it('refuses bad overlays with a plain sentence, passes good ones on, and none stays none', () => {
    expect(checkAnyReelRequest(video).ok).toBe(true);
    const bad = checkAnyReelRequest({ ...video, overlays: [text({ text: 'x'.repeat(41) })] });
    expect(bad.ok ? '' : bad.code).toBe('BAD_OVERLAYS');
    const good = checkAnyReelRequest({ ...video, overlays: [stamp(1, { end_ms: 9000 })] });
    expect(good.ok && good.overlays?.length).toBe(1);
    const late = checkAnyReelRequest({ ...video, overlays: [stamp(1, { end_ms: 10_001 })] });
    expect(late.ok).toBe(false);
    const none = checkAnyReelRequest(video);
    expect(none.ok && none.overlays).toBeUndefined();
  });
});
