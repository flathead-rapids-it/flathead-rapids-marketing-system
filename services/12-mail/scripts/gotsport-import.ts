// Runs a GotSport import from a terminal, as the database admin, with the same code as the portal screen.
// Prints COUNTS ONLY (no names, birth dates or contact details).
//
//   npm run gotsport:import -- --dsql <endpoint> --file <export.csv> --season <season id | infer> [--term spring|fall]        upload + preview, writes only the run tables
//   npm run gotsport:import -- --dsql <endpoint> --apply <run id> --confirm <preview hash>      apply the preview you read
//   npm run gotsport:import -- --dsql <endpoint> --tables                                         row counts of the tables the import touches
// Needs: migration 012 applied and your AWS sign-in. Import order: teams, then coaches, then players.
import fs from 'node:fs';
import { createPgStore } from '../src/lib/db';
import { retireEmptyLegacySeasons } from '../src/lib/gotsport/retire-seasons';
import { applySlice, createRun, hashOf, previewSlice, sumCounts } from '../src/lib/gotsport/run';

const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const endpoint = val('dsql');
if (!endpoint) { console.error('Usage: see the top of scripts/gotsport-import.ts'); process.exit(2); }
const store = createPgStore({ ...process.env, DSQL_ENDPOINT: endpoint, DSQL_USER: 'admin', DB_POOL_MAX: '2' });
const actor = `script:${process.env.USER ?? 'unknown'}`;
const TABLES = ['people', 'contact_points', 'person_contact_points', 'person_postal_addresses', 'person_relationships', 'player_recipients', 'seasons', 'teams', 'roster_memberships',
  'gs_import_runs', 'gs_import_rows', 'gs_person_ids', 'gs_team_versions', 'gs_dup_suggestions', 'people_audit_log', 'mail_suppressions', 'mail_sends'];

async function main() {
  if (args.includes('--tables')) {
    const out: Record<string, number> = {};
    for (const t of TABLES) out[t] = Number((await store.query(`SELECT COUNT(*)::int AS n FROM ${t}`)).rows[0].n);
    console.log(JSON.stringify(out));
    return;
  }
  const apply = val('apply');
  if (apply) {
    const run = (await store.query(`SELECT * FROM gs_import_runs WHERE id = $1`, [apply])).rows[0];
    if (!run) throw new Error('No such run');
    if (!['previewed', 'applying', 'failed'].includes(run.status)) throw new Error(`The run is ${run.status}`);
    if (run.status === 'previewed' && val('confirm') !== run.preview_hash) throw new Error('--confirm must be the preview hash printed by the preview step');
    await store.query(`UPDATE gs_import_runs SET status = 'applying', applied_by = COALESCE(applied_by, $2), updated_at = NOW() WHERE id = $1`, [apply, actor]);
    while (!(await applySlice(store, run, Date.now() + 20_000))) console.log('...still applying');
    const counts = await sumCounts(store, apply, 'result');
    await store.query(`UPDATE gs_import_runs SET status = 'applied', applied_counts = $2, applied_at = NOW(), updated_at = NOW() WHERE id = $1`, [apply, JSON.stringify(counts)]);
    const retired = run.kind === 'teams' ? (await retireEmptyLegacySeasons(store, actor)).length : 0;
    console.log(JSON.stringify({ run: apply, kind: run.kind, status: 'applied', seasons_retired: retired, applied_counts: counts, preview_counts: run.preview_counts }));
    return;
  }
  const file = val('file');
  const season = val('season');
  if (!file || !season) throw new Error('--file and --season are required (--season infer reads each team\'s season from its name)');
  const id = await createRun(store, fs.readFileSync(file, 'utf8'), season === 'infer' ? null : season, file.split('/').pop()!.replace(/[^\w .()-]/g, '_').slice(0, 120), actor, val('term') === 'spring' || val('term') === 'fall' ? (val('term') as 'spring' | 'fall') : null);
  await store.query(`UPDATE gs_import_runs SET status = 'previewing' WHERE id = $1`, [id]);
  const run = (await store.query(`SELECT * FROM gs_import_runs WHERE id = $1`, [id])).rows[0];
  while (!(await previewSlice(store, run, Date.now() + 20_000))) console.log('...still checking');
  const counts = await sumCounts(store, id, 'preview');
  const hash = hashOf(counts, run.file_sha256);
  await store.query(`UPDATE gs_import_runs SET status = 'previewed', preview_counts = $2, preview_hash = $3, previewed_at = NOW(), updated_at = NOW() WHERE id = $1`, [id, JSON.stringify(counts), hash]);
  console.log(JSON.stringify({ run: id, kind: run.kind, rows: run.row_count, preview_counts: counts, preview_hash: hash, file_notes: { lines: run.file_notes.lines, lines_joined: run.file_notes.lines_joined, unused_columns: run.file_notes.unused_columns?.length } }));
}

main().then(() => store.end(), (e) => { console.error(`failed: ${e?.code ?? ''} ${String(e?.message ?? e).slice(0, 200)}`); store.end().finally(() => process.exit(1)); });
