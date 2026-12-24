// renderReel with a canvas in the spec, end to end with a fake database and S3 and the real ffmpeg (skipped without one):
// the photo is cut from the ORIGINAL at the canvas shape, framing is moved into the window, and the stored row has the canvas size.
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { renderReel } from '../src/reel-render.js';

const bin = process.env.FFMPEG_PATH ?? '/opt/bin/ffmpeg';
const probe = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
const have = probe.status === 0 && /libx264/.test(probe.stdout) && /\baac\b/.test(probe.stdout);

const ID = '1a000000-0000-4000-8000-000000000001';
const VAR = '2b000000-0000-4000-8000-000000000002';
const ASSET = '3c000000-0000-4000-8000-000000000003';

(have ? describe : describe.skip)('renderReel at a canvas', () => {
  it('makes a 1080x1350 file from the original photo and stores the canvas size', async () => {
    const orig = await sharp({ create: { width: 3375, height: 2000, channels: 3, background: '#808080' } }).jpeg().toBuffer();
    const spec = {
      canvas: { w: 1080, h: 1350 },
      photos: [0, 1, 2].map(() => ({ variant_id: VAR, ms: 2000 })),
      motion: 'still', fade_ms: 0,
      frames: { [VAR]: { from: { cx: 0.5, cy: 0.5, zoom: 1 }, to: { cx: 0.5, cy: 0.5, zoom: 1.2 }, ease: 'linear' } },
      overlays: [],
    };
    const sql: { s: string; p: any[] }[] = [];
    const puts: string[] = [];
    const db = {
      query: async (s: string, p: any[] = []) => {
        s = s.replace(/\s+/g, ' ');
        sql.push({ s, p });
        if (s.startsWith('SELECT * FROM reel_renders')) return { rows: [{ id: ID, kind: 'slideshow', spec, status: 'pending', audio_id: null }] };
        if (s.startsWith('SELECT asset_id, preset, status, crop_x')) return { rows: [{ asset_id: ASSET, preset: 'story', status: 'complete', crop_x: 1125, crop_y: 0, crop_w: 1125, crop_h: 2000 }] };
        if (s.startsWith('SELECT id, storage_key, size_bytes FROM media_assets')) return { rows: [{ id: ASSET, storage_key: 'originals/a.jpg', size_bytes: orig.length }] };
        if (s.startsWith('SELECT bbox FROM face_detections')) return { rows: [{ bbox: { left: 0.46, top: 0.15, width: 0.045, height: 0.1 } }, { bbox: 'bad' }] };
        return { rows: [] };
      },
    };
    const s3 = {
      send: async (c: any) => {
        if (c instanceof PutObjectCommand) { puts.push(c.input.Key as string); return {}; }
        return { Body: { transformToByteArray: async () => new Uint8Array(orig) }, ContentLength: orig.length };
      },
    };
    process.env.FFMPEG_PATH = bin;
    expect(await renderReel({ db, s3: s3 as any, bucket: 'b' }, ID)).toBe('complete');
    const done = sql.find((x) => x.s.startsWith("UPDATE reel_renders SET status = 'complete'"))!;
    expect(done.p[3]).toBe(1080); // width
    expect(done.p[4]).toBe(1350); // height
    expect(puts).toContain(`reels/${ID}.mp4`);
  }, 120_000);

  it('refuses a canvas that is not even whole pixels, as a plain failed row', async () => {
    const db = {
      query: async (s: string) => (s.startsWith('SELECT * FROM reel_renders') ? { rows: [{ id: ID, kind: 'slideshow', spec: { canvas: { w: 1081, h: 1350 }, photos: [], motion: 'still', fade_ms: 0 }, status: 'pending' }] } : { rows: [] }),
    };
    expect(await renderReel({ db, s3: {} as any, bucket: 'b' }, ID)).toBe('failed');
  });
});
