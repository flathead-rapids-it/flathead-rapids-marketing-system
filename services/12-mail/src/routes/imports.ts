// CSV import of people, their addresses, who is related to whom, and who gets mail about which player (data model v3, section 9).
// Flow: POST /imports (the file) -> GET /imports/:id/preview -> POST /imports/:id/resolve (possible duplicates)
//       -> POST /imports/:id/apply (repeat until done) -> GET /imports/:id/changes, POST /imports/:id/undo.
// Preview and upload write only to the import's own tables, never to people, addresses or links.
import crypto from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { actorOf, staff } from '../lib/auth.js';
import { now, today } from '../lib/clock.js';
import { CSV_LIMITS, parseCsv, toCsv } from '../lib/csv.js';
import { getStore } from '../lib/db.js';
import { badRequest, conflict, HttpError, notFound, unprocessable } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { applySlice, computePlan, countsOf, loadRows, takeLease, undoSlice } from '../lib/imports/apply.js';
import { loadLookup, planImport, type Decision, type Plan } from '../lib/imports/plan.js';
import { checkHeader, readRow } from '../lib/imports/rows.js';
import { inTransaction } from '../lib/tx.js';
import { bodyObject, int, oneOf, onlyKeys } from '../lib/validate.js';

export const router = Router();

const IMPORT_COLS = `id, filename, file_sha256, status, row_count, file_notes, planned_counts, applied_counts, last_error, uploaded_by, uploaded_at, applied_by, applied_at, undone_at, updated_at`;
const SAVE_CHUNK = 200;
const DEFAULT_BUDGET_MS = 20_000; // one request stays far below the 29 s API limit
const MAX_BUDGET_MS = 25_000;

/** The file arrives as the request body (Content-Type text/csv). Too large: 413 with our own code. */
const csvBody = (req: Request, res: Response, next: NextFunction) =>
  express.text({ type: ['text/*', 'application/csv'], limit: CSV_LIMITS.maxBytes })(req, res, (err?: any) => {
    if (err?.type === 'entity.too.large') return next(new HttpError(413, 'FILE_TOO_LARGE', `The file is larger than ${CSV_LIMITS.maxBytes / 1048576} MB`));
    next(err);
  });

async function getImport(id: string): Promise<any> {
  const { rows } = await getStore().query(`SELECT ${IMPORT_COLS} FROM mail_imports WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Import');
  return rows[0];
}

router.get('/imports', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 50, 200);
  const { rows } = await getStore().query(`SELECT ${IMPORT_COLS} FROM mail_imports ORDER BY uploaded_at DESC, id LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.get('/imports/:id', staff(), h(async (req, res) => {
  res.json({ data: await getImport(uuid(req.params.id, 'id')) });
}));

// POST /imports?filename=roster.csv   Content-Type: text/csv   (the file is the body)
router.post('/imports', staff(), csvBody, h(async (req, res) => {
  if (typeof req.body !== 'string' || !req.body.trim()) throw badRequest('Send the file as the request body with Content-Type: text/csv', 'NO_FILE');
  const filename = typeof req.query.filename === 'string' ? req.query.filename.replace(/[^\w .()-]/g, '_').slice(0, 120) : null;
  const file = parseCsv(req.body);
  if (!file.rows.length) throw badRequest('The file has a header row and no people', 'NO_ROWS');
  const { unknown } = checkHeader(file.header);
  const actor = actorOf(req);
  const year = now().getUTCFullYear();

  const read = file.rows.map((r, i) => ({ r, out: readRow(file.header, r.cells, i + 1, r.line, year) }));
  const sha = crypto.createHash('sha256').update(req.body).digest('hex');
  const notes = unknown.length ? { unknown_columns: unknown } : {};
  const store = getStore();
  const created = await inTransaction(store, async (q) => {
    const { rows } = await q.query(
      `INSERT INTO mail_imports (filename, file_sha256, status, row_count, file_notes, uploaded_by) VALUES ($1, $2, 'uploading', $3, $4, $5) RETURNING id`,
      [filename, sha, read.length, JSON.stringify(notes), actor]
    );
    return rows[0].id as string;
  });
  for (let i = 0; i < read.length; i += SAVE_CHUNK) {
    await inTransaction(store, async (q) => {
      for (const [j, { r, out }] of read.slice(i, i + SAVE_CHUNK).entries()) {
        const data = out.row ?? { line: r.line, ref: out.ref, name: out.name };
        await q.query(`INSERT INTO mail_import_rows (import_id, row_no, data, issues) VALUES ($1, $2, $3, $4)`,
          [created, i + j + 1, JSON.stringify(data), JSON.stringify({ errors: out.errors, warnings: out.warnings })]);
      }
    });
  }
  await store.query(`UPDATE mail_imports SET status = 'previewed', updated_at = NOW() WHERE id = $1`, [created]);
  const imp = await getImport(created);
  const plan = await computePlan(store, created);
  res.status(201).json({ data: imp, preview: previewBody(imp, plan, req, true) });
}));

function previewBody(imp: any, plan: Plan, req: Request, summaryOnly = false) {
  const all = req.query.all === 'true';
  const { limit, offset } = paging(req, 100, 500);
  const interesting = plan.rows.filter((r) => all || r.status !== 'ok' || r.warnings.length);
  const blockers: string[] = [];
  if (plan.counts.rows_possible_duplicate) blockers.push(`${plan.counts.rows_possible_duplicate} possible duplicates must be resolved`);
  if (plan.counts.rows_blocked) blockers.push(`${plan.counts.rows_blocked} rows wait for a possible duplicate`);
  if (plan.counts.rows_error) blockers.push(`${plan.counts.rows_error} rows have errors: fix the file, or apply with skip_error_rows`);
  return {
    import_id: imp.id,
    status: imp.status,
    plan_hash: plan.plan_hash,
    counts: plan.counts,
    can_apply: imp.status === 'previewed' && !plan.counts.rows_possible_duplicate && !plan.counts.rows_blocked,
    blockers,
    file_notes: imp.file_notes,
    // Not wired yet. suppressed_addresses is 0 until the suppression table exists (M5); roster until M2b.
    not_checked: ['suppressed addresses (arrives with M5)', 'roster column (arrives with M2b)'],
    players_without_address: plan.players_without_address.slice(0, 200),
    possible_duplicates: plan.rows.filter((r) => r.status === 'duplicate').slice(0, 200).map((r) => ({ row_no: r.row_no, ref: r.ref, name: r.name, candidates: r.candidates })),
    rows: summaryOnly ? interesting.slice(0, 20) : interesting.slice(offset, offset + limit),
    rows_with_issues: interesting.length,
    limit, offset,
  };
}

// GET /imports/:id/preview?all=true&limit&offset   Changes nothing.
router.get('/imports/:id/preview', staff(), h(async (req, res) => {
  const imp = await getImport(uuid(req.params.id, 'id'));
  const plan = await computePlan(getStore(), imp.id);
  res.json({ data: previewBody(imp, plan, req) });
}));

// POST /imports/:id/resolve { decisions: [{ row_no, action: 'new' } | { row_no, action: 'merge', person_id } | { row_no, action: 'merge', merge_row } | { row_no, action: 'clear' }] }
router.post('/imports/:id/resolve', staff(), h(async (req, res) => {
  const imp = await getImport(uuid(req.params.id, 'id'));
  if (imp.status !== 'previewed') throw conflict('IMPORT_NOT_OPEN', `The import is ${imp.status}`);
  const b = bodyObject(req.body);
  onlyKeys(b, ['decisions']);
  if (!Array.isArray(b.decisions) || !b.decisions.length || b.decisions.length > 500) throw badRequest('decisions is a list of 1 to 500 answers');
  const store = getStore();
  const wanted = new Map<number, Decision | null>();
  for (const x of b.decisions) {
    const d = bodyObject(x);
    onlyKeys(d, ['row_no', 'action', 'person_id', 'merge_row']);
    const rowNo = int(d.row_no, 'row_no', 1, 5000);
    if (rowNo === undefined) throw badRequest('row_no is required');
    const action = oneOf(d.action, 'action', ['new', 'merge', 'clear'] as const, { required: true })!;
    if (action === 'new') wanted.set(rowNo, { action: 'new' });
    else if (action === 'clear') wanted.set(rowNo, null);
    else if (d.person_id !== undefined && d.merge_row === undefined) wanted.set(rowNo, { action: 'merge', person_id: uuid(d.person_id, 'person_id') });
    else if (d.merge_row !== undefined && d.person_id === undefined) wanted.set(rowNo, { action: 'merge', merge_row: int(d.merge_row, 'merge_row', 1, 5000)! });
    else throw badRequest('merge needs exactly one of person_id or merge_row');
  }
  // Check each answer against the candidates the plan lists, with the answers for these rows taken out.
  const rows = await loadRows(store, imp.id);
  for (const r of rows) if (wanted.has(r.row_no)) r.decision = null;
  const plan = planImport(rows, await loadLookup(store, rows), today());
  const byNo = new Map(plan.rows.map((r) => [r.row_no, r]));
  for (const [rowNo, d] of wanted) {
    const row = byNo.get(rowNo);
    if (!row) throw unprocessable('UNKNOWN_ROW', `Row ${rowNo} is not in this import`);
    if (!d) continue;
    if (row.status !== 'duplicate') throw unprocessable('NOT_A_DUPLICATE', `Row ${rowNo} is not a possible duplicate (it is ${row.status})`);
    if (d.action === 'merge' && d.person_id && !row.candidates.some((c) => c.person_id === d.person_id)) throw unprocessable('NOT_A_CANDIDATE', `Row ${rowNo}: that person is not one of its candidates`);
    if (d.action === 'merge' && d.merge_row !== undefined && !row.candidates.some((c) => c.row_no === d.merge_row)) throw unprocessable('NOT_A_CANDIDATE', `Row ${rowNo}: row ${d.merge_row} is not one of its candidates`);
  }
  await inTransaction(store, async (q) => {
    for (const [rowNo, d] of wanted) {
      await q.query(`UPDATE mail_import_rows SET decision = $3 WHERE import_id = $1 AND row_no = $2`, [imp.id, rowNo, d ? JSON.stringify(d) : null]);
    }
    await q.query(`UPDATE mail_imports SET updated_at = NOW() WHERE id = $1`, [imp.id]);
  });
  const fresh = await computePlan(store, imp.id);
  res.json({ data: previewBody(imp, fresh, req) });
}));

// POST /imports/:id/apply { plan_hash, skip_error_rows?, time_budget_ms? }
// Works for at most ~20 s and answers { done }. When done is false, call again (no body needed): it carries on.
router.post('/imports/:id/apply', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['plan_hash', 'skip_error_rows', 'time_budget_ms']);
  const budget = int(b.time_budget_ms, 'time_budget_ms', 1, MAX_BUDGET_MS) ?? Math.min(Number(process.env.MAIL_IMPORT_BUDGET_MS) || DEFAULT_BUDGET_MS, MAX_BUDGET_MS);
  const store = getStore();
  const imp = await getImport(id);
  if (!['previewed', 'applying', 'failed'].includes(imp.status)) throw conflict('IMPORT_NOT_OPEN', `The import is ${imp.status}`);
  const first = imp.status === 'previewed';
  if (first) {
    if (typeof b.plan_hash !== 'string') throw badRequest('plan_hash is required: send the plan_hash from the preview you looked at');
    const plan = await computePlan(store, id);
    if (plan.counts.rows_possible_duplicate || plan.counts.rows_blocked) throw conflict('UNRESOLVED_DUPLICATES', 'Resolve every possible duplicate first');
    if (plan.plan_hash !== b.plan_hash) throw conflict('PLAN_CHANGED', 'The data changed since the preview. Look at the preview again.');
    if (plan.counts.rows_error && b.skip_error_rows !== true) throw conflict('HAS_ERRORS', `${plan.counts.rows_error} rows have errors. Fix the file, or send skip_error_rows: true to apply the other rows.`);
  }
  await takeLease(store, id, ['previewed', 'applying', 'failed'], 'applying', actorOf(req));
  const started = Date.now();
  try {
    const plan = await computePlan(store, id);
    if (first) await store.query(`UPDATE mail_imports SET planned_counts = $2 WHERE id = $1`, [id, JSON.stringify(countsOf(plan))]);
    const slice = await applySlice(store, id, plan, started + budget);
    await store.query(
      `UPDATE mail_imports SET status = $2, lease_until = NULL, updated_at = NOW(), applied_at = CASE WHEN $2 = 'applied' THEN NOW() ELSE applied_at END WHERE id = $1`,
      [id, slice.done ? 'applied' : 'applying']
    );
    const after = await getImport(id);
    res.json({
      data: {
        import_id: id, status: after.status, done: slice.done, this_call: slice.counts, applied_counts: after.applied_counts, planned_counts: after.planned_counts,
        matches_preview: slice.done ? COUNTS_EQUAL(after.planned_counts, after.applied_counts) : null,
      },
    });
  } catch (e: any) {
    await store.query(`UPDATE mail_imports SET status = 'failed', lease_until = NULL, last_error = $2, updated_at = NOW() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => {});
    throw e;
  }
}));

const COUNTS_EQUAL = (planned: Record<string, number> | null, applied: Record<string, number>): boolean =>
  !!planned && Object.entries(planned).every(([k, v]) => (applied[k] ?? 0) === v);

// GET /imports/:id/changes?entity=person  : what this import created or filled (the list undo walks)
router.get('/imports/:id/changes', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  await getImport(id);
  const { limit, offset } = paging(req, 100, 500);
  const params: unknown[] = [id];
  let where = 'import_id = $1';
  if (typeof req.query.entity === 'string') {
    const e = oneOf(req.query.entity, 'entity', ['person', 'person_fill', 'contact_point', 'person_contact_point', 'relationship', 'player_recipient'] as const)!;
    params.push(e); where += ` AND entity = $${params.length}`;
  }
  if (req.query.undone === 'false') where += ' AND undone_at IS NULL';
  params.push(limit, offset);
  const { rows } = await getStore().query(
    `SELECT id, entity, entity_id, person_id, row_no, detail, created_at, undone_at FROM mail_import_changes WHERE ${where} ORDER BY created_at, id LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  res.json({ data: rows, limit, offset });
}));

// POST /imports/:id/undo { time_budget_ms? }  Nothing is deleted: see undoSlice. Repeat until done.
router.post('/imports/:id/undo', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['time_budget_ms']);
  const budget = int(b.time_budget_ms, 'time_budget_ms', 1, MAX_BUDGET_MS) ?? Math.min(Number(process.env.MAIL_IMPORT_BUDGET_MS) || DEFAULT_BUDGET_MS, MAX_BUDGET_MS);
  const store = getStore();
  const imp = await getImport(id);
  if (!['applied', 'applying', 'failed', 'undoing'].includes(imp.status)) throw conflict('NOTHING_TO_UNDO', `The import is ${imp.status}`);
  await takeLease(store, id, ['applied', 'applying', 'failed', 'undoing'], 'undoing', actorOf(req));
  try {
    const r = await undoSlice(store, id, Date.now() + budget);
    await store.query(
      `UPDATE mail_imports SET status = $2, lease_until = NULL, updated_at = NOW(), undone_at = CASE WHEN $2 = 'undone' THEN NOW() ELSE undone_at END WHERE id = $1`,
      [id, r.done ? 'undone' : 'undoing']
    );
    res.json({ data: { import_id: id, status: r.done ? 'undone' : 'undoing', done: r.done, undone: r.undone } });
  } catch (e: any) {
    await store.query(`UPDATE mail_imports SET status = 'failed', lease_until = NULL, last_error = $2, updated_at = NOW() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => {});
    throw e;
  }
}));

// GET /imports/:id/problems.csv : every row with an error or warning, to fix in a spreadsheet. Every cell goes through
// csvCell, which puts ' in front of = + - @ so the report is safe to open.
router.get('/imports/:id/problems.csv', staff(), h(async (req, res) => {
  const imp = await getImport(uuid(req.params.id, 'id'));
  const plan = await computePlan(getStore(), imp.id);
  const out: unknown[][] = [['row', 'ref', 'name', 'level', 'code', 'message']];
  for (const r of plan.rows) {
    for (const e of r.errors) out.push([r.row_no + 1, r.ref, r.name, 'error', e.code, e.message]);
    for (const w of r.warnings) out.push([r.row_no + 1, r.ref, r.name, 'warning', w.code, w.message]);
  }
  res.type('text/csv').send(toCsv(out));
}));
