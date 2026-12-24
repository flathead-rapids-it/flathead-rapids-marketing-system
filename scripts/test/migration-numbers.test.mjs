// Two checks CI runs on the migration files themselves:
//  1. In each service, every migration number is used once (two PRs that both took the next free number would collide).
//  2. The creative tables (migration 017 of the Asset Studio) keep one row per master, media version, slot and rule set.
//   node --test "scripts/test/*.test.mjs"

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, findMigrations } from '../lib/migrate.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('every migration number is used once per service, and every file is NNN_name.sql', () => {
  const seen = new Map();
  for (const m of findMigrations(root)) {
    const num = /^(\d{3})_[a-z0-9_]+\.sql$/.exec(m.file)?.[1];
    assert.ok(num, `${m.service}/${m.file}: name must look like 017_what_it_does.sql`);
    const key = `${m.service}/${num}`;
    assert.ok(!seen.has(key), `${key} is used twice: ${seen.get(key)} and ${m.file}. Take the next free number.`);
    seen.set(key, m.file);
  }
});

describe('creative tables', () => {
  let pg;
  beforeEach(async () => {
    pg = new PGlite();
    await applyMigrations({ run: (sql) => pg.exec(sql), query: (sql, params) => pg.query(sql, params) }, findMigrations(root));
  });
  const M = '6f1a2b3c-0000-4000-8000-000000000001';
  const row = (hash, mv = 1, slot = 'meta.ig_reels.video') =>
    pg.query(
      `INSERT INTO creative_variants (id, master_id, media_version, copy_version, slot_id, spec_version, spec_hash) VALUES (gen_random_uuid(), $1, $2, 1, $3, '1.0.0', $4)`,
      [M, mv, slot, hash]
    );

  test('the same master, media version, slot and rule set is one row', async () => {
    await row('aaaa');
    await assert.rejects(() => row('aaaa'), /duplicate|unique/i);
  });

  test('a changed rule set (spec_hash) or new pixels (media_version) is a new row', async () => {
    await row('aaaa');
    await row('bbbb');
    await row('aaaa', 2);
    assert.equal((await pg.query('SELECT count(*)::int AS n FROM creative_variants')).rows[0].n, 3);
  });

  test('a new master starts with consent unknown, not clear', async () => {
    await pg.query(`INSERT INTO creative_masters (id, name, kind, source, created_by) VALUES ($1, 'x', 'image', '{}'::jsonb, 'u')`, [M]);
    const r = (await pg.query('SELECT consent_state, media_version, copy_version FROM creative_masters')).rows[0];
    assert.deepEqual(r, { consent_state: 'unknown', media_version: 1, copy_version: 1 });
  });
});
