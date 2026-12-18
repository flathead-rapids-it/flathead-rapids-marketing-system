// Preview and apply as slices: a call works for a time budget, answers { done }, and the browser calls again until done.
// Each row is its own unit: a row that fails is recorded on the row and the others go on (per-row errors are never fatal).
// Apply runs one row per transaction. A stopped apply carries on with the rows that have no result yet.
import crypto from 'node:crypto';
import { writeAudit } from '../audit.js';
import { CSV_LIMITS, parseCsv } from '../csv.js';
import type { Queryable, Store } from '../db.js';
import { badRequest, HttpError, unprocessable } from '../errors.js';
import { today } from '../clock.js';
import { inTransaction } from '../tx.js';
import { detectKind, parseGotSport, type PersonRow, type TeamRow } from './parse.js';
import { CHANGE_KEYS, INFO_KEYS, isRowFailure, processPerson, processTeam, type Ctx, type RowResult } from './process.js';

export const LEASE_SECONDS = 60;
const BATCH = 25;

export const gsActor = (runId: string) => `gotsport:${runId}`;

async function processRow(ctx: Ctx, data: any): Promise<RowResult> {
  if (ctx.run.kind === 'teams') return processTeam(ctx, data as TeamRow);
  return processPerson(ctx, data as PersonRow, ctx.run.kind === 'players' ? 'player' : 'coach');
}

/** Totals of every row's counts, plus the row outcomes. `field` is 'preview' or 'result'. */
export async function sumCounts(q: Queryable, runId: string, field: 'preview' | 'result'): Promise<Record<string, number>> {
  const { rows } = await q.query(`SELECT ${field} AS r, jsonb_array_length(warnings) AS w FROM gs_import_rows WHERE run_id = $1 AND ${field} IS NOT NULL`, [runId]);
  const tot: Record<string, number> = Object.fromEntries([...CHANGE_KEYS, ...INFO_KEYS].map((k) => [k, 0]));
  tot.rows_error = 0; tot.rows_done = 0; tot.warnings = 0;
  for (const x of rows) {
    tot.rows_done++;
    tot.warnings += Number(x.w) + (x.r.warnings?.length ?? 0);
    if (x.r.outcome === 'error') { tot.rows_error++; continue; }
    for (const [k, v] of Object.entries(x.r.counts ?? {})) tot[k] = (tot[k] ?? 0) + (v as number);
  }
  return tot;
}

export const changesIn = (counts: Record<string, number>): number => CHANGE_KEYS.reduce((n, k) => n + (counts[k] ?? 0), 0);

export async function takeLease(store: Store, id: string, from: string[], to: string, actor: string): Promise<any> {
  const { rows } = await store.query(
    `UPDATE gs_import_runs SET status = $2, lease_until = NOW() + ($3 || ' seconds')::interval, updated_at = NOW(), last_error = NULL,
            applied_by = CASE WHEN $2 = 'applying' THEN COALESCE(applied_by, $4) ELSE applied_by END
      WHERE id = $1 AND status = ANY($5::text[]) AND (lease_until IS NULL OR lease_until < NOW()) RETURNING *`,
    [id, to, String(LEASE_SECONDS), actor, from]);
  if (!rows[0]) throw new HttpError(409, 'IMPORT_BUSY', 'This import is running right now, or it is not in a state that allows this');
  return rows[0];
}

export async function previewSlice(store: Store, run: any, deadline: number): Promise<boolean> {
  const virtual = new Set<string>();
  const { rows: prior } = await store.query(`SELECT preview->'created' AS c FROM gs_import_rows WHERE run_id = $1 AND preview IS NOT NULL AND preview->'created' IS NOT NULL`, [run.id]);
  for (const r of prior) for (const k of r.c) virtual.add(k);
  const ctx: Ctx = { q: store, dry: true, actor: gsActor(run.id), day: today(), run, virtual };
  for (;;) {
    const { rows } = await store.query(`SELECT id, row_no, data FROM gs_import_rows WHERE run_id = $1 AND preview IS NULL ORDER BY row_no LIMIT $2`, [run.id, BATCH]);
    if (!rows.length) return true;
    for (const r of rows) {
      let out: any;
      try {
        const res = await processRow(ctx, r.data);
        for (const k of res.created) virtual.add(k);
        out = { outcome: res.outcome, counts: res.counts, warnings: res.warnings, created: res.created };
      } catch (e) {
        out = { outcome: 'error', counts: {}, warnings: [], error: isRowFailure(e) };
      }
      await store.query(`UPDATE gs_import_rows SET preview = $2 WHERE id = $1`, [r.id, JSON.stringify(out)]);
    }
    if (Date.now() > deadline) return false;
  }
}

export async function applySlice(store: Store, run: any, deadline: number): Promise<boolean> {
  const day = today();
  for (;;) {
    const { rows } = await store.query(
      `SELECT id, row_no, data FROM gs_import_rows WHERE run_id = $1 AND result IS NULL AND (preview->>'outcome') <> 'error' ORDER BY row_no LIMIT $2`, [run.id, BATCH]);
    if (!rows.length) return true;
    for (const r of rows) {
      try {
        await inTransaction(store, async (q) => {
          const ctx: Ctx = { q, dry: false, actor: gsActor(run.id), day, run, virtual: new Set() };
          const res = await processRow(ctx, r.data);
          await q.query(`UPDATE gs_import_rows SET result = $2, person_id = $3 WHERE id = $1`, [r.id, JSON.stringify({ outcome: res.outcome, counts: res.counts, warnings: res.warnings }), res.person_id ?? null]);
        });
      } catch (e) {
        await store.query(`UPDATE gs_import_rows SET result = $2 WHERE id = $1`, [r.id, JSON.stringify({ outcome: 'error', counts: {}, warnings: [], error: isRowFailure(e) })]);
      }
    }
    if (Date.now() > deadline) return false;
  }
}

export const hashOf = (counts: Record<string, number>, fileSha: string): string => crypto.createHash('sha256').update(JSON.stringify(counts) + fileSha).digest('hex');

const SAVE_CHUNK = 100;

/** Reads the file, stores the run and one row per person or team. Nothing else is written. Returns the run id. */
export const NO_SEASON = '00000000-0000-0000-0000-000000000000';

/** `seasonId` null = file every team in the season read from its name (season-infer.ts). A season id = file everything there (override). */
export async function createRun(store: Store, text: string, seasonId: string | null, filename: string | null, actor: string, term: 'spring' | 'fall' | null = null): Promise<string> {
  if (seasonId && !(await store.query(`SELECT id FROM seasons WHERE id = $1`, [seasonId])).rows[0]) throw unprocessable('UNKNOWN_SEASON', 'season_id is not a season');
  const file = parseCsv(text, { ...CSV_LIMITS, maxCols: 120 }); // the players export has 66 columns
  const kind = detectKind(file.header);
  if (!kind) throw badRequest('This is not a GotSport players, coaches or teams export. The header row does not match any of them.', 'UNKNOWN_FILE');
  if (!file.rows.length) throw badRequest('The file has a header row and no data', 'NO_ROWS');
  const parsed = parseGotSport(kind, file.header, file.rows.map((r) => ({ line: r.line, cells: r.cells })));
  const sha = crypto.createHash('sha256').update(text).digest('hex');
  // term: the optional fallback for teams whose name has no Spring or Fall (season-infer.ts). Only used when seasons are inferred.
  const mode = seasonId ? 'one' : term ? `infer:${term}` : 'infer';
  const runSeason = seasonId ?? NO_SEASON;
  const prior = (await store.query(`SELECT id FROM gs_import_runs WHERE file_sha256 = $1 AND season_id = $2 AND status = 'applied' ORDER BY uploaded_at DESC LIMIT 1`, [sha, runSeason])).rows[0]?.id ?? null;
  const id = await inTransaction(store, async (q) => {
    const { rows } = await q.query(
      `INSERT INTO gs_import_runs (kind, filename, file_sha256, season_id, season_mode, row_count, file_notes, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [kind, filename, sha, runSeason, mode, parsed.rows.length, JSON.stringify({ ...parsed.notes, same_file_applied_in_run: prior }), actor]);
    await writeAudit(q, { entity: 'import', entity_id: rows[0].id, person_id: null, action: 'create', actor, changes: { kind: [null, kind], file_sha256: [null, sha], rows: [null, parsed.rows.length] } });
    return rows[0].id as string;
  });
  for (let i = 0; i < parsed.rows.length; i += SAVE_CHUNK) {
    await inTransaction(store, async (q) => {
      for (const r of parsed.rows.slice(i, i + SAVE_CHUNK)) {
        const bad = r.errors.length > 0 || !r.data;
        const verdict = bad ? JSON.stringify({ outcome: 'error', counts: {}, warnings: [] }) : null;
        await q.query(
          `INSERT INTO gs_import_rows (run_id, row_no, ref, label, data, errors, warnings, preview, result) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
          [id, r.row_no, r.ref || null, r.label.slice(0, 200), JSON.stringify(r.data ?? {}), JSON.stringify(r.errors), JSON.stringify(r.warnings), verdict]);
      }
    });
  }
  return id;
}
