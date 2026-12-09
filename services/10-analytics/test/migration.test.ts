import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

let db: PGlite;
const OBJ = '3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e6f';

beforeAll(async () => {
  db = new PGlite();
  const dir = path.join(__dirname, '../src/db/migrations');
  for (const f of fs.readdirSync(dir).sort()) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8').replace(/INDEX\s+ASYNC/gi, 'INDEX');
    await db.exec(sql);
    await db.exec(sql); // each statement is safe to run twice
  }
});

afterAll(async () => { await db.close(); });

describe('migration 001', () => {
  it('writing the same schedule slot twice does not double count', async () => {
    const ins = `INSERT INTO meas_native_obs (object_id, native_name, dim_key, period, period_start, slot, fetched_at, value, availability)
      VALUES ($1, 'reach', '', 'lifetime', '1970-01-01', 1, $2, 5, 'ok') ON CONFLICT DO NOTHING`;
    await db.query(ins, [OBJ, '2026-12-04T10:00:00Z']);
    await db.query(ins, [OBJ, '2026-12-04T10:05:00Z']); // a rerun of the same tick, later clock
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM meas_native_obs');
    expect(rows[0].n).toBe(1);
  });

  it('migration 002: an import with the same source and ref counts once; manual rows never dedupe', async () => {
    const ins = `INSERT INTO signup_events (objective_id, source, quantity, occurred_on, external_ref) VALUES ($1, $2, 3, '2026-12-09', $3) ON CONFLICT DO NOTHING`;
    await db.query(ins, [OBJ, 'csv', 'row-1']);
    await db.query(ins, [OBJ, 'csv', 'row-1']);
    await db.query(ins, [OBJ, 'manual', null]);
    await db.query(ins, [OBJ, 'manual', null]);
    const { rows } = await db.query<{ source: string; n: number }>(`SELECT source, count(*)::int AS n FROM signup_events GROUP BY source ORDER BY source`);
    expect(rows).toEqual([{ source: 'csv', n: 1 }, { source: 'manual', n: 2 }]);
  });

  it('a different slot is a new snapshot', async () => {
    await db.query(
      `INSERT INTO meas_obs (object_id, metric, dim_key, period, period_start, slot, fetched_at, value, availability)
       VALUES ($1, 'reach', '', 'lifetime', '1970-01-01', $2, NOW(), 5, 'ok') ON CONFLICT DO NOTHING`,
      [OBJ, 1]
    );
    await db.query(
      `INSERT INTO meas_obs (object_id, metric, dim_key, period, period_start, slot, fetched_at, value, availability)
       VALUES ($1, 'reach', '', 'lifetime', '1970-01-01', $2, NOW(), 6, 'ok') ON CONFLICT DO NOTHING`,
      [OBJ, 2]
    );
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM meas_obs');
    expect(rows[0].n).toBe(2);
  });
});
