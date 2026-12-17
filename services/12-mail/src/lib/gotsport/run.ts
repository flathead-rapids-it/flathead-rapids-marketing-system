// Preview and apply as slices: a call works for a time budget, answers { done }, and the browser calls again until done.
// Each row is its own unit: a row that fails is recorded on the row and the others go on (per-row errors are never fatal).
// Apply runs one row per transaction. A stopped apply carries on with the rows that have no result yet.
import crypto from 'node:crypto';
import type { Queryable, Store } from '../db.js';
import { HttpError } from '../errors.js';
import { today } from '../clock.js';
import { inTransaction } from '../tx.js';
import type { PersonRow, TeamRow } from './parse.js';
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
