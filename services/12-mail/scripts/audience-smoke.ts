// Runs the resolver SQL (src/lib/audience.ts) on a real Aurora DSQL cluster: the Joey Doe family (R1, R3, R4, R7) with
// clearly tagged rows, then removes them. Staging only. Needs the tables (npm run db:migrate) and `aws login`.
//
//   npm run db:smoke -- <cluster-endpoint> [region]
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { createDb } from '@frys/db';
import { resolveAudience } from './../src/lib/audience';
import { noSuppressions } from './../src/lib/audience-suppression';

const [endpoint, region] = process.argv.slice(2);
if (!endpoint) { console.error('Usage: npm run db:smoke -- <cluster-endpoint> [region]'); process.exit(2); }
const db = createDb({ DSQL_ENDPOINT: endpoint, AWS_REGION: region ?? endpoint.match(/\.dsql(?:-[a-z0-9]+)?\.([a-z0-9-]+)\.on\.aws$/)?.[1] });
const tag = `smoke${Date.now()}`;
const created: [string, string][] = [];
const ins = async (table: string, cols: Record<string, unknown>) => {
  const row = { id: id(), ...cols };
  const keys = Object.keys(row);
  await db.query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  created.push([table, row.id]);
  return row.id;
};

async function main() {
  const season = await ins('seasons', { name: tag, starts_on: '2020-01-01', ends_on: '2099-12-31' });
  const team = await ins('teams', { season_id: season, name: tag, age_group: 'U12' });
  const joey = await ins('people', { first_name: 'Joey', last_name: 'Doe', is_player: true, birth_year: 2014 });
  await ins('roster_memberships', { season_id: season, team_id: team, person_id: joey, role: 'player', started_on: '2020-01-01' });
  const shared = await ins('contact_points', { channel: 'email', address: `${tag}.family@example.test`, address_norm: `${tag}.family@example.test` });
  for (const [first, last] of [['John', 'Doe'], ['Jane', 'Roe']]) {
    const p = await ins('people', { first_name: first, last_name: last });
    const pcp = await ins('person_contact_points', { person_id: p, contact_point_id: shared });
    const rel = await ins('person_relationships', { player_id: joey, contact_id: p, relation: 'parent', started_on: '2020-01-01' });
    await ins('player_recipients', { player_id: joey, person_contact_point_id: pcp, relationship_id: rel, started_on: '2020-01-01' });
  }
  const today = new Date().toISOString().slice(0, 10);
  const r = await resolveAudience(db, { deliver_to: 'both', rule: { team_id: team }, today }, { suppressions: noSuppressions });
  assert.equal(r.addresses.length, 1, 'two parents on one address make ONE row');
  assert.equal(r.addresses[0].first_name, null);
  assert.deepEqual(r.addresses[0].players.map((p) => p.first_name), ['Joey']);
  assert.equal(r.no_reachable_address.length, 0);
  console.log('✓ resolver SQL ran on DSQL: one row for the shared address, greeting empty, player Joey');
}

main()
  .catch((e) => { console.error('✗', e); process.exitCode = 1; })
  .finally(async () => {
    for (const [table, rid] of created.reverse()) await db.query(`DELETE FROM ${table} WHERE id = $1`, [rid]).catch(() => {});
    await db.end?.();
  });
