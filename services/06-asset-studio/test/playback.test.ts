import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { decide, handlePlayback, makePlayback, parseProbe, playbackArgs, playbackKey, posterKey } from '../src/playback';

const ASSET = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

const IPHONE_HEVC = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'source':
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 1920x1080, 30 fps (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp (default)
  Stream #0:2[0x3](und): Data: none (mebx / 0x7862656D)`;
const H264 = `  Stream #0:0(und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1280x720, 30 fps
  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp`;

describe('codec decision', () => {
  it('copies H.264 8-bit with AAC: only the index moves', () => {
    expect(decide(parseProbe(H264))).toEqual({ video: 'copy', audio: 'copy', action: 'remux' });
  });
  it('re-encodes HEVC (and 10-bit) video, keeps AAC sound', () => {
    expect(parseProbe(IPHONE_HEVC)).toEqual({ video: 'hevc', pixFmtOk: false, audio: 'aac' });
    expect(decide(parseProbe(IPHONE_HEVC))).toEqual({ video: 'encode', audio: 'copy', action: 'reencode' });
  });
  it('re-encodes 10-bit H.264', () => {
    expect(decide(parseProbe(H264.replace('yuv420p(', 'yuv420p10le('))).video).toBe('encode');
  });
  it('re-encodes non-AAC sound, and handles a silent video', () => {
    expect(decide(parseProbe(H264.replace('Audio: aac', 'Audio: pcm_s16le'))).audio).toBe('encode');
    expect(decide(parseProbe(H264.split('\n')[0]))).toEqual({ video: 'copy', audio: 'none', action: 'remux' });
  });
  it('ignores cover art and refuses a file with no video', () => {
    const art = '  Stream #0:0: Video: mjpeg, yuvj420p, 300x300 (attached pic)\n  Stream #0:1: Audio: mp3, 44100 Hz';
    expect(() => decide(parseProbe(art))).toThrow('no video stream');
  });
});

describe('ffmpeg arguments', () => {
  it('always puts the index first, drops extra data tracks and location metadata', () => {
    const a = playbackArgs(decide(parseProbe(H264)), 'in', 'out.mp4');
    expect(a).toEqual(expect.arrayContaining(['-movflags', '+faststart', '-map', '0:v:0', '-map', '0:a:0', '-map_metadata:g', '-1']));
    expect(a.slice(a.indexOf('-c:v'), a.indexOf('-c:v') + 2)).toEqual(['-c:v', 'copy']);
    expect(a.at(-1)).toBe('out.mp4');
  });
  it('re-encodes to H.264 8-bit and AAC when needed, no audio map when silent', () => {
    const a = playbackArgs({ video: 'encode', audio: 'encode', action: 'reencode' }, 'in', 'o');
    expect(a).toEqual(expect.arrayContaining(['libx264', 'yuv420p', 'aac', '+faststart']));
    expect(playbackArgs({ video: 'copy', audio: 'none', action: 'remux' }, 'in', 'o')).not.toContain('0:a:0');
  });
});

it('uses fixed keys per video', () => {
  expect(playbackKey('abc')).toBe('playback/abc.mp4');
  expect(posterKey('abc')).toBe('posters/abc.jpg');
});

describe('handlePlayback', () => {
  let puts: any[];
  let writes: { sql: string; params: any[] }[];
  let asset: any;
  let have: any[];
  let calls: string[][];
  const ffmpeg = async (args: string[], allow?: boolean) => {
    calls.push(args);
    if (allow) return IPHONE_HEVC; // the probe
    await writeFile(args.at(-1)!, 'data'); // output or poster
    return '';
  };
  const deps = () => ({
    db: {
      query: async (sql: string, params: any[] = []) => {
        if (sql.includes('FROM media_assets')) return { rows: asset ? [asset] : [] };
        if (sql.includes('FROM asset_playback')) return { rows: have };
        writes.push({ sql, params });
        return { rows: [] };
      },
    },
    s3: {
      send: async (cmd: any) => {
        if (cmd.constructor.name === 'GetObjectCommand') return { ContentLength: 4, Body: Readable.from([Buffer.from('mov!')]) };
        puts.push(cmd.input);
        if (cmd.input.Body?.on) for await (const _ of cmd.input.Body); // drain the upload stream
        return {};
      },
    } as any,
    bucket: 'library',
    ffmpeg,
  });
  const ev = (media_type = 'video') => ({ 'detail-type': 'catalog.asset.created', detail: { asset_id: ASSET, media_type } });
  beforeEach(() => {
    puts = [];
    writes = [];
    calls = [];
    have = [];
    asset = { id: ASSET, media_type: 'video', storage_key: 'assets/uploads/a.mov' };
  });

  it('re-encodes an HEVC video, writes both files at new keys, never the original, and records it', async () => {
    expect(await handlePlayback(deps(), ev())).toBe('reencode');
    expect(puts.map((p) => p.Key).sort()).toEqual([`playback/${ASSET}.mp4`, `posters/${ASSET}.jpg`]);
    expect(puts.find((p) => p.Key.startsWith('playback/')).ContentType).toBe('video/mp4');
    expect(writes[0].params).toEqual([ASSET, `playback/${ASSET}.mp4`, `posters/${ASSET}.jpg`, 'reencode']);
    expect(calls.some((c) => c.includes('libx264'))).toBe(true);
  });

  it('keeps the playback copy when only the poster fails', async () => {
    const d = deps();
    d.ffmpeg = async (args, allow) => {
      if (args.includes('-frames:v')) throw new Error('no frame');
      return ffmpeg(args, allow);
    };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await handlePlayback(d, ev())).toBe('reencode');
    expect(puts.map((p) => p.Key)).toEqual([`playback/${ASSET}.mp4`]);
    expect(writes[0].params[2]).toBeNull();
    spy.mockRestore();
  });

  it('skips photos, missing or hidden assets, and videos that already have a copy', async () => {
    expect(await handlePlayback(deps(), ev('photo'))).toBe('skipped');
    asset = null;
    expect(await handlePlayback(deps(), ev())).toBe('skipped');
    asset = { id: ASSET, media_type: 'video', storage_key: 'k' };
    have = [{ asset_id: ASSET }];
    expect(await handlePlayback(deps(), ev())).toBe('skipped');
    expect(puts).toHaveLength(0);
  });

  it('throws (retry) and records nothing when ffmpeg fails', async () => {
    const d = deps();
    d.ffmpeg = async (_a, allow) => {
      if (allow) return IPHONE_HEVC;
      throw new Error('ffmpeg failed');
    };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(handlePlayback(d, ev())).rejects.toThrow('ffmpeg failed');
    expect(writes).toHaveLength(0);
    expect(puts).toHaveLength(0);
    spy.mockRestore();
  });

  it('refuses a source over the size limit', async () => {
    const d = deps();
    const send = d.s3.send;
    d.s3 = { send: async (c: any) => (c.constructor.name === 'GetObjectCommand' ? { ContentLength: 2_000_000_000, Body: Readable.from([]) } : send(c)) };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(makePlayback(d, ASSET, 'k')).rejects.toThrow('limit');
    spy.mockRestore();
  });
});
