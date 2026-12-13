import sharp from 'sharp';
import { handleCatalogCreated, handleCatalogPurged } from '../src/events';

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
      if (sql.includes('asset_dup_links')) return { rows: [] }; // the duplicate step reads these; it has its own tests (dup.test.ts)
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
    expect(puts.map((p) => p.Key).sort()).toEqual([...PRESETS.map((p) => `variants/${ASSET}/${p}.jpg`), `thumbs/${ASSET}.jpg`].sort());
    expect(writes.filter((w) => w.sql.startsWith('INSERT INTO asset_variants'))).toHaveLength(4);
    expect(writes.find((w) => w.sql.startsWith('INSERT INTO asset_variants'))!.params).toContain('system:auto-crop');
  });

  it('also writes a 400 px upright thumbnail and its row', async () => {
    await handleCatalogCreated(deps(), ev());
    const thumb = puts.find((p) => p.Key === `thumbs/${ASSET}.jpg`);
    expect(thumb.ContentType).toBe('image/jpeg');
    expect((await sharp(thumb.Body).metadata()).width).toBe(400);
    const row = writes.find((w) => w.sql.includes('INSERT INTO asset_thumbs'))!;
    expect(row.params).toEqual([ASSET, `thumbs/${ASSET}.jpg`]);
  });

  it('stores picker features for a new photo, and a failure there does not stop the post images', async () => {
    await handleCatalogCreated(deps(), ev());
    const row = writes.find((w) => w.sql.includes('INSERT INTO asset_picker_features'))!;
    expect(row.params[0]).toBe(ASSET);
    writes = [];
    const d = deps();
    const q = d.db.query;
    d.db.query = async (sql: string, params: any[] = []) => { if (sql.includes('asset_picker_features')) throw new Error('table missing'); return q(sql, params); };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await handleCatalogCreated(d, ev())).toBe('made');
    expect(spy).toHaveBeenCalledWith('studio picker features: failed', expect.anything());
  });

  it('a thumbnail failure does not fail the post images', async () => {
    const d = deps();
    const send = d.s3.send;
    d.s3 = { send: async (cmd: any) => { if (cmd.input?.Key?.startsWith('thumbs/')) throw new Error('thumb denied'); return send(cmd); } } as any;
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await handleCatalogCreated(d, ev())).toBe('made');
    expect(writes.filter((w) => w.sql.startsWith('INSERT INTO asset_variants'))).toHaveLength(4);
    expect(spy).toHaveBeenCalledWith('studio thumb failed', expect.anything());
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
    expect(puts).toHaveLength(4); // 3 post images + the thumbnail
  });

  it('does nothing on a repeat', async () => {
    variants = PRESETS.map((preset) => ({ id: preset, preset, focus_source: 'auto' }));
    expect(await handleCatalogCreated(deps(), ev())).toBe('skipped');
    expect(puts).toHaveLength(0);
    expect(writes.filter((w) => !w.sql.includes("asset_picker_features"))).toHaveLength(0); // the feature row is an idempotent upsert
  });

  it('throws on a real failure so EventBridge retries', async () => {
    const d = deps();
    d.s3 = { send: async () => { throw new Error('s3 down'); } } as any;
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(handleCatalogCreated(d, ev())).rejects.toThrow('s3 down');
    expect(spy).toHaveBeenCalled();
  });
});

describe('handleCatalogPurged', () => {
  const VKEYS = PRESETS.map((p) => `variants/${ASSET}/${p}.jpg`);
  let deletes: string[];
  let sqls: string[];
  const pdeps = (marked = true) => ({
    db: {
      query: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes('FROM media_assets')) return { rows: marked ? [{ id: ASSET }] : [] };
        if (sql.includes('FROM asset_variants')) return { rows: [...VKEYS.map((k) => ({ id: k, storage_key: k })), { id: 'x', storage_key: 'assets/other.jpg' }] };
        return { rows: [] };
      },
    },
    s3: { send: async (cmd: any) => void deletes.push(cmd.input.Key) } as any,
    bucket: 'library',
  });
  const pev = (id: any = ASSET) => ({ 'detail-type': 'catalog.asset.purged', detail: { asset_id: id } });
  beforeEach(() => {
    deletes = [];
    sqls = [];
  });

  it('deletes the variant files and rows, and only files under variants/<asset>/', async () => {
    expect(await handleCatalogPurged(pdeps(), pev())).toBe('purged');
    expect(deletes.filter((k) => k.startsWith('variants/')).sort()).toEqual([...VKEYS].sort());
    expect(sqls.some((s) => s.startsWith('DELETE FROM asset_variants'))).toBe(true);
  });

  it('also deletes the thumbnail file and row', async () => {
    await handleCatalogPurged(pdeps(), pev());
    expect(deletes).toContain(`thumbs/${ASSET}.jpg`);
    expect(sqls.some((s) => s.startsWith('DELETE FROM asset_thumbs'))).toBe(true);
  });

  it('also deletes the picker features row', async () => {
    await handleCatalogPurged(pdeps(), pev());
    expect(sqls.some((s) => s.startsWith('DELETE FROM asset_picker_features'))).toBe(true);
  });

  it('also deletes a video playback copy and poster, and their row', async () => {
    await handleCatalogPurged(pdeps(), pev());
    expect(deletes).toContain(`playback/${ASSET}.mp4`);
    expect(deletes).toContain(`posters/${ASSET}.jpg`);
    expect(sqls.some((s) => s.startsWith('DELETE FROM asset_playback'))).toBe(true);
  });

  it('looks for Reels made from the asset before its rows go', async () => {
    await handleCatalogPurged(pdeps(), pev());
    const look = sqls.findIndex((s) => s.includes('FROM reel_renders'));
    expect(look).toBeGreaterThan(-1);
    expect(look).toBeLessThan(sqls.findIndex((s) => s.startsWith('DELETE FROM asset_variants')));
  });

  it('does nothing when the catalog row is not marked purged', async () => {
    expect(await handleCatalogPurged(pdeps(false), pev())).toBe('skipped');
    expect(deletes).toHaveLength(0);
    expect(sqls.some((s) => s.startsWith('DELETE'))).toBe(false);
  });

  it('skips a bad event; a repeat finds nothing left and still succeeds', async () => {
    expect(await handleCatalogPurged(pdeps(), pev('not-a-uuid'))).toBe('skipped');
    expect(await handleCatalogPurged(pdeps(), { 'detail-type': 'other', detail: { asset_id: ASSET } })).toBe('skipped');
    expect(await handleCatalogPurged(pdeps(), pev())).toBe('purged');
  });

  it('keeps the rows and throws (retry) when a file delete fails', async () => {
    const d = pdeps();
    d.s3 = { send: async () => { throw new Error('denied'); } } as any;
    await expect(handleCatalogPurged(d, pev())).rejects.toThrow('denied');
    expect(sqls.some((s) => s.startsWith('DELETE'))).toBe(false);
  });
});
