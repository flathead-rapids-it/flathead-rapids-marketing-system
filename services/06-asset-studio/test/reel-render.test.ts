import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { handleReelRequested, PermanentError, purgeReelsFor, reelKey, reelPosterKey, renderReel } from '../src/reel-render';

const mockRender = { loads: [] as string[], crops: [] as any[], width: 4000, height: 6000 };
jest.mock('../src/render', () => ({
  loadSource: async (_s3: any, _b: string, key: string) => { mockRender.loads.push(key); return { data: Buffer.from('orig'), width: mockRender.width, height: mockRender.height }; },
  renderVariant: async (_src: any, crop: any, w: number, h: number) => { mockRender.crops.push({ crop, w, h }); return Buffer.from('cropped'); },
}));

const ID = '11111111-2222-4333-8444-555555555555';
const ASSET = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const V1 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e61';
const V2 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e62';
const V3 = '7a2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e63';

const SOURCE = `  Duration: 00:00:12.34, start: 0.000000, bitrate: 17000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv), 1080x1920, 17000 kb/s, 30 fps, 30 tbr (default)
  Stream #0:1[0x2](und): Audio: aac (LC), 44100 Hz, stereo, fltp (default)`;
const outReport = (sec: string) => `  Duration: 00:00:${sec}, start: 0.000000, bitrate: 6000 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1080x1920 [SAR 1:1 DAR 9:16], 6000 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 2 kb/s (default)`;
const box = (type: string, size: number) => {
  const b = Buffer.alloc(size);
  b.writeUInt32BE(size, 0);
  b.write(type, 4, 'latin1');
  return b;
};
const MP4_OK = Buffer.concat([box('ftyp', 24), box('moov', 100), box('mdat', 50)]);

let row: any;
let sql: { text: string; params: any[] }[];
let puts: any[];
let deletes: string[];
let calls: string[][];
let outSeconds: string;
let posterFails: boolean;
let variants: Record<string, any>;
let assetActive: boolean;
let assetRow: any;
let encodeFails: boolean;

const ffmpeg = async (args: string[], allow?: boolean) => {
  calls.push(args);
  if (allow) return args.at(-1)!.endsWith('out.mp4') ? outReport(outSeconds) : SOURCE;
  if (args.includes('-frames:v')) {
    if (posterFails) throw new Error('no frame');
    await writeFile(args.at(-1)!, 'jpg');
    return '';
  }
  if (encodeFails) throw new Error('ffmpeg failed: boom /tmp/secret/path');
  await writeFile(args.at(-1)!, MP4_OK);
  return '';
};

const deps = () => ({
  ffmpeg,
  bucket: 'b',
  db: {
    query: async (text: string, params: any[] = []) => {
      sql.push({ text, params });
      if (text.startsWith('SELECT * FROM reel_renders')) return { rows: row ? [row] : [] };
      if (text.includes('FROM media_assets') && text.includes('media_type')) return { rows: assetRow ? [assetRow] : [] };
      if (text.includes('FROM media_assets')) return { rows: assetActive ? [{ id: ASSET, storage_key: 'originals/p.jpg', size_bytes: '1000' }] : [] };
      if (text.includes('FROM asset_variants')) return { rows: variants[params[0]] ? [variants[params[0]]] : [] };
      if (text.includes('FROM reel_renders WHERE spec')) return { rows: row && row.spec_text?.includes(params[0].slice(1, -1)) ? [{ id: row.id }] : [] };
      return { rows: [] };
    },
  },
  s3: {
    send: async (cmd: any) => {
      const name = cmd.constructor.name;
      if (name === 'GetObjectCommand') return { ContentLength: 10, Body: Readable.from([Buffer.from('data')]) };
      if (name === 'PutObjectCommand') {
        puts.push(cmd.input.Key);
        for await (const _ of (cmd.input.Body instanceof Buffer ? [cmd.input.Body] : cmd.input.Body)) void _; // drain the stream before the temp dir is removed
        return {};
      }
      if (name === 'DeleteObjectCommand') deletes.push(cmd.input.Key);
      return {};
    },
  } as any,
});

const statusUpdates = () => sql.filter((q) => q.text.startsWith('UPDATE reel_renders')).map((q) => q.text.match(/status = '(\w+)'/)?.[1]);

beforeEach(() => {
  mockRender.loads = []; mockRender.crops = []; mockRender.width = 4000; mockRender.height = 6000;
  sql = []; puts = []; deletes = []; calls = [];
  outSeconds = '07.00'; posterFails = false; assetActive = true; encodeFails = false;
  assetRow = { media_type: 'video', storage_key: 'originals/a.mov', size_bytes: '1000' };
  variants = Object.fromEntries([V1, V2, V3].map((v) => [v, { asset_id: ASSET, preset: 'story', status: 'complete', storage_key: `variants/${ASSET}/story.jpg` }]));
  row = { id: ID, kind: 'video', status: 'pending', spec: { asset_id: ASSET, start_ms: 2000, end_ms: 9000, crop: { x: 0, y: 0, w: 1080, h: 1920 } } };
});

describe('renderReel: video', () => {
  it('renders, uploads poster then video, and marks the row complete', async () => {
    expect(await renderReel(deps(), ID)).toBe('complete');
    expect(puts).toEqual([reelPosterKey(ID), reelKey(ID)]);
    expect(statusUpdates()).toEqual(['processing', 'complete']);
    const done = sql.find((q) => q.text.includes("status = 'complete'"))!;
    expect(done.params).toEqual([ID, `reels/${ID}.mp4`, `reels/${ID}.jpg`, 1080, 1920, 7000, MP4_OK.length]);
  });
  it('with a track: also stores a separate preview file; the final file key is unchanged', async () => {
    row.audio_id = '555';
    expect(await renderReel(deps(), ID)).toBe('complete');
    expect(puts).toEqual([reelPosterKey(ID), reelKey(ID), `reels/${ID}-preview.mp4`]);
    expect(calls.some((a) => a.includes('-c:v') && a.includes('copy') && a.includes('-map') && a.includes('1:a:0'))).toBe(true);
    // the render itself stays silent: no track input in its ffmpeg call
    expect(calls[0].join(' ')).not.toContain('track');
  });
  it('a preview that fails never fails the Reel', async () => {
    row.audio_id = '555';
    const d = deps();
    const base = d.ffmpeg;
    d.ffmpeg = async (args: string[], allow?: boolean) => { if (args.includes('1:a:0')) throw new Error('mux boom'); return base(args, allow); };
    expect(await renderReel(d, ID)).toBe('complete');
    expect(puts).toEqual([reelPosterKey(ID), reelKey(ID)]);
    expect(statusUpdates().at(-1)).toBe('complete');
  });
  it('still completes when the poster cannot be made', async () => {
    posterFails = true;
    expect(await renderReel(deps(), ID)).toBe('complete');
    expect(puts).toEqual([reelKey(ID)]);
    expect(sql.find((q) => q.text.includes("status = 'complete'"))!.params[2]).toBeNull();
  });
  it('skips a finished render and an unknown row; does nothing twice', async () => {
    row.status = 'complete';
    expect(await renderReel(deps(), ID)).toBe('skipped');
    row = undefined;
    expect(await renderReel(deps(), ID)).toBe('skipped');
    expect(await renderReel(deps(), 'not-a-uuid')).toBe('skipped');
    expect(calls).toHaveLength(0);
    expect(puts).toHaveLength(0);
  });
  it.each([
    ['the video left the Library', () => { assetRow = undefined; }, 'no longer in the Library'],
    ['it is not a video', () => { assetRow.media_type = 'photo'; }, 'no longer in the Library'],
    ['it is too large', () => { assetRow.size_bytes = '1600000000'; }, 'too large'],
    ['the end is past the video', () => { row.spec.end_ms = 20000; }, 'past the end'],
    ['the crop is outside the picture', () => { row.spec.crop = { x: 100, y: 0, w: 1080, h: 1920 }; }, 'outside'],
  ])('permanent failure, no retry: %s', async (_n, change, text) => {
    change();
    expect(await renderReel(deps(), ID)).toBe('failed');
    const fail = sql.find((q) => q.text.includes("status = 'failed'"))!;
    expect(fail.params[1]).toContain(text);
    expect(puts).toHaveLength(0);
  });
  it('a finished file that fails its checks is a permanent failure and is not uploaded', async () => {
    outSeconds = '09.00';
    expect(await renderReel(deps(), ID)).toBe('failed');
    expect(sql.find((q) => q.text.includes("status = 'failed'"))!.params[1]).toContain('failed its checks');
    expect(puts).toHaveLength(0);
  });
  it('an ffmpeg crash marks the row failed with a plain sentence and throws, so EventBridge retries', async () => {
    encodeFails = true;
    await expect(renderReel(deps(), ID)).rejects.toThrow('boom');
    const fail = sql.find((q) => q.text.includes("status = 'failed'"))!;
    expect(fail.params[1]).toBe('The render failed and will be tried again');
    expect(JSON.stringify(sql)).not.toContain('/tmp/secret');
    // a retry starts again from 'failed'
    row.status = 'failed';
    encodeFails = false;
    expect(await renderReel(deps(), ID)).toBe('complete');
  });
});

describe('renderReel: slideshow', () => {
  beforeEach(() => {
    row = { id: ID, kind: 'slideshow', status: 'pending', spec: { photos: [V1, V2, V1].map((v) => ({ variant_id: v, ms: 3000 })), motion: 'zoom_in', fade_ms: 500 } };
    outSeconds = '08.00';
  });
  it('downloads each photo once, renders and completes', async () => {
    expect(await renderReel(deps(), ID)).toBe('complete');
    const run = calls.find((a) => a.includes('-filter_complex'))!;
    expect(run.filter((a) => a === '-i')).toHaveLength(4); // 3 photos + silence
    expect(sql.filter((q) => q.text.includes('FROM asset_variants'))).toHaveLength(2); // V1 and V2 once
    expect(puts).toEqual([reelPosterKey(ID), reelKey(ID)]);
  });
  it('refuses a photo whose post image is not a complete story crop', async () => {
    variants[V2].preset = 'square';
    expect(await renderReel(deps(), ID)).toBe('failed');
    expect(calls.some((a) => a.includes('-filter_complex'))).toBe(false);
  });
  it('refuses a photo that was deleted from the Library', async () => {
    assetActive = false;
    expect(await renderReel(deps(), ID)).toBe('failed');
  });
});

describe('renderReel: per-Reel crops', () => {
  const CROP = { x: 100, y: 200, w: 1080, h: 1920 };
  beforeEach(() => {
    row = { id: ID, kind: 'slideshow', status: 'pending', spec: { photos: [V1, V2, V3].map((v) => ({ variant_id: v, ms: 3000 })), motion: 'zoom_in', fade_ms: 500, crops: { [V2]: CROP } } };
    outSeconds = '08.00';
  });
  it('cuts the cropped photo from the original at 1080x1920 and uses the Story variant for the rest', async () => {
    expect(await renderReel(deps(), ID)).toBe('complete');
    expect(mockRender.loads).toEqual(['originals/p.jpg']);
    expect(mockRender.crops).toEqual([{ crop: CROP, w: 1080, h: 1920 }]);
  });
  it('without a crop key it never reads the original', async () => {
    row.spec.crops = {};
    expect(await renderReel(deps(), ID)).toBe('complete');
    expect(mockRender.loads).toEqual([]);
  });
  it('fails for good when the crop is outside the original', async () => {
    mockRender.width = 1000; mockRender.height = 1800;
    expect(await renderReel(deps(), ID)).toBe('failed');
    expect(calls.some((a) => a.includes('-filter_complex'))).toBe(false);
  });
});

describe('events', () => {
  it('ignores events of another type and starts the render for ours', async () => {
    expect(await handleReelRequested(deps(), { 'detail-type': 'catalog.asset.created', detail: { render_id: ID } })).toBe('skipped');
    expect(await handleReelRequested(deps(), { 'detail-type': 'studio.reel.requested', detail: {} })).toBe('skipped');
    expect(await handleReelRequested(deps(), { 'detail-type': 'studio.reel.requested', detail: { render_id: ID } })).toBe('complete');
  });
  it('PermanentError is an Error', () => {
    expect(new PermanentError('x')).toBeInstanceOf(Error);
  });
});

describe('purge', () => {
  it('deletes the files and row of a reel that used the asset, once', async () => {
    row.spec_text = JSON.stringify(row.spec);
    expect(await purgeReelsFor(deps(), [ASSET, ASSET, 'bad id', V1])).toBe(1);
    expect(deletes).toEqual([reelKey(ID), reelPosterKey(ID), `reels/${ID}-preview.mp4`]);
    expect(sql.some((q) => q.text.startsWith('DELETE FROM reel_renders') && q.params[0] === ID)).toBe(true);
    expect(sql.every((q) => !q.params.includes('bad id'))).toBe(true);
  });
  it('does nothing when no reel used it', async () => {
    row.spec_text = JSON.stringify(row.spec);
    expect(await purgeReelsFor(deps(), [V3])).toBe(0);
    expect(deletes).toEqual([]);
  });
});
