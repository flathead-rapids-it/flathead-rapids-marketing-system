import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { handleCollector } from '../src/collector/index.js';
import { syncRegistry } from '../src/collector/sync.js';

// account_backfill with from/to: gaps only, dry run writes nothing, a second run adds nothing, missing days are never 0.
const NOW = new Date('2026-12-12T12:00:00Z');
let db: PGlite;
let calls: { path: string; q: Record<string, string> }[];

const endOf = (day: string) => `${new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 19)}+0000`;
const series = (days: [string, number][]) => ({ data: [{ name: 'x', values: days.map(([d, v]) => ({ value: v, end_time: endOf(d) })) }] });

const fakeFetch = (async (url: string) => {
  const u = new URL(url);
  const q = Object.fromEntries(u.searchParams);
  const p = u.pathname.replace('/v23.0', '');
  calls.push({ path: p, q });
  let body: unknown = { error: { message: 'unexpected', code: 2 } };
  if (p === '/1000') body = { access_token: 'PAGE_TOKEN_FIXTURE' };
  else if (p === '/2000/insights' && q.metric_type === 'time_series') body = series([['2025-12-01', 3], ['2025-12-02', 4], ['2025-12-04', 9]]); // 12-04 is outside the range
  else if (p === '/2000/insights') body = { data: [{ name: 'reach', total_value: { value: 50 } }] };
  else if (p === '/1000/insights' && q.metric === 'page_follows') body = series([['2025-12-01', 100], ['2025-12-02', 101]]);
  else if (p === '/1000/insights') body = series([['2025-12-01', 7], ['2025-12-02', 8]]);
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
}) as unknown as typeof fetch;

const deps = () => ({ db, fetch: fakeFetch, token: 'TOKEN_FIXTURE', version: 'v23.0', now: () => NOW });
const count = async (t: string, where = 'TRUE') => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE ${where}`)).rows[0].n;

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
  process.env.META_PAGE_ID = '1000';
  process.env.META_IG_USER_ID = '2000';
  await syncRegistry(db);
  await db.query(`UPDATE meas_platform SET enabled = TRUE WHERE platform IN ('facebook','instagram')`);
  for (const [platform, id] of [['instagram', '2000'], ['facebook', '1000']]) {
    const a = (await db.query<any>('SELECT id FROM meas_account WHERE platform = $1', [platform])).rows[0];
    await db.query(`INSERT INTO meas_object (account_id, platform, platform_object_id, object_type, attrs) VALUES ($1,$2,$3,'account','{"source":"account"}')`, [a.id, platform, id]);
  }
});
beforeEach(() => { calls = []; });
afterAll(async () => { await db.close(); });

describe('account_backfill with a date range', () => {
  it('rejects bad ranges', async () => {
    await expect(handleCollector({ action: 'account_backfill', platform: 'instagram', from: '2025-12-01', to: '2026-12-12' }, deps())).rejects.toThrow(/on or before 2026-12-11/);
    await expect(handleCollector({ action: 'account_backfill', platform: 'instagram', from: '2025-12-05', to: '2025-12-01' }, deps())).rejects.toThrow(/not start after/);
    await expect(handleCollector({ action: 'account_backfill', platform: 'instagram', from: 'Dec 1', to: '2025-12-02' }, deps())).rejects.toThrow(/YYYY-MM-DD/);
  });

  it('dry run reads Meta and writes nothing', async () => {
    const r: any = await handleCollector({ action: 'account_backfill', platform: 'instagram', from: '2025-12-01', to: '2025-12-03', dry_run: true }, deps());
    expect(r).toMatchObject({ status: 'dry_run', dry_run: true });
    expect(r.summary['2025-12 window=1']).toMatchObject({ days: 2, first: '2025-12-01', last: '2025-12-02' });
    expect(await count('meas_native_obs')).toBe(0);
    expect(await count('meas_run', `kind = 'account_backfill'`)).toBe(0);
  });

  it('writes only days Meta returned, in its own slot, and no 0 for the missing day', async () => {
    const r: any = await handleCollector({ action: 'account_backfill', platform: 'instagram', from: '2025-12-01', to: '2025-12-03' }, deps());
    expect(r).toMatchObject({ status: 'done', dry_run: false });
    const d = (await db.query<any>(`SELECT to_char(d.day,'YYYY-MM-DD') AS day, d.dim_key, d.value FROM meas_obs_daily d JOIN meas_object o ON o.id = d.object_id WHERE o.platform = 'instagram' AND o.object_type = 'account' AND d.metric = 'reach' AND d.dim_key = 'window=1' ORDER BY d.day`)).rows;
    expect(d.map((x) => [x.day, Number(x.value)])).toEqual([['2025-12-01', 3], ['2025-12-02', 4]]);
    expect(await count('meas_native_obs', `slot = 900002`)).toBeGreaterThan(0);
    expect(await count('meas_native_obs', `slot <> 900002`)).toBe(0);
  });

  it('a second run for the same range adds nothing and asks Meta for no window', async () => {
    const before = [await count('meas_native_obs'), await count('meas_obs_daily')];
    calls = [];
    await handleCollector({ action: 'account_backfill', platform: 'instagram', from: '2025-12-01', to: '2025-12-03' }, deps());
    expect([await count('meas_native_obs'), await count('meas_obs_daily')]).toEqual(before);
    expect(calls.filter((c) => c.q.metric_type === 'total_value').length).toBe(0);
  });

  it('Facebook: windows and followers come from the same ranged reads', async () => {
    const r: any = await handleCollector({ action: 'account_backfill', platform: 'facebook', from: '2025-12-01', to: '2025-12-03' }, deps());
    expect(r.status).toBe('done');
    const f = (await db.query<any>(`SELECT to_char(d.day,'YYYY-MM-DD') AS day, d.value FROM meas_obs_daily d JOIN meas_object o ON o.id = d.object_id WHERE o.platform = 'facebook' AND d.metric = 'followers' ORDER BY d.day`)).rows;
    expect(f.map((x) => [x.day, Number(x.value)])).toEqual([['2025-12-01', 100], ['2025-12-02', 101]]);
    expect(calls.every((c) => c.q.until === undefined || Number(c.q.until) > Number(c.q.since))).toBe(true);
  });
});
