// Seasons (data model v3, 3.6). Seasons may overlap (fall and spring). There is no delete: a season that is not
// wanted any more simply has no teams.
import { Router } from 'express';
import { actorOf, staff } from '../../lib/auth.js';
import { getStore } from '../../lib/db.js';
import { badRequest, conflict } from '../../lib/errors.js';
import { h, paging } from '../../lib/http.js';
import { uuid } from '../../lib/ids.js';
import { getSeason, SEASON_COLS, seasonsOn } from '../../lib/roster.js';
import { inTransaction } from '../../lib/tx.js';
import { bodyObject, date, onlyKeys, text } from '../../lib/validate.js';

export const router = Router();

// GET /seasons?on=2026-10-01  seasons that contain the day; none: the one that ended last, off_season = true.
// Without "on": every season that is not retired, newest first (include_retired=1 adds the retired ones).
router.get('/seasons', staff(), h(async (req, res) => {
  if (req.query.on !== undefined) {
    const on = date(String(req.query.on), 'on')!;
    res.json({ ...(await seasonsOn(getStore(), on)), on });
    return;
  }
  const { limit, offset } = paging(req, 100, 500);
  const { rows } = await getStore().query(`SELECT ${SEASON_COLS} FROM seasons ${req.query.include_retired === '1' ? '' : 'WHERE retired_at IS NULL'} ORDER BY starts_on DESC, name LIMIT $1 OFFSET $2`, [limit, offset]);
  res.json({ data: rows, limit, offset });
}));

router.get('/seasons/:id', staff(), h(async (req, res) => {
  res.json({ data: await getSeason(getStore(), uuid(req.params.id, 'id')) });
}));

function checkDates(starts: string, ends: string): void {
  if (ends < starts) throw badRequest('ends_on cannot be before starts_on', 'BAD_DATES');
}

async function assertNameFree(q: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> }, name: string, exceptId?: string): Promise<void> {
  const { rows } = await q.query(`SELECT id FROM seasons WHERE name = $1`, [name]);
  if (rows[0] && rows[0].id !== exceptId) throw conflict('SEASON_NAME_TAKEN', 'A season with that name exists');
}

// POST /seasons { name, starts_on, ends_on }
router.post('/seasons', staff(), h(async (req, res) => {
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'starts_on', 'ends_on']);
  const name = text(b.name, 'name', { required: true, max: 80 })!;
  const starts = date(b.starts_on, 'starts_on');
  const ends = date(b.ends_on, 'ends_on');
  if (!starts || !ends) throw badRequest('starts_on and ends_on are required');
  checkDates(starts, ends);
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    await assertNameFree(q, name);
    const { rows } = await q.query(
      `INSERT INTO seasons (name, starts_on, ends_on, created_by, updated_by) VALUES ($1, $2, $3, $4, $4) RETURNING ${SEASON_COLS}`,
      [name, starts, ends, actor]
    );
    return rows[0];
  });
  res.status(201).json({ data: row });
}));

// PATCH /seasons/:id { name?, starts_on?, ends_on? }. Roster rows keep their own dates, so changing the season does not move them.
router.patch('/seasons/:id', staff(), h(async (req, res) => {
  const id = uuid(req.params.id, 'id');
  const b = bodyObject(req.body);
  onlyKeys(b, ['name', 'starts_on', 'ends_on']);
  const name = text(b.name, 'name', { max: 80 });
  const starts = date(b.starts_on, 'starts_on');
  const ends = date(b.ends_on, 'ends_on');
  if (name === undefined && !starts && !ends) throw badRequest('Send at least one field');
  const actor = actorOf(req);
  const row = await inTransaction(getStore(), async (q) => {
    const cur = await getSeason(q, id);
    checkDates(starts ?? cur.starts_on, ends ?? cur.ends_on);
    if (name !== undefined) await assertNameFree(q, name, id);
    const { rows } = await q.query(
      `UPDATE seasons SET name = $2, starts_on = $3, ends_on = $4, updated_by = $5, updated_at = NOW() WHERE id = $1 RETURNING ${SEASON_COLS}`,
      [id, name ?? cur.name, starts ?? cur.starts_on, ends ?? cur.ends_on, actor]
    );
    return rows[0];
  });
  res.json({ data: row });
}));
