import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillKeys, backfillTags, checkAssetTags, normalizeName } from '../lib/backfill-asset-tags.mjs';

const id = (n) => `0000000${n}-0000-0000-0000-000000000000`;

// Fake tables: 5 photos. Photo 3 has no tags, photo 5 already has its link.
const mkDb = () => {
  const assets = [
    { id: id(1), tags: ['Person', 'raft'], rating: null, name_sort: null, original_name: 'A.JPG' },
    { id: id(2), tags: ['raft'], rating: null, name_sort: null, original_name: 'b.jpg' },
    { id: id(3), tags: [], rating: 0, name_sort: 'c', original_name: 'c' },
    { id: id(4), tags: ['  Person  ', 'x'.repeat(80)], rating: null, name_sort: 'd', original_name: 'D' },
    { id: id(5), tags: ['raft'], rating: 0, name_sort: 'e', original_name: 'e' },
  ];
  const tags = [];
  const links = [{ asset_id: id(5), tag_id: 'T-raft', name: 'raft' }];
  tags.push({ id: 'T-raft', name: 'raft' });
  const writes = [];
  return {
    assets, tags, links, writes,
    query: async (sql, p = []) => {
      if (sql.startsWith('SELECT id, tags FROM media_assets')) return { rows: assets.filter((a) => a.id > p[0]).slice(0, p[1]) };
      if (sql.startsWith('SELECT id, name FROM tags')) return { rows: tags.filter((t) => p.includes(t.name)) };
      if (sql.startsWith('SELECT asset_id, tag_id FROM asset_tags')) return { rows: links.filter((l) => p.includes(l.asset_id)) };
      if (sql.startsWith('SELECT a.asset_id, t.name')) return { rows: links.filter((l) => p.includes(l.asset_id)) };
      if (sql.startsWith('INSERT INTO tags')) {
        writes.push(['tags', p.length / 2]);
        for (let i = 0; i < p.length; i += 2) if (!tags.some((t) => t.name === p[i])) tags.push({ id: `T-${p[i]}`, name: p[i] });
        return { rows: [] };
      }
      if (sql.startsWith('INSERT INTO asset_tags')) {
        writes.push(['links', p.length / 2]);
        for (let i = 0; i < p.length; i += 2) if (!links.some((l) => l.asset_id === p[i] && l.tag_id === p[i + 1])) links.push({ asset_id: p[i], tag_id: p[i + 1], name: tags.find((t) => t.id === p[i + 1]).name });
        return { rows: [] };
      }
      if (sql.startsWith('SELECT id FROM media_assets WHERE (rating IS NULL')) return { rows: assets.filter((a) => (a.rating === null || a.name_sort === null) && a.id > p[0]).slice(0, p[1]) };
      if (sql.startsWith('UPDATE media_assets SET rating')) {
        for (const a of assets) if (p.includes(a.id)) { a.rating ??= 0; a.name_sort ??= a.original_name.toLowerCase(); }
        return { rowCount: p.length };
      }
      if (sql.startsWith('SELECT COUNT(*) FILTER')) return { rows: [{ r: String(assets.filter((a) => a.rating === null).length), n: String(assets.filter((a) => a.name_sort === null).length) }] };
      throw new Error(`unhandled: ${sql.slice(0, 60)}`);
    },
  };
};

test('normalizeName matches the service: trim, single spaces, lowercase, 60 characters', () => {
  assert.equal(normalizeName('  Spring   2026 '), 'spring 2026');
  assert.equal(normalizeName('x'.repeat(61)), null);
  assert.equal(normalizeName(''), null);
  assert.equal(normalizeName(5), null);
});

test('tags: dry run counts and writes nothing', async () => {
  const db = mkDb();
  const r = await backfillTags({ db, batchSize: 2 });
  assert.deepEqual(r, { assets: 5, tags_created: 1, links_created: 4 }); // person, (raft exists); links: 1:person,raft 2:raft 4:person
  assert.deepEqual(db.writes, []);
});

test('tags: apply creates tags and links, skips the link that exists, and a second run does nothing', async () => {
  const db = mkDb();
  const r = await backfillTags({ db, batchSize: 2, apply: true });
  assert.equal(r.assets, 5);
  assert.deepEqual(db.tags.map((t) => t.name).sort(), ['person', 'raft']);
  assert.equal(db.links.length, 5);
  assert.ok(db.links.every((l) => l.tag_id.startsWith('T-')));
  const again = await backfillTags({ db, batchSize: 2, apply: true });
  assert.equal(again.links_created, 0);
  assert.equal(again.tags_created, 0);
});

test('keys: dry run counts, apply sets rating 0 and name_sort', async () => {
  const db = mkDb();
  assert.deepEqual(await backfillKeys({ db, batchSize: 2 }), { found: 3, updated: 0 });
  assert.equal(db.assets[0].rating, null);
  assert.deepEqual(await backfillKeys({ db, batchSize: 2, apply: true }), { found: 3, updated: 3 });
  assert.deepEqual(db.assets.map((a) => [a.rating, a.name_sort]).slice(0, 2), [[0, 'a.jpg'], [0, 'b.jpg']]);
});

test('check: finds drift in both directions and NULL sort keys, and writes nothing', async () => {
  const db = mkDb();
  const before = await checkAssetTags({ db });
  assert.equal(before.assets, 5);
  assert.equal(before.mismatched_assets, 3); // photos 1, 2 and 4 have JSON tags with no links
  assert.equal(before.sorts_ready, false);
  assert.equal(before.null_rating, 3);
  assert.deepEqual(db.writes, []);
  await backfillTags({ db, apply: true });
  await backfillKeys({ db, apply: true });
  const after = await checkAssetTags({ db });
  assert.equal(after.mismatched_assets, 0);
  assert.equal(after.sorts_ready, true);
});

test('batch size above 1000 rows is refused', async () => {
  await assert.rejects(backfillTags({ db: mkDb(), batchSize: 1001 }), /batchSize/);
  await assert.rejects(backfillKeys({ db: mkDb(), batchSize: 1001 }), /batchSize/);
});
