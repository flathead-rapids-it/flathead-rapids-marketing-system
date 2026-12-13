import sharp from 'sharp';
import { computeFeatures } from '../src/picker-features';
import { dedupePhoto, planHide, tryDedupePhoto, type PhotoRow } from '../src/dup';

type Asset = { id: string; storage_key: string; size_bytes: number; captured_at: string | null; created_at: string; content_sha256: string | null; width: number; height: number; phash: string };
type Link = { asset_id: string; keeper_id: string; cluster_id: string; kind: string; state: string; reason: string };

let files: Record<string, Buffer>;
let assets: Asset[];
let links: Link[];
let order: string[];

async function scene(w: number, h: number, flip = false): Promise<Buffer> {
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const xx = flip ? w - 1 - x : x;
      px[i] = xx < w / 3 ? 230 : xx < (2 * w) / 3 ? (y < h / 2 ? 30 : 140) : y < h / 3 ? 90 : 200;
      px[i + 1] = y < h / 2 ? 60 : 180;
      px[i + 2] = xx < w / 2 ? 200 : 20;
    }
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

async function add(id: string, data: Buffer, over: Partial<Asset> = {}) {
  const meta = await sharp(data).metadata();
  const f = await computeFeatures(data, meta.width!, meta.height!);
  files[`k/${id}`] = data;
  assets.push({ id, storage_key: `k/${id}`, size_bytes: data.length, captured_at: '2026-11-01T10:00:00Z', created_at: `2026-11-0${assets.length + 1}T10:00:00Z`, content_sha256: null, width: meta.width!, height: meta.height!, phash: f.phash, ...over });
}

const db = {
  query: async (sql: string, p: any[] = []) => {
    if (sql.includes('INSERT INTO asset_dup_links')) {
      order.push(`insert ${p[0]}`);
      if (!links.some((l) => l.asset_id === p[0])) links.push({ asset_id: p[0], keeper_id: p[1], cluster_id: p[2], kind: p[3], state: 'hidden', reason: p[4] });
      return { rows: [] };
    }
    if (sql.startsWith('UPDATE asset_dup_links')) {
      order.push(`repoint ${p[2]}`);
      links.filter((l) => l.keeper_id === p[2]).forEach((l) => ((l.keeper_id = p[0]), (l.cluster_id = p[1])));
      return { rows: [] };
    }
    if (sql.includes('FROM asset_dup_links WHERE keeper_id')) {
      const l = links.find((x) => x.keeper_id === p[0] && x.state === 'hidden');
      return { rows: l ? [{ cluster_id: l.cluster_id }] : [] };
    }
    if (sql.includes('FROM asset_dup_links WHERE asset_id')) return { rows: links.some((l) => l.asset_id === p[0]) ? [{ '?column?': 1 }] : [] };
    if (sql.includes('LEFT JOIN asset_dup_links')) return { rows: assets.filter((a) => a.id !== p[0] && !links.some((l) => l.asset_id === a.id)) };
    if (sql.includes('WHERE m.id = $1')) return { rows: assets.filter((a) => a.id === p[0]) };
    throw new Error('unexpected SQL ' + sql);
  },
};
const s3 = { send: async (cmd: any) => ({ Body: { transformToByteArray: async () => new Uint8Array(files[cmd.input.Key]) } }) } as any;
const d = () => ({ db, s3, bucket: 'library' }) as any;

let big: Buffer;
let small: Buffer;
let other: Buffer;
beforeAll(async () => {
  big = await scene(1600, 1200);
  small = await sharp(big).resize(640, 480).jpeg({ quality: 60 }).toBuffer();
  other = await scene(1600, 1200, true);
});
beforeEach(() => {
  files = {};
  assets = [];
  links = [];
  order = [];
});

describe('dedupePhoto', () => {
  it('hides the new small copy and keeps the big one that was already there', async () => {
    await add('big', big);
    await add('small', small);
    expect(await dedupePhoto(d(), 'small')).toBe('hidden-self');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ asset_id: 'small', keeper_id: 'big', state: 'hidden', kind: 'near' });
    expect(links[0].reason).toContain('bigger picture');
  });

  it('a better copy arriving later hides the older, smaller one', async () => {
    await add('small', small);
    await add('big', big);
    expect(await dedupePhoto(d(), 'big')).toBe('hidden-other');
    expect(links.map((l) => [l.asset_id, l.keeper_id])).toEqual([['small', 'big']]);
  });

  it('a different picture is left alone', async () => {
    await add('a', big);
    await add('b', other);
    expect(await dedupePhoto(d(), 'b')).toBe('none');
    expect(links).toHaveLength(0);
  });

  it('a photo a person brought back (undone) is never hidden again', async () => {
    await add('big', big);
    await add('small', small);
    links.push({ asset_id: 'small', keeper_id: 'big', cluster_id: 'c', kind: 'near', state: 'undone', reason: 'x' });
    expect(await dedupePhoto(d(), 'small')).toBe('skipped');
    expect(links).toHaveLength(1);
    expect(links[0].state).toBe('undone');
  });

  it('a hidden or undone photo is not a candidate for a newer one', async () => {
    await add('small', small);
    links.push({ asset_id: 'small', keeper_id: 'zzz', cluster_id: 'c', kind: 'near', state: 'undone', reason: 'x' });
    await add('big', big);
    expect(await dedupePhoto(d(), 'big')).toBe('none');
  });

  it('exact same file at the same pixels: marked exact, "same file"', async () => {
    await add('first', big, { content_sha256: 'h' });
    await add('second', big, { content_sha256: 'h' });
    await dedupePhoto(d(), 'second');
    expect(links[0]).toMatchObject({ asset_id: 'second', keeper_id: 'first', kind: 'exact', reason: 'same file, the copy uploaded first is kept' });
  });

  it('when the keeper changes, its hidden copies move to the new keeper BEFORE it is hidden itself', async () => {
    const mid = await sharp(big).resize(1000, 750).jpeg({ quality: 80 }).toBuffer();
    await add('mid', mid);
    await add('small', small);
    await dedupePhoto(d(), 'small'); // small hidden under mid
    expect(links).toHaveLength(1);
    await add('big', big);
    order = [];
    expect(await dedupePhoto(d(), 'big')).toBe('hidden-other');
    expect(order[0]).toBe('repoint mid');
    expect(order.indexOf('repoint mid')).toBeLessThan(order.indexOf('insert mid'));
    expect(Object.fromEntries(links.map((l) => [l.asset_id, l.keeper_id]))).toEqual({ small: 'big', mid: 'big' });
    expect(new Set(links.map((l) => l.cluster_id)).size).toBe(1);
  });

  it('the new photo is skipped when it is not an active photo or has no features', async () => {
    expect(await dedupePhoto(d(), 'nope')).toBe('skipped');
  });
});

describe('tryDedupePhoto', () => {
  it('never throws', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(tryDedupePhoto({ db: { query: async () => { throw new Error('db down'); } }, s3, bucket: 'b' } as any, 'x')).resolves.toBeUndefined();
    spy.mockRestore();
  });
});

describe('planHide', () => {
  it('needs at least two copies', () => {
    expect(planHide([], new Set(), 'c', 'a')).toBeNull();
  });
  it('never hides a copy from the list twice and never names the keeper as a loser', () => {
    const row = (id: string, w: number): PhotoRow => ({ id, storage_key: id, size_bytes: w * 100, captured_at: null, created_at: '2026-01-01', content_sha256: null, width: w, height: w, phash: '0' });
    const plan = planHide([row('a', 100), row('b', 300), row('c', 200)], new Set(['c']), 'cl', 'a')!;
    expect(plan.keeperId).toBe('b');
    expect(plan.losers.map((l) => l.id).sort()).toEqual(['a', 'c']);
    expect(plan.formerKeepers).toEqual(['c']);
  });
});
