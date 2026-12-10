import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { handleCollector } from '../src/collector/index.js';

// A post must be measurable the moment it is published (action link_published), with no Meta call, and repeating it must change nothing.
const NOW = new Date('2026-12-10T19:00:00Z');
const OBJECTIVE = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const POST = '33333333-3333-4333-8333-333333333333';
const PENDING = '44444444-4444-4444-8444-444444444444';

let db: PGlite;
const fetchSpy = jest.fn();
const deps = () => ({ db, fetch: fetchSpy as unknown as typeof fetch, token: 'T', version: 'v23.0', now: () => NOW });
const count = async (t: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  await db.exec(`CREATE TABLE published_posts (id UUID PRIMARY KEY, campaign_id UUID NOT NULL, post_id UUID, channel TEXT NOT NULL, channel_post_id TEXT, status TEXT NOT NULL, published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), permalink TEXT);
                 CREATE TABLE media_items (id UUID PRIMARY KEY, objective_id UUID NOT NULL, kind TEXT NOT NULL DEFAULT 'image');`);
  await db.query(`INSERT INTO meas_account (platform, platform_account_id, display_name, credential_ref) VALUES ('instagram','2000','Instagram','ref')`);
  await db.query(`INSERT INTO media_items (id, objective_id, kind) VALUES ($1,$2,'reel')`, [ITEM, OBJECTIVE]);
  await db.query(`INSERT INTO published_posts (id, campaign_id, post_id, channel, channel_post_id, status, published_at, permalink) VALUES ($1,$2,$3,'instagram','17900','published',$4,'https://www.instagram.com/reel/X/')`, [POST, OBJECTIVE, ITEM, new Date('2026-12-10T18:55:00Z')]);
  await db.query(`INSERT INTO published_posts (id, campaign_id, post_id, channel, status) VALUES ($1,$2,$3,'instagram','pending')`, [PENDING, OBJECTIVE, ITEM]);
});
afterAll(async () => { await db.close(); });

describe('link_published', () => {
  it('makes the object and links it to the objective and the item, with no Meta call', async () => {
    const r: any = await handleCollector({ action: 'link_published', post_id: POST }, deps());
    expect(r).toEqual({ link_published: 'registered' });
    const o = (await db.query<any>(`SELECT object_type, next_fetch_at, permalink FROM meas_object WHERE platform_object_id = '17900'`)).rows[0];
    expect(o.object_type).toBe('short_video');
    expect(new Date(o.next_fetch_at).toISOString()).toBe('2026-12-10T19:55:00.000Z'); // 1 h after publishing: Meta's first numbers can lag
    const links = (await db.query<any>(`SELECT l.target_kind AS k, l.target_id AS t FROM meas_link l ORDER BY 1`)).rows;
    expect(links).toEqual([{ k: 'item', t: ITEM }, { k: 'objective', t: OBJECTIVE }, { k: 'published_post', t: POST }]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a repeat changes nothing', async () => {
    const before = [await count('meas_object'), await count('meas_link')];
    await handleCollector({ action: 'link_published', post_id: POST }, deps());
    expect([await count('meas_object'), await count('meas_link')]).toEqual(before);
  });

  it('an object made earlier without links is linked', async () => {
    await db.query(`DELETE FROM meas_link`);
    await handleCollector({ action: 'link_published', post_id: POST }, deps());
    expect(await count('meas_object')).toBe(1);
    expect(await count('meas_link')).toBe(3);
  });

  it('a post that is not published, or unknown, makes nothing', async () => {
    expect(await handleCollector({ action: 'link_published', post_id: PENDING }, deps())).toEqual({ link_published: 'not_published' });
    expect(await handleCollector({ action: 'link_published', post_id: '55555555-5555-4555-8555-555555555555' }, deps())).toEqual({ link_published: 'not_published' });
    expect(await count('meas_object')).toBe(1);
  });

  it('refuses a post_id that is not a UUID', async () => {
    await expect(handleCollector({ action: 'link_published', post_id: "x'; --" }, deps())).rejects.toThrow('post_id');
  });
});

describe('tick safety net (backfill)', () => {
  it('links a published post that has no object, even when link_published never came', async () => {
    await db.exec(`DELETE FROM meas_link; DELETE FROM meas_object`);
    const r: any = await handleCollector({ action: 'tick' }, deps());
    expect(r.published).toBe(1);
    expect(await count('meas_object')).toBe(1);
    expect(await count('meas_link')).toBeGreaterThanOrEqual(3);
  });
});
