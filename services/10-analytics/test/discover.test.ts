import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { handleCollector } from '../src/collector/index.js';
import { backfillDays } from '../src/collector/discover.js';
import { parseCallCounts } from '../src/adapters/graph.js';

// Answers shaped like the read-only calls of 2026-12-04 (Graph v23.0): ids and text are made up, the field layout is the real one.
const NOW = new Date('2026-12-04T12:00:00Z');
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const POST_FB = '22222222-2222-4222-8222-222222222222';
const POST_IG = '33333333-3333-4333-8333-333333333333';

const fbPost = (id: string, created: string, kind: 'photo' | 'album' | 'video' | null, extra: object = {}) => ({
  id: `1000_${id}`, created_time: created, message: `Post ${id}`, permalink_url: `https://www.facebook.com/1000/posts/${id}`, status_type: 'added_photos',
  ...(kind ? { attachments: { data: [{ media_type: kind, type: kind, target: { id: `t${id}` } }] } } : {}), ...extra,
});
const POSTS = [
  fbPost('55', '2026-12-04T08:00:00+0000', 'photo'), // ours (matches published_posts)
  fbPost('56', '2026-11-20T13:00:00+0000', 'album'), // made in the Facebook app
  fbPost('57', '2026-11-10T13:00:00+0000', null), // text post, no attachment
  fbPost('58', '2026-11-05T13:00:00+0000', 'video', { attachments: { data: [{ media_type: 'video', target: { id: 'v900' } }] } }), // also in the videos list: counted once
];
const REELS = [{ id: 'r700', created_time: '2026-11-30T16:00:00+0000', description: 'A Reel', permalink_url: '/reel/r700/', length: 12.5 }];
const VIDEOS = [
  { id: 'r700', created_time: '2026-11-30T16:00:00+0000', permalink_url: '/1000/videos/r700', length: 12.5 }, // the same Reel
  { id: 'v900', created_time: '2026-11-05T13:00:00+0000', permalink_url: '/1000/videos/v900', length: 30 },
];
const IG_MEDIA = [
  { id: 'ig1', media_product_type: 'FEED', media_type: 'IMAGE', timestamp: '2026-12-03T10:00:00+0000', permalink: 'https://www.instagram.com/p/AAA/', caption: 'Ours' },
  { id: 'ig2', media_product_type: 'FEED', media_type: 'CAROUSEL_ALBUM', timestamp: '2026-11-20T10:00:00+0000', permalink: 'https://www.instagram.com/p/BBB/' },
  { id: 'ig3', media_product_type: 'REELS', media_type: 'VIDEO', timestamp: '2026-11-18T10:00:00+0000', permalink: 'https://www.instagram.com/reel/CCC/' },
];
const IG_STORIES = [{ id: 'st1', media_type: 'IMAGE', timestamp: '2026-12-04T09:00:00+0000', permalink: 'https://www.instagram.com/stories/x/st1/' }];

let db: PGlite;
let calls: { path: string; q: Record<string, string> }[];
let script: (path: string, q: Record<string, string>) => { status: number; body: unknown } | undefined;

/** A fake Meta. Pages the Facebook posts list in two pages to prove cursors are followed. */
const fakeFetch = (async (url: string) => {
  const u = new URL(url);
  const q = Object.fromEntries(u.searchParams);
  calls.push({ path: u.pathname.replace('/v23.0', ''), q });
  const p = u.pathname.replace('/v23.0', '');
  let r = script?.(p, q);
  if (!r) {
    const page = (all: unknown[], size: number) => {
      const from = q.after ? Number(q.after) : 0;
      const data = all.slice(from, from + size);
      return { data, ...(from + size < all.length ? { paging: { cursors: { after: String(from + size) }, next: 'https://next' } } : { paging: { cursors: { after: 'end' } } }) };
    };
    const body: unknown =
      p === '/1000' ? { access_token: 'PAGE_TOKEN_FIXTURE', id: '1000' }
      : p === '/1000/published_posts' ? page(POSTS, 2)
      : p === '/1000/video_reels' ? page(REELS, 100)
      : p === '/1000/videos' ? page(VIDEOS, 100)
      : p === '/2000/media' ? page(IG_MEDIA, 100)
      : p === '/2000/stories' ? page(IG_STORIES, 100)
      : { error: { message: 'unexpected', code: 2 } };
    r = { status: 200, body };
  }
  return { ok: r.status < 400, status: r.status, headers: { get: () => null }, json: async () => r!.body };
}) as unknown as typeof fetch;

const deps = (extra: object = {}) => ({ db, fetch: fakeFetch, token: 'TOKEN_FIXTURE', version: 'v23.0', now: () => NOW, ...extra });
const count = async (t: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
const setEnabled = (on: boolean) => db.query(`UPDATE meas_platform SET enabled = $1 WHERE platform IN ('facebook','instagram')`, [on]);

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  await db.exec(`CREATE TABLE published_posts (id UUID PRIMARY KEY, campaign_id UUID NOT NULL, post_id UUID, channel TEXT NOT NULL, channel_post_id TEXT, status TEXT NOT NULL, published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), permalink TEXT);
                 CREATE TABLE media_items (id UUID PRIMARY KEY, objective_id UUID NOT NULL, kind TEXT NOT NULL DEFAULT 'image');`);
  process.env.META_PAGE_ID = '1000';
  process.env.META_IG_USER_ID = '2000';
  const mk = (id: string, channel: string, pid: string) =>
    db.query(`INSERT INTO published_posts (id, campaign_id, channel, channel_post_id, status, published_at, created_at) VALUES ($1,$2,$3,$4,'published',$5,$5)`, [id, CAMPAIGN, channel, pid, new Date('2026-12-04T08:00:00Z')]);
  await mk(POST_FB, 'facebook', '1000_55');
  await mk(POST_IG, 'instagram', 'ig1');
});
beforeEach(() => { calls = []; script = () => undefined; });
afterAll(async () => { await db.close(); });

describe('discovery of every post on the account', () => {
  it('makes no Meta call while the platforms are disabled', async () => {
    const r: any = await handleCollector({ action: 'account_daily' }, deps());
    expect(r.platforms).toEqual({});
    expect(calls).toEqual([]);
  });

  it('first run reads the backfill window, creates every post once and links only ours', async () => {
    await setEnabled(true);
    const r: any = await handleCollector({ action: 'account_daily' }, deps());
    expect(r.platforms.facebook).toMatchObject({ found: 5, linked: 1 }); // 3 posts + Reel + video, the video post is not counted twice
    expect(r.platforms.instagram).toMatchObject({ found: 4, linked: 1 }); // 3 media + 1 story
    // ours (found by M2 from published_posts) were created before: only the others are new
    const types = (await db.query<any>(`SELECT platform_object_id AS id, object_type AS t FROM meas_object ORDER BY platform_object_id`)).rows;
    expect(Object.fromEntries(types.map((x) => [x.id, x.t]))).toEqual({
      '1000': 'account', '2000': 'account', // each enabled platform's own account, read for whole-account reach
      '1000_55': 'image', '1000_56': 'carousel', '1000_57': 'post', r700: 'short_video', v900: 'video',
      ig1: 'image', ig2: 'carousel', ig3: 'short_video', st1: 'story',
    });
    // paging: the posts list needed two calls (2 + 2 rows), and the window start was sent
    const postCalls = calls.filter((c) => c.path === '/1000/published_posts');
    expect(postCalls.length).toBe(2);
    expect(Number(postCalls[0].q.since)).toBe(Math.floor(NOW.getTime() / 1000) - 90 * 86400);
    // links: only the two published posts, each to its post (legacy: post id = campaign id) and its published row; an old campaign post gets no campaign link
    const links = (await db.query<any>(`SELECT o.platform_object_id AS id, l.target_kind AS k FROM meas_link l JOIN meas_object o ON o.id = l.object_id ORDER BY 1, 2`)).rows;
    expect(links).toEqual([
      { id: '1000_55', k: 'post' }, { id: '1000_55', k: 'published_post' },
      { id: 'ig1', k: 'post' }, { id: 'ig1', k: 'published_post' },
    ]);
    const other = (await db.query<any>(`SELECT attrs, title, permalink, published_at FROM meas_object WHERE platform_object_id = 'r700'`)).rows[0];
    expect(other.attrs.source).toBe('platform');
    expect(other.permalink).toBe('https://www.facebook.com/reel/r700/');
    expect(await count('meas_object')).toBe(11); // 9 posts and 2 accounts
    expect((await db.query<any>(`SELECT platform_object_id AS id FROM meas_object WHERE next_fetch_at IS NULL`)).rows).toEqual([]);
  });

  it('a second run is idempotent and reads only the last 7 days', async () => {
    const before = [await count('meas_object'), await count('meas_link')];
    const r: any = await handleCollector({ action: 'account_daily' }, deps());
    expect(r.platforms.facebook.created).toBe(0);
    expect([await count('meas_object'), await count('meas_link')]).toEqual(before);
    expect(Number(calls.find((c) => c.path === '/1000/published_posts')!.q.since)).toBe(Math.floor(NOW.getTime() / 1000) - 7 * 86400);
    // rows older than the window are dropped even where the edge ignores `since` (Reels, videos): the post of today and the Reel of 4 days ago stay
    expect(r.platforms.facebook.found).toBe(2);
  });

  it('fills in a missing permalink on an existing object and never overwrites one', async () => {
    await db.query(`UPDATE meas_object SET permalink = NULL WHERE platform_object_id = 'ig1'`);
    await db.query(`UPDATE meas_object SET permalink = 'https://www.instagram.com/p/KEEP/' WHERE platform_object_id = 'ig2'`);
    await handleCollector({ action: 'account_daily' }, deps());
    const p = Object.fromEntries((await db.query<any>(`SELECT platform_object_id AS id, permalink AS l FROM meas_object WHERE platform_object_id IN ('ig1','ig2')`)).rows.map((x) => [x.id, x.l]));
    expect(p).toEqual({ ig1: 'https://www.instagram.com/p/AAA/', ig2: 'https://www.instagram.com/p/KEEP/' });
  });

  it('an empty answer is an empty set, not an error, and the run is recorded', async () => {
    script = (p) => (p === '/1000' ? undefined : { status: 200, body: { data: [] } });
    const r: any = await handleCollector({ action: 'account_daily' }, deps());
    expect(r.platforms.facebook).toMatchObject({ found: 0, created: 0, linked: 0 });
    expect(r.platforms.facebook.error).toBeUndefined();
    expect((await db.query<any>(`SELECT errors FROM meas_run WHERE kind = 'discover' ORDER BY started_at DESC, id LIMIT 1`)).rows[0].errors).toBe(0);
  });

  it('error 100 on the rich field list is asked again with the minimal fields', async () => {
    let first = true;
    script = (p, q) => {
      if (p === '/1000/published_posts' && q.fields.includes('attachments') && first) { first = false; return { status: 400, body: { error: { message: '(#100) Tried accessing nonexisting field', code: 100 } } }; }
      return undefined;
    };
    const r: any = await handleCollector({ action: 'account_daily' }, deps());
    const posts = calls.filter((c) => c.path === '/1000/published_posts');
    expect(posts[0].q.fields).toContain('attachments');
    expect(posts[1].q.fields).toBe('id,created_time,message,permalink_url');
    expect(r.platforms.facebook.error).toBeUndefined();
  });

  it('an expired token marks the account needs_auth, a rate error blocks it', async () => {
    script = (p) => (p === '/1000' ? { status: 400, body: { error: { message: 'expired', code: 190 } } } : undefined);
    const r: any = await handleCollector({ action: 'account_daily' }, deps());
    expect(r.platforms.facebook.error).toContain('190');
    expect((await db.query<any>(`SELECT status FROM meas_account WHERE platform = 'facebook'`)).rows[0].status).toBe('needs_auth');
    await db.query(`UPDATE meas_account SET status = 'active'`);

    script = (p) => (p === '/2000/media' ? { status: 400, body: { error: { message: 'rate', code: 4 } } } : undefined);
    const r2: any = await handleCollector({ action: 'account_daily' }, deps());
    expect(r2.platforms.instagram.error).toContain('4');
    const ig = (await db.query<any>(`SELECT s.blocked_until FROM meas_adapter_state s JOIN meas_account a ON a.id = s.account_id WHERE a.platform = 'instagram'`)).rows[0];
    expect(new Date(ig.blocked_until).getTime()).toBeGreaterThan(NOW.getTime());
    await setEnabled(false);
  });

  it('the discover action runs discovery alone, and stops at our own usage limit as a rate block', async () => {
    await setEnabled(true);
    await db.query('UPDATE meas_adapter_state SET blocked_until = NULL');
    const r: any = await handleCollector({ action: 'discover' }, deps());
    expect(r.synced).toBeUndefined();
    expect(r.platforms.instagram.found).toBeGreaterThan(0);
    // Meta reports 90% usage: after the first page of a multi-page list we stop and block the account
    await db.query('UPDATE meas_adapter_state SET blocked_until = NULL');
    const hot = (async (url: string) => {
      const res: any = await (fakeFetch as any)(url);
      return { ...res, headers: { get: (n: string) => (n === 'x-app-usage' ? JSON.stringify({ call_count: 90 }) : null) } };
    }) as unknown as typeof fetch;
    const r2: any = await handleCollector({ action: 'discover' }, deps({ fetch: hot }));
    expect(r2.platforms.facebook.error).toContain('own call or usage limit');
    expect(new Date((await db.query<any>(`SELECT blocked_until FROM meas_adapter_state s JOIN meas_account a ON a.id = s.account_id WHERE a.platform = 'facebook'`)).rows[0].blocked_until).getTime()).toBeGreaterThan(NOW.getTime());
    await setEnabled(false);
  });

  it('scope stories reads only the Instagram Stories edge; scope posts leaves Stories out; usage is logged', async () => {
    await setEnabled(true);
    await db.query('UPDATE meas_adapter_state SET blocked_until = NULL');
    const withUsage = (async (url: string) => {
      const res: any = await (fakeFetch as any)(url);
      return { ...res, headers: { get: (n: string) => (n === 'x-app-usage' ? JSON.stringify({ call_count: 7, total_time: 3 }) : n === 'x-business-use-case-usage' ? JSON.stringify({ '2000': [{ call_count: 12, total_time: 1, type: 'instagram' }] }) : null) } };
    }) as unknown as typeof fetch;
    const r: any = await handleCollector({ action: 'discover', scope: 'stories' }, deps({ fetch: withUsage }));
    expect(Object.keys(r.platforms)).toEqual(['instagram']);
    expect(calls.map((c) => c.path).filter((p) => p !== '/1000')).toEqual(['/2000/stories']);
    expect(r.platforms.instagram.usage).toEqual({ app_call_pct: 7, buc_call_pct: 12, stop_pct: 12 });
    const note = (await db.query<any>(`SELECT note FROM meas_run WHERE kind = 'discover' AND note LIKE 'instagram stories:%'`)).rows[0].note;
    expect(note).toContain('usage app 7% buc 12%');
    calls = [];
    await handleCollector({ action: 'discover', scope: 'posts' }, deps());
    expect(calls.some((c) => c.path === '/2000/stories')).toBe(false);
    expect(calls.some((c) => c.path === '/2000/media')).toBe(true);
    await expect(handleCollector({ action: 'discover', scope: 'x' as any }, deps())).rejects.toThrow('scope');
    await setEnabled(false);
  });

  it('parseCallCounts reads call_count from both headers and ignores the rest', () => {
    const h = (m: Record<string, string>) => ({ get: (n: string) => m[n] ?? null });
    expect(parseCallCounts(h({ 'x-app-usage': '{"call_count":5,"total_cputime":90}' }))).toEqual({ app: 5, buc: 0 });
    expect(parseCallCounts(h({ 'x-business-use-case-usage': '{"1":[{"call_count":9,"type":"pages"}]}' }))).toEqual({ app: 0, buc: 9 });
    expect(parseCallCounts(h({ 'x-app-usage': 'not json' }))).toEqual({ app: 0, buc: 0 });
    expect(parseCallCounts(undefined)).toEqual({ app: 0, buc: 0 });
  });

  it('the backfill window is a setting: default 90, whole days 1 to 800', () => {
    expect(backfillDays({})).toBe(90);
    expect(backfillDays({ MEASURE_BACKFILL_DAYS: '30' })).toBe(30);
    expect(backfillDays({ MEASURE_BACKFILL_DAYS: '0' })).toBe(90);
    expect(backfillDays({ MEASURE_BACKFILL_DAYS: '9999' })).toBe(90);
    expect(backfillDays({ MEASURE_BACKFILL_DAYS: 'abc' })).toBe(90);
  });
});

describe('post links (P3)', () => {
  const NEW_POST = '77777777-7777-4777-8777-777777777777';
  const links = async (obj: string) => (await db.query<any>(`SELECT l.target_id AS t FROM meas_link l JOIN meas_object o ON o.id = l.object_id WHERE o.platform_object_id = $1 AND l.target_kind = 'post'`, [obj])).rows.map((r) => r.t);

  it('links a published row to its own post id, falls back to the campaign id, adds no old link, and is idempotent', async () => {
    const { linkPostIds } = await import('../src/collector/discover.js');
    const before = await count('meas_link');
    expect(await links('1000_55')).toEqual([CAMPAIGN]); // post_id is NULL on the fixture row: legacy rule
    await db.query(`UPDATE published_posts SET post_id = $1 WHERE channel_post_id = 'ig1'`, [NEW_POST]);
    await linkPostIds(db);
    expect((await links('ig1')).sort()).toEqual([CAMPAIGN, NEW_POST].sort()); // old row kept, new one added
    const after = await count('meas_link');
    await linkPostIds(db);
    expect(await count('meas_link')).toBe(after);
    expect(after).toBe(before + 1);
    await db.query(`DELETE FROM meas_link WHERE target_kind = 'post'`); // a missing link is repaired by the next run
    await linkPostIds(db);
    expect(await links('1000_55')).toEqual([CAMPAIGN]);
  });

  it('a post of a media item links to its objective and its item, once; repair adds a missing link', async () => {
    const { linkItems } = await import('../src/collector/discover.js');
    const OBJ = '88888888-8888-4888-8888-888888888888';
    const ITEM = '99999999-9999-4999-8999-999999999999';
    await db.query(`INSERT INTO media_items (id, objective_id, kind) VALUES ($1, $2, 'image')`, [ITEM, OBJ]);
    await db.query(`UPDATE published_posts SET campaign_id = $1, post_id = $2 WHERE channel_post_id = '1000_55'`, [OBJ, ITEM]);
    const kinds = async () => (await db.query<any>(`SELECT l.target_kind AS k, l.target_id AS t FROM meas_link l JOIN meas_object o ON o.id = l.object_id WHERE o.platform_object_id = '1000_55' AND l.target_kind IN ('objective', 'item') ORDER BY 1`)).rows;
    expect(await kinds()).toEqual([]);
    expect(await linkItems(db)).toBe(2);
    expect(await kinds()).toEqual([{ k: 'item', t: ITEM }, { k: 'objective', t: OBJ }]);
    expect(await linkItems(db)).toBe(0);
    await db.query(`UPDATE published_posts SET campaign_id = $1, post_id = NULL WHERE channel_post_id = '1000_55'`, [CAMPAIGN]);
  });

  it('does not link an object that is not ours or a post that was never published', async () => {
    expect(await links('r700')).toEqual([]);
  });
});
