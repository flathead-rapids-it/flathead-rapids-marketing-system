// The People table: one call gives the rows (search, filters, sort, page) and the counts for the quick-filter chips.
// GET /people/table?q=&status=&role=&season_id=&team_id=&gender=&age=&has_email=&opted_out=&dup=&recent=&sort=&dir=&limit=&offset=
// Search matches a name (or an earlier name), an email, a phone number, a GotSport id, or the start of a person id.
// Counts (`counts`) are for the search and the status only, so a chip shows how many people it would give on its own.
// This router is mounted before people.ts so "/people/table" is not read as a person id.
import { Router } from 'express';
import { staff } from '../lib/auth.js';
import { today } from '../lib/clock.js';
import { getStore } from '../lib/db.js';
import { badRequest } from '../lib/errors.js';
import { h, paging } from '../lib/http.js';
import { uuid } from '../lib/ids.js';
import { endYearOfDay } from '../lib/gotsport/season-infer.js';
import { oneOf } from '../lib/validate.js';

export const router = Router();

const STATUS = ['active', 'inactive', 'archived', 'deceased', 'all'] as const;
const ROLES = ['player', 'parent', 'coach', 'manager'] as const;
const YES_NO = ['yes', 'no'] as const;
const RECENT_DAYS = 14;

const LIVE_CP = `FROM person_contact_points pc JOIN contact_points k ON k.id = pc.contact_point_id WHERE pc.person_id = p.id AND pc.removed_at IS NULL`;
const SQL = {
  player: `p.is_player`,
  parent: `EXISTS (SELECT 1 FROM person_relationships r WHERE r.contact_id = p.id AND r.ended_on IS NULL)`,
  coach: `EXISTS (SELECT 1 FROM roster_memberships m WHERE m.person_id = p.id AND m.ended_on IS NULL AND m.role IN ('coach', 'assistant_coach'))`,
  manager: `EXISTS (SELECT 1 FROM roster_memberships m WHERE m.person_id = p.id AND m.ended_on IS NULL AND m.role = 'manager')`,
  has_email: `EXISTS (SELECT 1 ${LIVE_CP} AND k.channel = 'email')`,
  opted_out: `EXISTS (SELECT 1 ${LIVE_CP} AND EXISTS (SELECT 1 FROM mail_suppressions s WHERE s.channel = k.channel AND s.address_norm = k.address_norm))`,
  dup: `EXISTS (SELECT 1 FROM gs_dup_suggestions d WHERE d.status = 'open' AND (d.person_a = p.id OR d.person_b = p.id))`,
  recent: `(p.created_by LIKE 'gotsport:%' AND p.created_at > NOW() - INTERVAL '${RECENT_DAYS} days')`,
};

const SORTS: Record<string, string> = {
  name: 'p.last_name, p.first_name', birth: 'p.birth_year', status: 'p.status', created: 'p.created_at',
  email: `(SELECT MIN(k.address) ${LIVE_CP} AND k.channel = 'email')`,
};

router.get('/people/table', staff(), h(async (req, res) => {
  const { limit, offset } = paging(req, 50, 200);
  const qs = req.query;
  const status = oneOf(qs.status ?? 'active', 'status', STATUS)!;
  const params: unknown[] = [];
  const add = (v: unknown) => { params.push(v); return `$${params.length}`; };

  // base: status + search. Chips are counted on this.
  const base: string[] = [`p.status <> 'merged'`];
  if (status !== 'all') base.push(`p.status = ${add(status)}`);
  const q = typeof qs.q === 'string' ? qs.q.trim().slice(0, 100) : '';
  if (q) {
    const like = add(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const starts = add(`${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const digits = q.replace(/\D/g, '');
    const parts = [
      `(p.first_name || ' ' || p.last_name) ILIKE ${like}`, `(p.last_name || ', ' || p.first_name) ILIKE ${like}`, `p.aka::text ILIKE ${like}`,
      `EXISTS (SELECT 1 ${LIVE_CP} AND k.channel = 'email' AND k.address_norm ILIKE ${like})`,
      `EXISTS (SELECT 1 FROM gs_person_ids g WHERE g.person_id = p.id AND g.ext_id ILIKE ${starts})`,
    ];
    if (digits.length >= 4 && /^[\d\s()+.-]+$/.test(q)) parts.push(`EXISTS (SELECT 1 ${LIVE_CP} AND k.channel = 'sms' AND k.address_norm LIKE ${add(`%${digits}%`)})`);
    if (/^[0-9a-f-]{6,36}$/i.test(q)) parts.push(`p.id::text ILIKE ${starts}`);
    base.push(`(${parts.join(' OR ')})`);
  }
  const baseParams = params.length;

  // chips and selects: all of them narrow the rows
  const where = [...base];
  const role = qs.role === undefined || qs.role === '' ? null : oneOf(qs.role, 'role', ROLES)!;
  if (role) where.push(SQL[role]);
  const yn = (key: 'has_email') => {
    const v = qs[key] === undefined || qs[key] === '' ? null : oneOf(qs[key], key, YES_NO)!;
    if (v) where.push(v === 'yes' ? SQL[key] : `NOT ${SQL[key]}`);
  };
  yn('has_email');
  if (typeof qs.gender === 'string' && qs.gender) {
    if (qs.gender === 'none') where.push('p.gender IS NULL');
    else where.push(`p.gender = ${add(oneOf(qs.gender, 'gender', ['female', 'male'] as const))}`);
  }
  for (const key of ['opted_out', 'dup', 'recent'] as const) if (qs[key] === '1' || qs[key] === 'true') where.push(SQL[key]);
  if (typeof qs.season_id === 'string' && qs.season_id) where.push(`EXISTS (SELECT 1 FROM roster_memberships m WHERE m.person_id = p.id AND m.season_id = ${add(uuid(qs.season_id, 'season_id'))})`);
  if (typeof qs.team_id === 'string' && qs.team_id) where.push(`EXISTS (SELECT 1 FROM roster_memberships m WHERE m.person_id = p.id AND m.team_id = ${add(uuid(qs.team_id, 'team_id'))})`);
  const endYear = endYearOfDay(today());
  if (typeof qs.age === 'string' && qs.age) {
    const a = Number(qs.age);
    if (!Number.isInteger(a) || a < 3 || a > 99) throw badRequest('age must be a whole number', 'BAD_AGE');
    where.push(`p.birth_year = ${add(endYear - a)}`);
  }

  const sortKey = typeof qs.sort === 'string' && qs.sort ? oneOf(qs.sort, 'sort', Object.keys(SORTS) as unknown as readonly string[])! : 'name';
  const dir = qs.dir === 'desc' ? 'DESC' : 'ASC';
  const orderBy = SORTS[sortKey].split(', ').map((c) => `${c} ${dir}`).join(', ');
  const store = getStore();
  const rowParams = [...params, limit, offset];

  const rows = await store.query(
    `SELECT p.id, p.first_name, p.last_name, p.birth_year, to_char(p.birth_date, 'YYYY-MM-DD') AS birth_date, p.gender, p.is_player, p.status, p.created_at, p.source,
            ${SQL.parent} AS is_parent, ${SQL.coach} AS is_coach, ${SQL.manager} AS is_manager, ${SQL.opted_out} AS opted_out, ${SQL.dup} AS possible_duplicate, ${SQL.recent} AS recently_imported,
            (SELECT k.address ${LIVE_CP} AND k.channel = 'email' ORDER BY pc.is_primary DESC, pc.priority, pc.added_at, k.address LIMIT 1) AS email,
            (SELECT k.address ${LIVE_CP} AND k.channel = 'sms' ORDER BY pc.priority, pc.added_at, k.address LIMIT 1) AS phone,
            (SELECT string_agg(t.name, ', ' ORDER BY t.name) FROM roster_memberships m JOIN teams t ON t.id = m.team_id WHERE m.person_id = p.id AND m.ended_on IS NULL) AS teams,
            (SELECT string_agg(g.ext_id, ', ' ORDER BY g.ext_id) FROM gs_person_ids g WHERE g.person_id = p.id) AS gotsport_ids
       FROM people p WHERE ${where.join(' AND ')} ORDER BY ${orderBy}, p.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, rowParams);
  const total = (await store.query(`SELECT COUNT(*)::int AS n FROM people p WHERE ${where.join(' AND ')}`, params)).rows[0].n;

  const bp = params.slice(0, baseParams);
  const c = (await store.query(
    `SELECT COUNT(*)::int AS all_n,
            COUNT(*) FILTER (WHERE ${SQL.player})::int AS player, COUNT(*) FILTER (WHERE ${SQL.parent})::int AS parent,
            COUNT(*) FILTER (WHERE ${SQL.coach})::int AS coach, COUNT(*) FILTER (WHERE ${SQL.manager})::int AS manager,
            COUNT(*) FILTER (WHERE ${SQL.has_email})::int AS has_email, COUNT(*) FILTER (WHERE NOT ${SQL.has_email})::int AS no_email,
            COUNT(*) FILTER (WHERE ${SQL.opted_out})::int AS opted_out, COUNT(*) FILTER (WHERE ${SQL.dup})::int AS dup, COUNT(*) FILTER (WHERE ${SQL.recent})::int AS recent
       FROM people p WHERE ${base.join(' AND ')}`, bp)).rows[0];
  const ages = (await store.query(`SELECT p.birth_year, COUNT(*)::int AS n FROM people p WHERE ${base.join(' AND ')} AND p.birth_year IS NOT NULL GROUP BY p.birth_year`, bp)).rows
    .map((r: any) => ({ age: endYear - r.birth_year, n: r.n })).filter((a: any) => a.age >= 4 && a.age <= 23).sort((a: any, b: any) => a.age - b.age);
  const seasons = (await store.query(
    `SELECT s.id, s.name, COUNT(DISTINCT m.person_id)::int AS n FROM roster_memberships m JOIN seasons s ON s.id = m.season_id JOIN people p ON p.id = m.person_id
      WHERE ${base.join(' AND ')} GROUP BY s.id, s.name, s.starts_on ORDER BY s.starts_on DESC, s.name`, bp)).rows;

  res.json({
    data: rows.rows, total, limit, offset,
    counts: { all: c.all_n, player: c.player, parent: c.parent, coach: c.coach, manager: c.manager, has_email: c.has_email, no_email: c.no_email, opted_out: c.opted_out, dup: c.dup, recent: c.recent },
    facets: { ages, seasons, recent_days: RECENT_DAYS, season_end_year: endYear },
  });
}));
