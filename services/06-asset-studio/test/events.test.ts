import sharp from 'sharp';
import { handleCatalogCreated } from '../src/events';

const ASSET = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';
const PRESETS = ['facebook_feed', 'square', 'ig_portrait', 'story'];

let image: Buffer;
let puts: any[];
let writes: { sql: string; params: any[] }[];
let assetRow: any;
let variants: any[];

const deps = () => ({
  db: {
    query: async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM media_assets')) return { rows: assetRow ? [assetRow] : [] };
      if (sql.includes('FROM asset_variants')) return { rows: variants };
      writes.push({ sql, params });
      return { rows: [{ id: 'v', focus_source: 'auto' }] };
    },
  },
  s3: {
    send: async (cmd: any) => {
      if (cmd.constructor.name === 'GetObjectCommand') return { Body: { transformToByteArray: async () => new Uint8Array(image) } };
      puts.push(cmd.input);
      return {};
    },
  } as any,
  rekognition: { send: async () => ({ FaceDetails: [] }) } as any,
  bucket: 'library',
});

const ev = (media_type = 'photo') => ({ 'detail-type': 'catalog.asset.created', detail: { asset_id: ASSET, media_type } });

beforeAll(async () => {
  image = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#2a7' } }).jpeg().toBuffer();
});
beforeEach(() => {
  puts = [];
  writes = [];
  variants = [];
  assetRow = { id: ASSET, media_type: 'photo', storage_key: 'assets/a.jpg' };
});

describe('handleCatalogCreated', () => {
  it('makes all 4 post images for a photo', async () => {
    expect(await handleCatalogCreated(deps(), ev())).toBe('made');
    expect(puts.map((p) => p.Key).sort()).toEqual(PRESETS.map((p) => `variants/${ASSET}/${p}.jpg`).sort());
    expect(writes.filter((w) => w.sql.startsWith('INSERT'))).toHaveLength(4);
    expect(writes[0].params).toContain('system:auto-crop');
  });

  it('skips video', async () => {
    expect(await handleCatalogCreated(deps(), ev('video'))).toBe('skipped');
    expect(puts).toHaveLength(0);
  });

  it('skips a missing asset and a bad event without throwing', async () => {
    assetRow = undefined;
    expect(await handleCatalogCreated(deps(), ev())).toBe('skipped');
    expect(await handleCatalogCreated(deps(), { 'detail-type': 'other' })).toBe('skipped');
  });

  it('keeps a manual crop and makes the rest', async () => {
    variants = [{ id: 'm1', preset: 'square', focus_source: 'manual' }];
    expect(await handleCatalogCreated(deps(), ev())).toBe('made');
    expect(puts.some((p) => p.Key.endsWith('/square.jpg'))).toBe(false);
    expect(puts).toHaveLength(3);
  });

  it('does nothing on a repeat', async () => {
    variants = PRESETS.map((preset) => ({ id: preset, preset, focus_source: 'auto' }));
    expect(await handleCatalogCreated(deps(), ev())).toBe('skipped');
    expect(puts).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('throws on a real failure so EventBridge retries', async () => {
    const d = deps();
    d.s3 = { send: async () => { throw new Error('s3 down'); } } as any;
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(handleCatalogCreated(d, ev())).rejects.toThrow('s3 down');
    expect(spy).toHaveBeenCalled();
  });
});
