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
import { badRequest, conflict, HttpError, notFound, unprocessable } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { retireEmptyLegacySeasons } from '../lib/gotsport/retire-seasons.js';
import { applySlice, changesIn, createRun, hashOf, previewSlice, sumCounts, takeLease } from '../lib/gotsport/run.js';
import { bodyObject, int, oneOf, onlyKeys } from '../lib/validate.js';
import { mergePeople, prepare, undoMerge } from '../lib/gotsport/merge.js';
import { CHOICE_FIELDS, type Choices } from '../lib/gotsport/merge-plan.js';
import { profileOf } from '../lib/gotsport/merge-view.js';

export const router = Router();

const RUN_COLS = `id, kind, filename, file_sha256, season_id, season_mode, status, row_count, file_notes, preview_counts, preview_hash, applied_counts, last_error,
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
  // No season_id: every team goes into the season read from its name. A season_id files everything in that season (override).
  const seasonId = req.query.season_id === undefined || req.query.season_id === '' ? null : uuid(req.query.season_id, 'season_id');
  const store = getStore();
  const filename = typeof req.query.filename === 'string' ? req.query.filename.replace(/[^\w .()-]/g, '_').slice(0, 120) : null;
  const t = req.query.term;
  if (t !== undefined && t !== '' && t !== 'spring' && t !== 'fall') throw badRequest('term must be spring or fall', 'BAD_TERM');
  const id = await createRun(store, req.body, seasonId, filename, actorOf(req), t === 'spring' || t === 'fall' ? t : null);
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
    if (run.kind === 'teams') await retireEmptyLegacySeasons(store, actorOf(req)); // old "2026-27" seasons left empty by a re-file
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

// ---- merge two possible duplicates -----------------------------------------------------------------------------------
// GET  /gotsport/suggestions/:id                       both records side by side + reasons a merge is not allowed
// POST /gotsport/suggestions/:id/merge/preview         { survivor_id, choices? }  exactly what would move. Writes nothing.
// POST /gotsport/suggestions/:id/merge                 { survivor_id, choices?, plan_hash }  the merge, one transaction
// GET  /gotsport/merges, GET /gotsport/merges/:id, POST /gotsport/merges/:id/undo
const choicesOf = (v: unknown): Choices => {
  if (v === undefined || v === null) return {};
  const o = bodyObject(v);
  onlyKeys(o, CHOICE_FIELDS);
  return Object.fromEntries(CHOICE_FIELDS.filter((f) => o[f] !== undefined).map((f) => [f, oneOf(o[f], `choices.${f}`, ['survivor', 'other'] as const)])) as Choices;
};

async function getSuggestion(id: string): Promise<any> {
  const { rows } = await getStore().query(`SELECT id, person_a, person_b, reason, status, run_id, decided_by, decided_at, created_at FROM gs_dup_suggestions WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Suggestion');
  return rows[0];
}
const planView = (p: Awaited<ReturnType<typeof prepare>>, survivorId: string, loserId: string) => ({
  survivor_id: survivorId, loser_id: loserId, plan_hash: p.hash, blockers: p.plan.blockers, fields: p.plan.fields, counts: p.plan.counts,
  lines: p.plan.lines, can_merge: p.plan.blockers.length === 0,
});

router.get('/gotsport/suggestions/:id', staff(), h(async (req, res) => {
  const sg = await getSuggestion(uuid(req.params.id, 'id'));
  const store = getStore();
  const [a, b] = await Promise.all([profileOf(store, sg.person_a), sg.person_b ? profileOf(store, sg.person_b) : null]);
  const blockers: { code: string; message: string }[] = [];
  if (!sg.person_b) blockers.push({ code: 'NO_SECOND_PERSON', message: 'This suggestion has no second person (a row was held). Nothing to merge: dismiss it or fix the person by hand.' });
  else if (sg.status === 'open') blockers.push(...(await prepare(store, sg.person_a, sg.person_b, {}, 'preview')).plan.blockers.filter((x) => ['SAME_PERSON', 'ALREADY_MERGED', 'OWN_PARENT'].includes(x.code)));
  const { rows: m } = await store.query(`SELECT id, survivor_id, loser_id, status, merged_at FROM people_merges WHERE suggestion_id = $1 ORDER BY merged_at DESC LIMIT 1`, [sg.id]);
  res.json({ data: { ...sg, a, b, blockers, can_merge: sg.status === 'open' && blockers.length === 0, merge: m[0] ?? null } });
}));

router.post('/gotsport/suggestions/:id/merge/preview', staff(), h(async (req, res) => {
  const sg = await getSuggestion(uuid(req.params.id, 'id'));
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['survivor_id', 'choices']);
  const survivorId = uuid(b.survivor_id, 'survivor_id');
  if (sg.status !== 'open') throw conflict('SUGGESTION_CLOSED', `This suggestion is already ${sg.status}.`);
  if (!sg.person_b) throw unprocessable('NO_SECOND_PERSON', 'This suggestion has no second person to merge.');
  if (![sg.person_a, sg.person_b].includes(survivorId)) throw unprocessable('SURVIVOR_NOT_IN_PAIR', 'The survivor must be one of the two people in the suggestion.');
  const loserId = sg.person_a === survivorId ? sg.person_b : sg.person_a;
  res.json({ data: planView(await prepare(getStore(), survivorId, loserId, choicesOf(b.choices), actorOf(req)), survivorId, loserId) });
}));

router.post('/gotsport/suggestions/:id/merge', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body ?? {});
  onlyKeys(b, ['survivor_id', 'choices', 'plan_hash']);
  if (typeof b.plan_hash !== 'string' || !b.plan_hash) throw badRequest('plan_hash is required: send the plan_hash of the preview you looked at');
  const out = await mergePeople(getStore(), { suggestionId: id, survivorId: uuid(b.survivor_id, 'survivor_id'), choices: choicesOf(b.choices), planHash: b.plan_hash, actor: actorOf(req) });
  res.status(201).json({ data: out });
}));

router.get('/gotsport/merges', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 50, 200);
  const { rows } = await getStore().query(
    `SELECT m.id, m.survivor_id, m.loser_id, m.suggestion_id, m.status, m.summary, m.merged_by, m.merged_at, m.undone_at,
            s.first_name AS survivor_first, s.last_name AS survivor_last, m.loser_first_name AS loser_first, m.loser_last_name AS loser_last
       FROM people_merges m LEFT JOIN people s ON s.id = m.survivor_id ORDER BY m.merged_at DESC, m.id LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.get('/gotsport/merges/:id', staff(), h(async (req, res) => {
  const { rows } = await getStore().query(
    `SELECT id, survivor_id, loser_id, suggestion_id, status, choices, summary, merged_by, merged_at, undone_by, undone_at, loser_first_name, loser_last_name, jsonb_array_length(ops) AS ops_count
       FROM people_merges WHERE id = $1`, [uuid(req.params.id, 'id')]);
  if (!rows[0]) throw notFound('Merge');
  res.json({ data: rows[0] });
}));

router.post('/gotsport/merges/:id/undo', staff(), h(async (req, res) => {
  res.json({ data: await undoMerge(getStore(), uuid(req.params.id, 'id'), actorOf(req)) });
}));
