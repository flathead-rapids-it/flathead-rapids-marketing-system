// GotSport CSV import: players, coaches and teams files exported from GotSport.
// Flow: POST /gotsport/imports?season_id=&filename= (the file, text/csv)  -> POST /gotsport/imports/:id/preview (repeat until done)
//       -> GET /gotsport/imports/:id (counts, problems) -> POST /gotsport/imports/:id/apply { preview_hash } (repeat until done)
// Upload and preview write only to the import's own tables. Apply is additive: nothing is overwritten, ended or deleted.
// Apply the files in this order: teams, coaches, players. Run the same file again and nothing changes.
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { writeAudit } from '../lib/audit.js';
import { CSV_LIMITS } from '../lib/csv.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { applySlice, changesIn, createRun, hashOf, previewSlice, sumCounts, takeLease } from '../lib/gotsport/run.js';
import { bodyObject, int, oneOf, onlyKeys } from '../lib/validate.js';

export const router = Router();

const RUN_COLS = `id, kind, filename, file_sha256, season_id, status, row_count, file_notes, preview_counts, preview_hash, applied_counts, last_error,
  uploaded_by, uploaded_at, previewed_at, applied_by, applied_at, updated_at`;
const DEFAULT_BUDGET_MS = 20_000;
const MAX_BUDGET_MS = 25_000;
const budgetOf = (v: unknown) => int(v, 'time_budget_ms', 1, MAX_BUDGET_MS) ?? Math.min(Number(process.env.MAIL_IMPORT_BUDGET_MS) || DEFAULT_BUDGET_MS, MAX_BUDGET_MS);

const csvBody = (req: Request, res: Response, next: NextFunction) =>
  express.text({ type: ['text/*', 'application/csv'], limit: CSV_LIMITS.maxBytes })(req, res, (err?: any) => {
    if (err?.type === 'entity.too.large') return next(new HttpError(413, 'FILE_TOO_LARGE', `The file is larger than ${CSV_LIMITS.maxBytes / 1048576} MB`));
    next(err);
  });

async function getRun(id: string): Promise<any> {
  const { rows } = await getStore().query(`SELECT ${RUN_COLS} FROM gs_import_runs WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Import');
  return rows[0];
}

router.get('/gotsport/imports', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 50, 200);
  const { rows } = await getStore().query(`SELECT ${RUN_COLS} FROM gs_import_runs ORDER BY uploaded_at DESC, id LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.post('/gotsport/imports', staff(), csvBody, h(async (req, res) => {
  if (typeof req.body !== 'string' || !req.body.trim()) throw badRequest('Send the file as the request body with Content-Type: text/csv', 'NO_FILE');
  const seasonId = uuid(req.query.season_id, 'season_id');
  const store = getStore();
  const filename = typeof req.query.filename === 'string' ? req.query.filename.replace(/[^\w .()-]/g, '_').slice(0, 120) : null;
  const id = await createRun(store, req.body, seasonId, filename, actorOf(req));
  res.status(201).json({ data: await getRun(id) });
}));

router.get('/gotsport/imports/:id', staff(), h(async (req, res) => {
  const run = await getRun(uuid(req.params.id, 'id'));
  const store = getStore();
  const { limit, offset } = paging(req, 100, 500);
  const field = run.status === 'applied' || run.status === 'applying' ? 'result' : 'preview';
  const live = await sumCounts(store, run.id, field);
  const { rows: problems } = await store.query(
    `SELECT row_no, ref, label, errors, warnings, ${field}->>'outcome' AS outcome, ${field}->>'error' AS error, ${field}->'warnings' AS run_warnings
       FROM gs_import_rows WHERE run_id = $1 AND (jsonb_array_length(errors) > 0 OR ${field}->>'outcome' IN ('held', 'error') OR jsonb_array_length(warnings) > 0 OR jsonb_array_length(COALESCE(${field}->'warnings', '[]'::jsonb)) > 0)
      ORDER BY row_no LIMIT $2 OFFSET $3`, [run.id, limit, offset]);
  const { rows: tot } = await store.query(`SELECT COUNT(*)::int AS n FROM gs_import_rows WHERE run_id = $1 AND ${field} IS NOT NULL`, [run.id]);
  res.json({
    data: {
      ...run, counts_from: field, counts: live, rows_processed: tot[0].n,
      changes_total: changesIn(live),
      matches_preview: run.status === 'applied' && run.preview_counts ? Object.keys(live).every((k) => (run.preview_counts[k] ?? 0) === (live[k] ?? 0) || !['people_new', 'people_filled', 'teams_new', 'relationships_added', 'roster_added', 'contact_emails_added', 'contact_phones_added', 'postal_added', 'coach_links_added'].includes(k)) : null,
      problems: problems.map((p) => ({ row_no: p.row_no, ref: p.ref, label: p.label, outcome: p.outcome, error: p.error, issues: [...p.errors, ...p.warnings, ...(p.run_warnings ?? [])] })),
      limit, offset,
    },
  });
}));

// POST /gotsport/imports/:id/preview { time_budget_ms?, restart? }  Changes nothing. Repeat until done.
router.post('/gotsport/imports/:id/preview', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['time_budget_ms', 'restart']);
  const store = getStore();
  const run0 = await getRun(id);
  if (!['uploaded', 'previewing', 'previewed', 'failed'].includes(run0.status)) throw conflict('IMPORT_NOT_OPEN', `The import is ${run0.status}`);
  if (b.restart === true) await store.query(`UPDATE gs_import_rows SET preview = NULL WHERE run_id = $1 AND (preview->>'outcome' IS DISTINCT FROM 'error' OR jsonb_array_length(errors) = 0)`, [id]);
  const run = await takeLease(store, id, ['uploaded', 'previewing', 'previewed', 'failed'], 'previewing', actorOf(req));
  try {
    const done = await previewSlice(store, run, Date.now() + budgetOf(b.time_budget_ms));
    if (!done) { await store.query(`UPDATE gs_import_runs SET lease_until = NULL, updated_at = NOW() WHERE id = $1`, [id]); return res.json({ data: { import_id: id, status: 'previewing', done: false } }); }
    const counts = await sumCounts(store, id, 'preview');
    await store.query(`UPDATE gs_import_runs SET status = 'previewed', lease_until = NULL, preview_counts = $2, preview_hash = $3, previewed_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [id, JSON.stringify(counts), hashOf(counts, run.file_sha256)]);
    res.json({ data: { import_id: id, status: 'previewed', done: true, counts, preview_hash: hashOf(counts, run.file_sha256) } });
  } catch (e: any) {
    await store.query(`UPDATE gs_import_runs SET status = 'failed', lease_until = NULL, last_error = $2, updated_at = NOW() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => {});
    throw e;
  }
}));

// POST /gotsport/imports/:id/apply { preview_hash, time_budget_ms? }  Repeat (no body needed) until done.
router.post('/gotsport/imports/:id/apply', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['preview_hash', 'time_budget_ms']);
  const store = getStore();
  const run0 = await getRun(id);
  if (!['previewed', 'applying', 'failed'].includes(run0.status)) throw conflict('IMPORT_NOT_OPEN', `The import is ${run0.status}. Preview it first.`);
  if (run0.status === 'previewed') {
    if (typeof b.preview_hash !== 'string') throw badRequest('preview_hash is required: send the preview_hash of the preview you looked at');
    if (b.preview_hash !== run0.preview_hash) throw conflict('PREVIEW_CHANGED', 'The preview was run again since you looked at it. Look at the counts again.');
  }
  const run = await takeLease(store, id, ['previewed', 'applying', 'failed'], 'applying', actorOf(req));
  try {
    const done = await applySlice(store, run, Date.now() + budgetOf(b.time_budget_ms));
    if (!done) { await store.query(`UPDATE gs_import_runs SET lease_until = NULL, updated_at = NOW() WHERE id = $1`, [id]); return res.json({ data: { import_id: id, status: 'applying', done: false } }); }
    const counts = await sumCounts(store, id, 'result');
    await store.query(`UPDATE gs_import_runs SET status = 'applied', lease_until = NULL, applied_counts = $2, applied_at = NOW(), updated_at = NOW() WHERE id = $1`, [id, JSON.stringify(counts)]);
    await writeAudit(store, { entity: 'import', entity_id: id, person_id: null, action: 'update', actor: actorOf(req), changes: { status: ['previewed', 'applied'], counts: [null, counts] } });
    res.json({ data: { import_id: id, status: 'applied', done: true, applied_counts: counts, preview_counts: run.preview_counts } });
  } catch (e: any) {
    await store.query(`UPDATE gs_import_runs SET status = 'failed', lease_until = NULL, last_error = $2, updated_at = NOW() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => {});
    throw e;
  }
}));

// GET /gotsport/suggestions?status=open : possible duplicates for a person to look at. The import never merges them.
router.get('/gotsport/suggestions', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 100, 500);
  const status = oneOf(req.query.status ?? 'open', 'status', ['open', 'dismissed', 'merged'] as const)!;
  const { rows } = await getStore().query(
    `SELECT s.id, s.reason, s.status, s.run_id, s.created_at, s.person_a, s.person_b,
            a.first_name AS a_first, a.last_name AS a_last, to_char(a.birth_date, 'YYYY-MM-DD') AS a_dob,
            b.first_name AS b_first, b.last_name AS b_last, to_char(b.birth_date, 'YYYY-MM-DD') AS b_dob
       FROM gs_dup_suggestions s LEFT JOIN people a ON a.id = s.person_a LEFT JOIN people b ON b.id = s.person_b
      WHERE s.status = $1 ORDER BY s.created_at, s.id LIMIT $2 OFFSET $3`, [status, limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.post('/gotsport/suggestions/:id/dismiss', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const { rows } = await getStore().query(`UPDATE gs_dup_suggestions SET status = 'dismissed', decided_by = $2, decided_at = NOW() WHERE id = $1 AND status = 'open' RETURNING id, status`, [id, actorOf(req)]);
  if (!rows[0]) throw notFound('Suggestion');
  res.json({ data: rows[0] });
}));
