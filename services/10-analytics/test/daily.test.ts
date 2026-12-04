import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { buildDaily, lifetimeToDaily, type Snap } from '../src/collector/daily.js';
import { handleCollector } from '../src/collector/index.js';
import { DEFS } from '../src/rollup/index.js';

const snap = (day: string, hour: number, value: number | null, availability = 'ok'): Snap => ({ day, at: Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`), value, availability, currency: null });
const views = DEFS.get('views')!; // adds up over time
const reach = DEFS.get('reach')!; // does not

describe('lifetime counters to daily rows', () => {
  it('a counter that adds up becomes growth per day; the first read goes on the publish day', () => {
    const r = lifetimeToDaily(views, [snap('2026-12-02', 9, 10), snap('2026-12-03', 9, 25), snap('2026-12-05', 9, 40)], '2026-12-01');
    expect(r.map((x) => [x.day, x.value, x.basis])).toEqual([['2026-12-01', 10, 'snapshot_diff'], ['2026-12-03', 15, 'snapshot_diff'], ['2026-12-05', 15, 'snapshot_diff']]);
  });
  it('a counter that went down is clamped, and the last read of a day wins', () => {
    const r = lifetimeToDaily(views, [snap('2026-12-02', 8, 10), snap('2026-12-02', 20, 12), snap('2026-12-03', 9, 11)], null);
    expect(r.map((x) => x.value)).toEqual([12, 0]);
  });
  it('a metric that does not add up keeps the last read of each day', () => {
    const r = lifetimeToDaily(reach, [snap('2026-12-02', 8, 100), snap('2026-12-03', 9, 140)], '2026-12-01');
    expect(r.map((x) => [x.day, x.value, x.basis])).toEqual([['2026-12-02', 100, 'snapshot_last'], ['2026-12-03', 140, 'snapshot_last']]);
  });
  it('a day that could not be read is not 0, and does not become the baseline', () => {
    const r = lifetimeToDaily(views, [snap('2026-12-02', 9, 10), snap('2026-12-03', 9, null, 'na'), snap('2026-12-04', 9, 30)], '2026-12-02');
    expect(r.map((x) => [x.day, x.value, x.availability])).toEqual([['2026-12-02', 10, 'ok'], ['2026-12-03', null, 'na'], ['2026-12-04', 20, 'ok']]);
  });
});

describe('buildDaily on the database', () => {
  let db: PGlite;
  const NOW = new Date('2026-12-04T12:00:00Z');
  const OBJ = '44444444-4444-4444-8444-444444444444';
  beforeAll(async () => {
    db = new PGlite();
    const dir = path.join(__dirname, '../src/db/migrations');
    for (const f of fs.readdirSync(dir).sort()) await db.exec(fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX'));
    await db.query(`INSERT INTO meas_platform (platform, side, display_name, adapter, enabled) VALUES ('instagram','organic','Instagram','instagram',TRUE) ON CONFLICT DO NOTHING`);
    const acc = (await db.query<any>(`INSERT INTO meas_account (platform, platform_account_id, display_name, credential_ref) VALUES ('instagram','2000','Instagram','x') RETURNING id`)).rows[0].id;
    await db.query(`INSERT INTO meas_object (id, account_id, platform, platform_object_id, object_type, published_at) VALUES ($1,$2,'instagram','ig1','image',$3)`, [OBJ, acc, new Date('2026-12-02T10:00:00Z')]);
    const ins = (metric: string, slot: number, at: string, value: number) =>
      db.query(`INSERT INTO meas_obs (object_id, metric, dim_key, period, period_start, slot, fetched_at, value, availability, quality) VALUES ($1,$2,'','lifetime','1970-01-01',$3,$4,$5,'ok','exact')`, [OBJ, metric, slot, new Date(at), value]);
    await ins('views', 0, '2026-12-02T11:00:00Z', 10);
    await ins('views', 1, '2026-12-03T11:00:00Z', 30);
    await ins('reach', 0, '2026-12-02T11:00:00Z', 8);
  });
  afterAll(async () => { await db.close(); });

  it('writes daily rows, the overview reads them, and a rerun changes nothing', async () => {
    const r = await buildDaily(db, NOW);
    expect(r.objects).toBe(1);
    const rows = async () => (await db.query<any>(`SELECT metric, to_char(day,'YYYY-MM-DD') AS day, value::float AS value, basis FROM meas_obs_daily ORDER BY metric, day`)).rows;
    expect(await rows()).toEqual([
      { metric: 'reach', day: '2026-12-02', value: 8, basis: 'snapshot_last' },
      { metric: 'views', day: '2026-12-02', value: 10, basis: 'snapshot_diff' },
      { metric: 'views', day: '2026-12-03', value: 20, basis: 'snapshot_diff' },
    ]);
    await buildDaily(db, NOW);
    expect((await rows()).length).toBe(3);
  });

  it('a new read changes the last days and adds the new day', async () => {
    await db.query(`INSERT INTO meas_obs (object_id, metric, dim_key, period, period_start, slot, fetched_at, value, availability, quality) VALUES ($1,'views','','lifetime','1970-01-01',2,$2,45,'ok','exact')`, [OBJ, new Date('2026-12-04T10:00:00Z')]);
    await handleCollector({ action: 'daily' }, { db, fetch: fetch, token: undefined, version: 'v23.0', now: () => NOW });
    const v = (await db.query<any>(`SELECT to_char(day,'YYYY-MM-DD') AS day, value::float AS value FROM meas_obs_daily WHERE metric = 'views' ORDER BY day`)).rows;
    expect(v).toEqual([{ day: '2026-12-02', value: 10 }, { day: '2026-12-03', value: 20 }, { day: '2026-12-04', value: 15 }]);
  });

  it('rejects a bad days value', async () => {
    await expect(handleCollector({ action: 'daily', days: 0 }, { db, fetch, token: undefined, version: 'v23.0' })).rejects.toThrow('days');
  });
});
