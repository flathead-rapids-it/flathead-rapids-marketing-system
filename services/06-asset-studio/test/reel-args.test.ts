import {
  checkOutput, checkReelRequest, moovFirst, motionExpr, msToFrames, parseMediaInfo, seconds, slideshowArgs, slideshowGraph, slideshowTimeline, videoArgs,
  type SlideshowSpec, type VideoSpec,
} from '../src/reel-args';

const A = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const V1 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
const V2 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e62';
const V3 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e63';

const video = (over: any = {}) => ({ kind: 'video', spec: { asset_id: A, start_ms: 2000, end_ms: 12000, crop: { x: 100, y: 0, w: 1080, h: 1920 }, ...over } });
const show = (over: any = {}) => ({
  kind: 'slideshow',
  spec: { photos: [V1, V2, V3].map((v) => ({ variant_id: v, ms: 3000 })), motion: 'zoom_in', fade_ms: 500, ...over },
});

describe('timeline math', () => {
  it('uses whole frames and the xfade offset rule', () => {
    // d = 60, 90, 60 frames; fade 15 frames
    const t = slideshowTimeline([2000, 3000, 2000], 500);
    expect(t.clipFrames).toEqual([60, 90, 60]);
    expect(t.fadeFrames).toBe(15);
    expect(t.offsets).toEqual([45, 120]); // 60-15, (60+90)-2*15
    expect(t.totalFrames).toBe(180); // 210 - 2*15
  });
  it('total equals the last join end: offset + clip + 0 (the last clip ends at the total)', () => {
    const t = slideshowTimeline([2500, 4000, 2200, 8000, 2000], 700);
    const last = t.offsets[t.offsets.length - 1] + t.clipFrames[t.clipFrames.length - 1];
    expect(last).toBe(t.totalFrames);
  });
  it('a zero fade is a plain sum', () => {
    expect(slideshowTimeline([2000, 2000, 2000], 0)).toMatchObject({ offsets: [60, 120], totalFrames: 180 });
  });
  it('rounds to frames and prints exact seconds', () => {
    expect(msToFrames(2017)).toBe(61);
    expect(seconds(45)).toBe('1.5');
    expect(seconds(1)).toBe('0.033333');
  });
});

describe('request check', () => {
  it('accepts a video and a slideshow and returns clean copies', () => {
    const v = checkReelRequest({ ...video(), extra: 1 });
    expect(v).toMatchObject({ ok: true, durationMs: 10000 });
    const s = checkReelRequest(show({ evil: 1 }));
    expect(s).toMatchObject({ ok: true, durationMs: 8000 }); // 3 x 3 s minus 2 fades of 0.5 s
    expect((s as any).value.spec).not.toHaveProperty('evil');
  });
  it('refuses video lengths outside 3 to 90 s', () => {
    expect(checkReelRequest(video({ end_ms: 4999 }))).toMatchObject({ ok: false, message: expect.stringContaining('3 seconds') });
    expect(checkReelRequest(video({ end_ms: 92001 }))).toMatchObject({ ok: false, message: expect.stringContaining('90 seconds') });
    expect(checkReelRequest(video({ end_ms: 5000 }))).toMatchObject({ ok: true });
    expect(checkReelRequest(video({ end_ms: 92000 }))).toMatchObject({ ok: true });
  });
  it('refuses a crop that is not 9:16, outside whole numbers, or too small', () => {
    expect(checkReelRequest(video({ crop: { x: 0, y: 0, w: 1080, h: 1080 } }))).toMatchObject({ ok: false });
    expect(checkReelRequest(video({ crop: { x: 0.5, y: 0, w: 1080, h: 1920 } }))).toMatchObject({ ok: false });
    expect(checkReelRequest(video({ crop: { x: -1, y: 0, w: 1080, h: 1920 } }))).toMatchObject({ ok: false });
    expect(checkReelRequest(video({ crop: { x: 0, y: 0, w: 180, h: 320 } }))).toMatchObject({ ok: false });
    expect(checkReelRequest(video({ asset_id: 'x' }))).toMatchObject({ ok: false });
  });
  it('slideshow: 3 to 12 photos, 2 to 8 s each, fade 0 to 1 s, known motion', () => {
    const p = (n: number, ms = 3000) => Array.from({ length: n }, () => ({ variant_id: V1, ms }));
    expect(checkReelRequest(show({ photos: p(2) }))).toMatchObject({ ok: false });
    expect(checkReelRequest(show({ photos: p(13, 2000) }))).toMatchObject({ ok: false });
    expect(checkReelRequest(show({ photos: p(12, 2000) }))).toMatchObject({ ok: true });
    expect(checkReelRequest(show({ photos: p(3, 1999) }))).toMatchObject({ ok: false });
    expect(checkReelRequest(show({ photos: p(3, 8001) }))).toMatchObject({ ok: false });
    expect(checkReelRequest(show({ fade_ms: 1001 }))).toMatchObject({ ok: false });
    expect(checkReelRequest(show({ fade_ms: 0 }))).toMatchObject({ ok: true });
    expect(checkReelRequest(show({ motion: 'spin' }))).toMatchObject({ ok: false });
    expect(checkReelRequest(show({ photos: [{ variant_id: 'nope', ms: 3000 }, ...p(2)] }))).toMatchObject({ ok: false });
  });
  it('slideshow: the length after fades must be 3 to 90 s', () => {
    const p = Array.from({ length: 12 }, () => ({ variant_id: V1, ms: 8000 })); // 96 s, minus 11 fades of 0.5 s = 90.5 s
    expect(checkReelRequest(show({ photos: p }))).toMatchObject({ ok: false, message: expect.stringContaining('90 seconds') });
    expect(checkReelRequest(show({ photos: p, fade_ms: 600 }))).toMatchObject({ ok: true }); // 89.4 s
  });
  it('refuses a missing kind or spec', () => {
    expect(checkReelRequest({})).toMatchObject({ ok: false });
    expect(checkReelRequest({ kind: 'gif', spec: {} })).toMatchObject({ ok: false });
  });
});

describe('slideshow crops', () => {
  const C = { x: 10, y: 20, w: 540, h: 960 };
  it('accepts a valid crop and keeps only its four numbers', () => {
    const r: any = checkReelRequest(show({ crops: { [V1]: { ...C, evil: 1 } } }));
    expect(r.ok).toBe(true);
    expect(r.value.spec.crops).toEqual({ [V1]: C });
  });
  it('no crops means no crops key; a missing key is fine', () => {
    expect((checkReelRequest(show()) as any).value.spec).not.toHaveProperty('crops');
    expect((checkReelRequest(show({ crops: { [V1]: C } })) as any).value.spec.crops).not.toHaveProperty(V2);
  });
  it('drops a key that is not a photo of this Reel', () => {
    const other = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e69';
    expect((checkReelRequest(show({ crops: { [other]: C } })) as any).value.spec).not.toHaveProperty('crops');
  });
  it('refuses a wrong shape, fractions, a tiny box and bad keys', () => {
    for (const bad of [{ ...C, h: 540 }, { ...C, x: 1.5 }, { x: 0, y: 0, w: 9, h: 16 }, { ...C, x: -1 }]) {
      const r = checkReelRequest(show({ crops: { [V1]: bad } }));
      expect(r.ok).toBe(false);
    }
    expect(checkReelRequest(show({ crops: { nope: C } })).ok).toBe(false);
    expect(checkReelRequest(show({ crops: [C] })).ok).toBe(false);
  });
});

describe('golden ffmpeg arguments', () => {
  const spec = (video() as any).spec as VideoSpec;
  it('video with sound: trim, crop, scale, 30 fps, AAC', () => {
    expect(videoArgs(spec, true, 'in.mov', 'out.mp4').join(' ')).toBe(
      '-hide_banner -nostdin -y -ss 2 -t 10 -i in.mov -map 0:v:0 -map 0:a:0 ' +
        '-vf crop=1080:1920:100:0,scale=1080:1920:flags=lanczos,setsar=1,fps=30,scale=out_range=tv,format=yuv420p -af apad ' +
        '-c:v libx264 -profile:v high -preset veryfast -crf 21 -maxrate 8M -bufsize 16M -g 60 -keyint_min 60 -sc_threshold 0 -pix_fmt yuv420p ' +
        '-c:a aac -b:a 128k -ar 48000 -ac 2 -movflags +faststart -map_metadata:g -1 -t 10 out.mp4'
    );
  });
  it('video without sound gets a silent track of the same length', () => {
    const a = videoArgs(spec, false, 'in.mp4', 'o.mp4');
    expect(a.join(' ')).toContain('-i in.mp4 -f lavfi -t 10 -i anullsrc=r=48000:cl=stereo -map 0:v:0 -map 1:a:0');
    expect(a).not.toContain('-af');
  });
  it('slideshow graph with fades (3 photos, zoom in)', () => {
    const s = (show({ photos: [2000, 3000, 2000].map((ms, i) => ({ variant_id: [V1, V2, V3][i], ms })) }) as any).spec as SlideshowSpec;
    const t = slideshowTimeline([2000, 3000, 2000], 500);
    const chain = (i: number, d: number) =>
      `[${i}:v]scale=2160:3840:flags=lanczos,zoompan=z='1+0.08*on/${d - 1}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${d}:s=1080x1920:fps=30,setsar=1,settb=AVTB,scale=out_range=tv,format=yuv420p[v${i}]`;
    expect(slideshowGraph(s, t)).toBe(
      [
        chain(0, 60), chain(1, 90), chain(2, 60),
        '[v0][v1]xfade=transition=fade:duration=0.5:offset=1.5[x1]',
        '[x1][v2]xfade=transition=fade:duration=0.5:offset=4[xout]',
        '[xout]format=yuv420p[vout]',
      ].join(';')
    );
  });
  it('slideshow with no fade uses concat', () => {
    const s = (show({ fade_ms: 0 }) as any).spec as SlideshowSpec;
    const g = slideshowGraph(s, slideshowTimeline([3000, 3000, 3000], 0));
    expect(g).toContain('[v0][v1][v2]concat=n=3:v=1:a=0,format=yuv420p[vout]');
    expect(g).not.toContain('xfade');
  });
  it('slideshow command: one input per photo (no -loop), silent track as long as the picture', () => {
    const s = (show() as any).spec as SlideshowSpec; // 3 x 3 s, fade 0.5 s -> 8 s
    const a = slideshowArgs(s, ['a.jpg', 'b.jpg', 'c.jpg'], 'o.mp4');
    expect(a).not.toContain('-loop');
    expect(a.slice(0, 11)).toEqual(['-hide_banner', '-nostdin', '-y', '-i', 'a.jpg', '-i', 'b.jpg', '-i', 'c.jpg', '-f', 'lavfi']);
    expect(a.join(' ')).toContain('-t 8 -i anullsrc=r=48000:cl=stereo -filter_complex');
    expect(a.join(' ')).toContain('-map [vout] -map 3:a');
    expect(a.slice(-3)).toEqual(['-t', '8', 'o.mp4']);
  });
  it('motions stay inside the picture', () => {
    expect(motionExpr('still', 60).z).toBe('1');
    expect(motionExpr('zoom_out', 61).z).toBe('1.08-0.08*on/60');
    expect(motionExpr('pan', 61)).toMatchObject({ z: '1.08', x: '(iw-iw/zoom)*on/60' });
  });
});

const IPHONE = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'source':
  Duration: 00:00:12.34, start: 0.000000, bitrate: 17000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 1920x1080, 17000 kb/s, 29.97 fps, 29.97 tbr (default)
    Side data:
      displaymatrix: rotation of -90.00 degrees
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp (default)`;
const OUT = `  Duration: 00:00:08.00, start: 0.000000, bitrate: 6000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1080x1920 [SAR 1:1 DAR 9:16], 6000 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 2 kb/s (default)`;

const box = (type: string, size: number) => {
  const b = Buffer.alloc(size);
  b.writeUInt32BE(size, 0);
  b.write(type, 4, 'latin1');
  return b;
};

describe('reading ffmpeg -i', () => {
  it('reads an iPhone clip and turns the size upright', () => {
    expect(parseMediaInfo(IPHONE)).toEqual({ width: 1080, height: 1920, durationMs: 12340, fps: 29.97, video: 'hevc', pixFmt: 'yuv420p10le', audio: 'aac', sampleRate: 44100 });
  });
  it('a file with no sound and cover art', () => {
    const i = parseMediaInfo('  Stream #0:0: Video: mjpeg, yuvj420p, 300x300 (attached pic)\n  Stream #0:1: Video: h264 (High), yuv420p, 640x360, 25 fps');
    expect(i).toMatchObject({ video: 'h264', width: 640, height: 360, audio: null });
  });
  it('finds moov before mdat', () => {
    expect(moovFirst(Buffer.concat([box('ftyp', 24), box('moov', 100), box('mdat', 50)]))).toBe(true);
    expect(moovFirst(Buffer.concat([box('ftyp', 24), box('free', 8), box('mdat', 50), box('moov', 100)]))).toBe(false);
    expect(moovFirst(Buffer.alloc(0))).toBe(false);
  });
});

describe('output check', () => {
  const head = Buffer.concat([box('ftyp', 24), box('moov', 100), box('mdat', 50)]);
  it('passes a file that meets the target', () => {
    expect(checkOutput(parseMediaInfo(OUT), 8000, 5_000_000, head)).toEqual([]);
  });
  it('lists every problem in plain words', () => {
    const bad = parseMediaInfo(OUT.replace('h264', 'hevc').replace('1080x1920', '720x1280').replace('30 fps', '25 fps').replace('48000 Hz', '44100 Hz').replace('yuv420p(', 'yuv444p('));
    const out = checkOutput(bad, 9000, 300_000_000, Buffer.concat([box('mdat', 50), box('moov', 100)]));
    expect(out).toHaveLength(8);
  });
  it('allows a frame of rounding in the length', () => {
    expect(checkOutput(parseMediaInfo(OUT), 8030, 1, head)).toEqual([]);
    expect(checkOutput(parseMediaInfo(OUT), 8200, 1, head)).toHaveLength(1);
  });
});

describe('per-photo frames (F3)', () => {
  const move = { from: { cx: 0.5, cy: 0.5, zoom: 1 }, to: { cx: 0.4, cy: 0.5, zoom: 1.3 }, ease: 'out' };
  it('keeps a clean copy, drops ids not in the Reel, and is absent when not sent', () => {
    const other = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e99';
    const r = checkReelRequest(show({ frames: { [V2]: { ...move, extra: 1 }, [other]: move } }));
    expect(r).toMatchObject({ ok: true });
    if (r.ok && r.value.kind === 'slideshow') expect(r.value.spec.frames).toEqual({ [V2]: move });
    const none = checkReelRequest(show());
    if (none.ok && none.value.kind === 'slideshow') expect('frames' in none.value.spec).toBe(false);
  });
  it.each([
    ['zoom 3.5', { ...move, to: { ...move.to, zoom: 3.5 } }],
    ['centre 1.2', { ...move, from: { ...move.from, cx: 1.2 } }],
    ['bad ease', { ...move, ease: 'bounce' }],
    ['NaN', { ...move, to: { ...move.to, cy: NaN } }],
  ])('refuses %s', (_n, m) => {
    expect(checkReelRequest(show({ frames: { [V1]: m } }))).toMatchObject({ ok: false });
  });
  it('refuses a bad key and a non-object', () => {
    expect(checkReelRequest(show({ frames: { nope: move } }))).toMatchObject({ ok: false });
    expect(checkReelRequest(show({ frames: [move] }))).toMatchObject({ ok: false });
  });
  it('only the photo with frames changes in the graph', () => {
    const spec = { ...(show().spec as any), frames: { [V2]: move } } as SlideshowSpec;
    const plain = slideshowGraph({ ...spec, frames: undefined }, slideshowTimeline([3000, 3000, 3000], 500));
    const g = slideshowGraph(spec, slideshowTimeline([3000, 3000, 3000], 500));
    const chain = (t: string, i: number) => t.split(';')[i];
    expect(chain(g, 0)).toBe(chain(plain, 0));
    expect(chain(g, 2)).toBe(chain(plain, 2));
    expect(chain(g, 1)).not.toBe(chain(plain, 1));
    expect(chain(g, 1)).toContain('(on/');
  });
});
