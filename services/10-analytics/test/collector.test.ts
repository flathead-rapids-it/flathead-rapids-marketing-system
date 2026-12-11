import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import fx from './fixtures/meta-responses.json';
import { stopReason } from '../src/collector/tick.js';
import { handleCollector } from '../src/collector/index.js';
import { remapPlatform } from '../src/collector/observations.js';

const NOW = new Date('2026-12-04T12:00:00Z');
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const POST = '22222222-2222-4222-8222-222222222222';
let db: PGlite;
let fetched: string[];

/** A fake Meta that answers from the recorded responses. `fail` replaces every answer after the token call. */
const fakeFetch = (fail?: { status: number; body: unknown }) => (async (url: string) => {
  const u = new URL(url);
  fetched.push(u.pathname);
  const body = u.pathname.endsWith('/1000') ? fx.pageToken : fail ? fail.body : u.pathname.endsWith('/insights') ? fx.fbPostInsights : fx.igFeedInsights;
  const status = u.pathname.endsWith('/1000') ? 200 : fail?.status ?? 200;
  return { ok: status < 400, status, headers: { get: () => null }, json: async () => body };
}) as unknown as typeof fetch;

const deps = (extra: object = {}) => ({ db, fetch: fakeFetch(), token: 'TOKEN_FIXTURE', version: 'v23.0', now: () => NOW, ...extra });
const count = async (t: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
const rewind = () => db.query(`UPDATE meas_object SET next_fetch_at = $1, fetch_stage = 0, status = 'active', fail_count = 0`, [new Date(NOW.getTime() - 60_000)]);

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  // The two tables the collector reads (owned by the Publisher and Planner).
  await db.exec(`CREATE TABLE published_posts (id UUID PRIMARY KEY, campaign_id UUID NOT NULL, post_id UUID, channel TEXT NOT NULL, channel_post_id TEXT, status TEXT NOT NULL, published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), permalink TEXT);
                 CREATE TABLE media_items (id UUID PRIMARY KEY, objective_id UUID NOT NULL, kind TEXT NOT NULL DEFAULT 'image');`);
  process.env.META_PAGE_ID = '1000';
  process.env.META_IG_USER_ID = '2000';
  const mk = (id: string, channel: string, pid: string | null, status: string) =>
    db.query(`INSERT INTO published_posts (id, campaign_id, channel, channel_post_id, status, published_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$6)`, [id, CAMPAIGN, channel, pid, status, new Date('2026-12-04T08:00:00Z')]);
  await mk(POST, 'facebook', '1000_55', 'published');
  await mk('33333333-3333-4333-8333-333333333333', 'instagram', '999', 'dry_run'); // never measured
  await mk('44444444-4444-4444-8444-444444444444', 'facebook', null, 'published'); // no id yet
});
beforeEach(() => { fetched = []; });
afterAll(async () => { await db.close(); });

describe('account_daily', () => {
  it('seeds platforms OFF, accounts and registry, and finds only real published posts', async () => {
    const r: any = await handleCollector({ action: 'account_daily' }, deps());
    expect(r.discovered).toBe(1);
    expect((await db.query('SELECT platform, enabled FROM meas_platform ORDER BY platform')).rows).toEqual([{ platform: 'facebook', enabled: false }, { platform: 'instagram', enabled: false }, { platform: 'youtube', enabled: false }]);
    expect(await count('meas_metric_def')).toBe(38);
    expect(await count('meas_account')).toBe(2);
    const o = (await db.query<any>('SELECT object_type, next_fetch_at FROM meas_object')).rows[0];
    expect(o.object_type).toBe('image');
    expect(new Date(o.next_fetch_at).toISOString()).toBe('2026-12-04T12:00:00.000Z'); // published 08:00 + 1 h is past, so now
    expect(await count('meas_link')).toBe(2); // published_post and post (an old campaign post gets no campaign link)
    expect(fetched).toEqual([]);
  });

  it('a second run finds nothing new and does not turn a platform on', async () => {
    await db.query(`UPDATE meas_platform SET enabled = TRUE WHERE platform = 'facebook'`);
    const empty = (async (url: string) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => (new URL(url).pathname.endsWith('/1000') ? fx.pageToken : { data: [] }) })) as unknown as typeof fetch;
    const r: any = await handleCollector({ action: 'account_daily' }, deps({ fetch: empty }));
    expect(r.discovered).toBe(0);
    // The enabled platform's own account becomes a measurable object (read once a day for whole-account reach); a second run makes no second one.
    await handleCollector({ action: 'account_daily' }, deps({ fetch: empty }));
    expect((await db.query<any>(`SELECT platform_object_id, object_type, next_fetch_at FROM meas_object WHERE object_type = 'account'`)).rows).toEqual([{ platform_object_id: '1000', object_type: 'account', next_fetch_at: NOW }]);
    await db.query(`DELETE FROM meas_object WHERE object_type = 'account'`); // the tick tests below count the one post
    expect((await db.query<any>(`SELECT enabled FROM meas_platform WHERE platform = 'facebook'`)).rows[0].enabled).toBe(true);
    await db.query(`UPDATE meas_platform SET enabled = FALSE WHERE platform = 'facebook'`);
  });
});

describe('tick', () => {
  it('makes no Meta call while both platforms are disabled', async () => {
    const s: any = await handleCollector({ action: 'tick' }, deps());
    expect(fetched).toEqual([]);
    expect(s.note).toBe('no enabled platform');
  });

  it('fetches a due object once and schedules the next stage', async () => {
    await db.query(`UPDATE meas_platform SET enabled = TRUE WHERE platform = 'facebook'`);
    const s: any = await handleCollector({ action: 'tick' }, deps());
    expect(s).toMatchObject({ objects: 1, errors: 0 });
    expect(fetched).toEqual(['/v23.0/1000', '/v23.0/1000_55/insights']);
    const o = (await db.query<any>('SELECT fetch_stage, status, last_fetched_at FROM meas_object')).rows[0];
    expect(o.fetch_stage).toBe(1); // age 4 h: the 1 h stage is done, next is 24 h
    expect(await count('meas_native_obs')).toBe(8); // views, unique, 2 reactions + total, 2 clicks + total
    const views = (await db.query(`SELECT value::int AS v, availability FROM meas_obs WHERE metric = 'views'`)).rows;
    expect(views).toEqual([{ v: 653, availability: 'ok' }]);
    expect((await db.query(`SELECT value::int AS v FROM meas_obs WHERE metric = 'likes' AND dim_key = ''`)).rows).toEqual([{ v: 12 }]);
  });

  it('is idempotent: running the same slot again adds no rows', async () => {
    const before = [await count('meas_native_obs'), await count('meas_obs')];
    await rewind();
    await handleCollector({ action: 'tick' }, deps());
    expect([await count('meas_native_obs'), await count('meas_obs')]).toEqual(before);
  });

  it('skips an object another run already claimed', async () => {
    await rewind();
    await db.query(`UPDATE meas_object SET next_fetch_at = $1`, [new Date(NOW.getTime() + 600_000)]);
    await handleCollector({ action: 'tick' }, deps());
    expect(fetched).toEqual([]);
  });

  it('an expired token marks the account needs_auth and keeps the object due', async () => {
    await rewind();
    const s: any = await handleCollector({ action: 'tick' }, deps({ fetch: fakeFetch({ status: 400, body: fx.tokenExpired }) }));
    expect(s.note).toContain('stopped: auth');
    expect((await db.query<any>(`SELECT status FROM meas_account WHERE platform = 'facebook'`)).rows[0].status).toBe('needs_auth');
    expect(new Date((await db.query<any>('SELECT next_fetch_at FROM meas_object')).rows[0].next_fetch_at).getTime()).toBeLessThan(NOW.getTime());
    await db.query(`UPDATE meas_account SET status = 'active'`);
  });

  it('a rate error blocks the account until later and the next tick makes no call', async () => {
    await rewind();
    await handleCollector({ action: 'tick' }, deps({ fetch: fakeFetch({ status: 400, body: fx.rateLimited }) }));
    const blocked = new Date((await db.query<any>('SELECT blocked_until FROM meas_adapter_state')).rows[0].blocked_until);
    expect(blocked.getTime()).toBeGreaterThan(NOW.getTime());
    fetched = [];
    await handleCollector({ action: 'tick' }, deps());
    expect(fetched).toEqual([]);
    await db.query('UPDATE meas_adapter_state SET blocked_until = NULL');
  });

  it('a deleted object becomes gone, and five transient errors make it stalled', async () => {
    await rewind();
    await handleCollector({ action: 'tick' }, deps({ fetch: fakeFetch({ status: 400, body: fx.gone }) }));
    expect((await db.query<any>('SELECT status FROM meas_object')).rows[0].status).toBe('gone');
    await rewind();
    for (let i = 0; i < 5; i++) {
      await db.query(`UPDATE meas_object SET next_fetch_at = $1`, [new Date(NOW.getTime() - 60_000)]);
      await handleCollector({ action: 'tick' }, deps({ fetch: fakeFetch({ status: 500, body: { error: { message: 'x', code: 2 } } }) }));
    }
    expect((await db.query<any>('SELECT status, fail_count FROM meas_object')).rows[0]).toEqual({ status: 'stalled', fail_count: 5 });
  });
});

describe('rate gate and remap', () => {
  it('stops at our own call ceiling and at the usage percent', () => {
    const p = { maxCallsPerRun: 40, stopAtUsagePct: 60 };
    expect(stopReason(p, { calls: 39, usagePct: 10 })).toBeNull();
    expect(stopReason(p, { calls: 40, usagePct: 10 })).toBe('ceiling');
    expect(stopReason(p, { calls: 3, usagePct: 60 })).toBe('usage');
  });

  it('remap rebuilds canonical rows from stored native rows', async () => {
    await db.query('DELETE FROM meas_obs');
    const r = await remapPlatform(db, 'facebook');
    expect(r.objects).toBe(1);
    expect(r.rows).toBeGreaterThan(0);
    expect((await db.query(`SELECT value::int AS v FROM meas_obs WHERE metric = 'views'`)).rows).toEqual([{ v: 653 }]);
  });
});
