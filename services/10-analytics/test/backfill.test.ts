import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { handleCollector } from '../src/collector/index.js';
import { syncRegistry } from '../src/collector/sync.js';
import { monthWindow } from '../src/collector/backfill.js';

// The month backfill (2025-01 onward). Answers are shaped like the real read-only calls of 2026-12-06 (Graph v23.0).
const NOW = new Date('2026-12-06T12:00:00Z');
const IG_MEDIA = [
  { id: 'ig-jan2', media_product_type: 'FEED', media_type: 'CAROUSEL_ALBUM', timestamp: '2025-01-20T18:00:00+0000', permalink: 'https://www.instagram.com/p/B/' },
  { id: 'ig-jan1', media_product_type: 'FEED', media_type: 'IMAGE', timestamp: '2025-01-13T18:35:46+0000', permalink: 'https://www.instagram.com/p/A/' },
];
const FB_POSTS = [
  { id: '1000_91', created_time: '2025-01-13T18:35:50+0000', message: 'Old post', permalink_url: '/1000/posts/91', status_type: 'added_photos', attachments: { data: [{ media_type: 'photo' }] } },
];

let db: PGlite;
let calls: { path: string; q: Record<string, string> }[];
let script: (path: string, q: Record<string, string>) => { status?: number; body: unknown; headers?: Record<string, string> } | undefined;

const igInsights = { data: ['views', 'reach', 'likes', 'comments'].map((name, i) => ({ name, period: 'lifetime', values: [{ value: 300 - i * 50 }] })) };
const fbInsights = { data: [{ name: 'post_media_view', period: 'lifetime', values: [{ value: 1356 }] }, { name: 'post_total_media_view_unique', period: 'lifetime', values: [{ value: 15 }] }] };

const fakeFetch = (async (url: string) => {
  const u = new URL(url);
  const q = Object.fromEntries(u.searchParams);
  const p = u.pathname.replace('/v23.0', '');
  calls.push({ path: p, q });
  const s = script(p, q);
  const body: unknown = s?.body ?? (
    p === '/1000' ? { access_token: 'PAGE_TOKEN_FIXTURE' }
    : p === '/2000/media' ? { data: IG_MEDIA, paging: { cursors: { after: 'end' } } }
    : p === '/1000/published_posts' ? { data: FB_POSTS, paging: { cursors: { after: 'end' } } }
    : p === '/1000/video_reels' || p === '/1000/videos' ? { data: [] }
    : p === '/ig-jan1/insights' || p === '/ig-jan2/insights' ? igInsights
    : p === '/1000_91/insights' ? fbInsights
    : { error: { message: 'unexpected', code: 2 } });
  const h = s?.headers ?? {};
  return { ok: (s?.status ?? 200) < 400, status: s?.status ?? 200, headers: { get: (n: string) => h[n.toLowerCase()] ?? null }, json: async () => body };
}) as unknown as typeof fetch;

const deps = () => ({ db, fetch: fakeFetch, token: 'TOKEN_FIXTURE', version: 'v23.0', now: () => NOW });
const count = async (t: string, where = 'TRUE') => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE ${where}`)).rows[0].n;

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  await db.exec(`CREATE TABLE published_posts (id UUID PRIMARY KEY, campaign_id UUID NOT NULL, post_id UUID, channel TEXT NOT NULL, channel_post_id TEXT, status TEXT NOT NULL, published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), permalink TEXT);
                 CREATE TABLE media_items (id UUID PRIMARY KEY, objective_id UUID NOT NULL, kind TEXT NOT NULL DEFAULT 'image');`);
  process.env.META_PAGE_ID = '1000';
  process.env.META_IG_USER_ID = '2000';
  await syncRegistry(db); // makes the two platform accounts
  await db.query(`UPDATE meas_platform SET enabled = TRUE WHERE platform IN ('facebook','instagram')`);
});
beforeEach(() => { calls = []; script = () => undefined; });
afterAll(async () => { await db.close(); });

describe('month window', () => {
  it('accepts 2025-01 onward and rejects the rest', () => {
    expect(monthWindow('2025-01', NOW)).toEqual({ from: new Date('2025-01-01T00:00:00Z'), to: new Date('2025-02-01T00:00:00Z') });
    expect(monthWindow('2025-12', NOW).to).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(() => monthWindow('2024-12', NOW)).toThrow(/starts at/);
    expect(() => monthWindow('2025-13', NOW)).toThrow(/YYYY-MM/);
    expect(() => monthWindow('2027-01', NOW)).toThrow(/future/);
  });
});

describe('backfill of one month', () => {
  it('listOnly counts the posts and writes nothing', async () => {
    const r: any = await handleCollector({ action: 'backfill', platform: 'instagram', month: '2025-01', listOnly: true }, deps());
    expect(r).toMatchObject({ status: 'listed', found: 2, created: 0 });
    expect(await count('meas_object')).toBe(0);
    expect(calls.every((c) => !c.path.endsWith('/insights'))).toBe(true);
  });

  it('sends the month as since and until and a small page size', async () => {
    const m = calls.length ? calls : (await handleCollector({ action: 'backfill', platform: 'instagram', month: '2025-01', listOnly: true }, deps()), calls);
    const list = m.find((c) => c.path === '/2000/media')!;
    expect(list.q.since).toBe(String(Date.parse('2025-01-01T00:00:00Z') / 1000));
    expect(list.q.until).toBe(String(Date.parse('2025-02-01T00:00:00Z') / 1000));
    expect(list.q.limit).toBe('25');
  });

  it('makes the objects, reads each once, ends them as final and marks them historic', async () => {
    const r: any = await handleCollector({ action: 'backfill', platform: 'instagram', month: '2025-01' }, deps());
    expect(r).toMatchObject({ status: 'done', found: 2, created: 2, fetched: 2, remaining: 0, errors: 0 });
    const o = (await db.query<any>(`SELECT status, settled_at, next_fetch_at, last_fetched_at, attrs FROM meas_object WHERE platform_object_id = 'ig-jan1'`)).rows[0];
    expect(o.status).toBe('ended');
    expect(o.settled_at).not.toBeNull();
    expect(o.next_fetch_at).toBeNull();
    expect(o.attrs.backfill.month).toBe('2025-01');
    expect(await count('meas_native_obs', `native_name = 'views' AND availability = 'ok'`)).toBe(2);
    expect(await count('meas_run', `kind = 'backfill' AND finished_at IS NOT NULL`)).toBe(3);
  });

  it('a second call changes nothing and makes no insights call', async () => {
    const before = [await count('meas_object'), await count('meas_native_obs')];
    const r: any = await handleCollector({ action: 'backfill', platform: 'instagram', month: '2025-01' }, deps());
    expect(r).toMatchObject({ status: 'done', created: 0, fetched: 0 });
    expect([await count('meas_object'), await count('meas_native_obs')]).toEqual(before);
    expect(calls.filter((c) => c.path.endsWith('/insights'))).toEqual([]);
    // no duplicate observation keys
    expect((await db.query<any>(`SELECT count(*)::int AS n FROM (SELECT 1 FROM meas_native_obs GROUP BY object_id, native_name, dim_key, period, period_start, slot HAVING count(*) > 1) x`)).rows[0].n).toBe(0);
  });

  it('the regular 30-minute tick does not pick backfilled objects up', async () => {
    const r: any = await handleCollector({ action: 'tick' }, deps());
    expect(r.objects).toBe(0);
    expect(calls.filter((c) => c.path.endsWith('/insights'))).toEqual([]);
  });

  it('a rate error blocks the account for an hour, keeps the rest for later and resumes', async () => {
    script = (p) => (p === '/1000_91/insights' ? { status: 400, body: { error: { code: 4, message: 'App request limit reached' } } } : undefined);
    const r: any = await handleCollector({ action: 'backfill', platform: 'facebook', month: '2025-01' }, deps());
    expect(r).toMatchObject({ status: 'blocked', created: 1, fetched: 0, remaining: 1 });
    const blocked = (await db.query<any>(`SELECT s.blocked_until FROM meas_adapter_state s JOIN meas_account a ON a.id = s.account_id WHERE a.platform = 'facebook'`)).rows[0].blocked_until;
    expect(new Date(blocked).getTime() - NOW.getTime()).toBeGreaterThanOrEqual(3_600_000);
    // still blocked: no call at all
    calls = [];
    expect(((await handleCollector({ action: 'backfill', platform: 'facebook', month: '2025-01' }, deps())) as any).status).toBe('blocked');
    expect(calls).toEqual([]);
    // block over: the same month resumes and reads the one post that has no numbers
    await db.query(`UPDATE meas_adapter_state SET blocked_until = NULL`);
    script = () => undefined;
    const r2: any = await handleCollector({ action: 'backfill', platform: 'facebook', month: '2025-01' }, deps());
    expect(r2).toMatchObject({ status: 'done', created: 0, fetched: 1, remaining: 0 });
  });

  it('stops when the usage header reaches 40 percent, and never accepts a higher limit', async () => {
    await db.query(`DELETE FROM meas_object WHERE platform = 'instagram'`);
    script = (p) => (p === '/2000/media' ? undefined : p.endsWith('/insights') ? { body: igInsights, headers: { 'x-app-usage': '{"call_count":45}' } } : undefined);
    const r: any = await handleCollector({ action: 'backfill', platform: 'instagram', month: '2025-01', stopAtUsagePct: 90 }, deps());
    expect(r.status).toBe('partial');
    expect(r.stop).toMatch(/40%/);
    expect(r).toMatchObject({ fetched: 1, remaining: 1 });
  });

  it('rejects a month before 2025-01', async () => {
    await expect(handleCollector({ action: 'backfill', platform: 'instagram', month: '2024-12' }, deps())).rejects.toThrow(/starts at/);
    await expect(handleCollector({ action: 'backfill', platform: 'youtube', month: '2025-01' }, deps())).rejects.toThrow(/platform/);
  });
});
