import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const OLD = ['campaigns', 'campaign_assets', 'campaign_reels', 'campaign_approvals', 'campaign_events', 'campaign_schedules', 'campaign_posts', 'campaign_post_assets', 'campaign_post_reels', 'campaign_post_schedules'];
const NEW = ['objectives', 'objective_kpis', 'media_items', 'media_item_assets', 'media_item_reels', 'media_item_schedules', 'media_item_events'];

describe('migration 008 (the contract step)', () => {
  const dir = join(__dirname, '../src/db/migrations');
  const run = async (pg: PGlite) => {
    for (const f of readdirSync(dir).sort()) await pg.exec(readFileSync(join(dir, f), 'utf8').replace(/CREATE INDEX ASYNC/g, 'CREATE INDEX'));
  };
  const tables = async (pg: PGlite) => (await pg.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)).rows.map((r) => r.table_name);

  it('drops the ten old tables, keeps the new ones, and is safe to run twice', async () => {
    const pg = new PGlite();
    await run(pg);
    await run(pg); // every statement is IF NOT EXISTS / IF EXISTS
    const t = await tables(pg);
    for (const o of OLD) expect(t).not.toContain(o);
    for (const n of NEW) expect(t).toContain(n);
    await pg.close();
  });

  it('is one drop per statement and touches nothing else', () => {
    const sql = readFileSync(join(dir, '008_drop_legacy_campaigns.sql'), 'utf8').replace(/--.*$/gm, '');
    const stmts = sql.split(';').map((s) => s.trim()).filter(Boolean);
    expect(stmts).toHaveLength(OLD.length);
    expect(stmts.map((s) => s.replace(/^DROP TABLE IF EXISTS /, '')).sort()).toEqual([...OLD].sort());
  });
});
