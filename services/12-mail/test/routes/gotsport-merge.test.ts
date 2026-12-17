// Merge two possible duplicates (GotSport). Real Express app, real SQL on PGlite, invented people only.
import { api, countRows, mkSeason } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { PLAYER_HEADER } from '../helpers/gotsport-headers';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-17T12:00:00Z');
const q = (sql: string, p: unknown[] = []) => db.store().query(sql, p);
const one = async (sql: string, p: unknown[] = []) => (await q(sql, p)).rows[0];

// ---- fixtures (direct SQL, so each case is exact) -----------------------------------------------------------------------
async function person(o: { first: string; last: string; gender?: string | null; dob?: string | null; player?: boolean; notes?: string | null }) {
  return (await one(
    `INSERT INTO people (first_name, last_name, gender, birth_date, birth_year, is_player, notes, source) VALUES ($1, $2, $3, $4::date, $5, $6, $7, 'csv') RETURNING id`,
    [o.first, o.last, o.gender ?? null, o.dob ?? null, o.dob ? Number(o.dob.slice(0, 4)) : null, o.player ?? false, o.notes ?? null])).id as string;
}
async function link(personId: string, channel: 'email' | 'sms', address: string, o: { primary?: boolean; removed?: boolean } = {}) {
  let cp = await one(`SELECT id FROM contact_points WHERE channel = $1 AND address_norm = $2`, [channel, address]);
  if (!cp) cp = await one(`INSERT INTO contact_points (channel, address, address_norm) VALUES ($1, $2, $2) RETURNING id`, [channel, address]);
  return (await one(
    `INSERT INTO person_contact_points (person_id, contact_point_id, is_primary, removed_at) VALUES ($1, $2, $3, $4) RETURNING id`, [personId, cp.id, o.primary ?? false, o.removed ? new Date() : null])).id as string;
}
async function suppress(address: string) {
  const cp = await one(`SELECT id FROM contact_points WHERE address_norm = $1`, [address]);
  await q(`INSERT INTO mail_suppressions (channel, address_norm, contact_point_id, scope, source, reason_code) VALUES ('email', $1, $2, 'marketing', 'link', 'too_many')`, [address, cp.id]);
}
const rel = async (player: string, contact: string, o: { ended?: boolean; started?: string } = {}) =>
  (await one(`INSERT INTO person_relationships (player_id, contact_id, relation, started_on, ended_on) VALUES ($1, $2, 'parent', $3::date, $4::date) RETURNING id`, [player, contact, o.started ?? '2026-01-01', o.ended ? '2026-06-01' : null])).id as string;
const recipient = async (player: string, pcp: string, relId: string | null) =>
  (await one(`INSERT INTO player_recipients (player_id, person_contact_point_id, relationship_id, started_on) VALUES ($1, $2, $3, '2026-01-01') RETURNING id`, [player, pcp, relId])).id as string;
async function suggestion(a: string, b: string | null, reason = 'same_name_blank_field') {
  const run = await one(`INSERT INTO gs_import_runs (kind, file_sha256, season_id, row_count, uploaded_by) VALUES ('players', 'x', gen_random_uuid(), 1, 'test') RETURNING id`);
  return (await one(`INSERT INTO gs_dup_suggestions (person_a, person_b, reason, run_id) VALUES ($1, $2, $3, $4) RETURNING id`, [a, b, reason, run.id])).id as string;
}
const preview = (sg: string, survivor: string, choices?: unknown) => api().post(`/gotsport/suggestions/${sg}/merge/preview`).set(manager()).send({ survivor_id: survivor, choices });
async function merge(sg: string, survivor: string, choices?: unknown) {
  const p = await preview(sg, survivor, choices);
  if (p.status !== 200) throw new Error(`preview ${p.status} ${JSON.stringify(p.body)}`);
  return api().post(`/gotsport/suggestions/${sg}/merge`).set(manager()).send({ survivor_id: survivor, choices, plan_hash: p.body.data.plan_hash });
}
const DUMP = ['people', 'contact_points', 'person_contact_points', 'person_postal_addresses', 'person_relationships', 'player_recipients', 'roster_memberships', 'gs_person_ids', 'gs_import_rows', 'mail_group_members', 'gs_dup_suggestions', 'mail_suppressions'];
const dump = async () => Object.fromEntries(await Promise.all(DUMP.map(async (t) => [t, (await q(`SELECT * FROM ${t} ORDER BY id`)).rows.map((r) => JSON.stringify(r))])));

describe('merge: the screen data', () => {
  it('shows both records side by side, with no survivor chosen', async () => {
    const a = await person({ first: 'Terry', last: 'Testcase', gender: 'm', dob: '2015-04-13', player: true });
    const b = await person({ first: 'Terry', last: 'Testcase' });
    await link(a, 'email', 'a@example.org'); await link(b, 'sms', '+10005550100');
    const sg = await suggestion(a, b);
    const r = await api().get(`/gotsport/suggestions/${sg}`).set(manager());
    expect(r.status).toBe(200);
    expect(r.body.data.a.emails.map((e: any) => e.address)).toEqual(['a@example.org']);
    expect(r.body.data.b.phones.map((e: any) => e.address)).toEqual(['+10005550100']);
    expect(r.body.data.can_merge).toBe(true);
    expect(r.body.data.merge).toBeNull();
  });
  it('answers not found for an unknown suggestion', async () => {
    expect((await api().get('/gotsport/suggestions/11111111-2222-4333-8444-555555555555').set(manager())).status).toBe(404);
    expect((await api().get('/gotsport/merges/11111111-2222-4333-8444-555555555555').set(manager())).status).toBe(404);
  });
  it('a held row (no second person) cannot be merged', async () => {
    const a = await person({ first: 'Solo', last: 'Held' });
    const sg = await suggestion(a, null);
    expect((await api().get(`/gotsport/suggestions/${sg}`).set(manager())).body.data.can_merge).toBe(false);
    expect((await preview(sg, a)).status).toBe(422);
  });
});

describe('merge: rules that block it', () => {
  it('blocks a survivor that is not in the pair, a closed suggestion and an already merged person', async () => {
    const a = await person({ first: 'Pat', last: 'One' }); const b = await person({ first: 'Pat', last: 'One', dob: '2010-01-01' }); const c = await person({ first: 'Pat', last: 'One', dob: '2010-01-02' });
    const sg = await suggestion(a, b);
    expect((await preview(sg, c)).body.code).toBe('SURVIVOR_NOT_IN_PAIR');
    expect((await merge(sg, a)).status).toBe(201);
    expect((await preview(sg, a)).body.code).toBe('SUGGESTION_CLOSED');
    const sg2 = await suggestion(b, c); // b is merged into a
    const r = await preview(sg2, c);
    expect(r.status).toBe(200);
    expect(r.body.data.blockers.map((x: any) => x.code)).toContain('ALREADY_MERGED');
    expect(r.body.data.can_merge).toBe(false);
    const r2 = await api().post(`/gotsport/suggestions/${sg2}/merge`).set(manager()).send({ survivor_id: c, plan_hash: r.body.data.plan_hash });
    expect(r2.status).toBe(422);
    expect(r2.body.code).toBe('ALREADY_MERGED');
  });
  it('blocks a merge of a record into itself', async () => {
    const a = await person({ first: 'Same', last: 'Person' });
    const sg = await suggestion(a, a);
    const r = await preview(sg, a);
    expect(r.body.data.blockers.map((x: any) => x.code)).toContain('SAME_PERSON');
  });
  it('blocks a merge that would make a person their own parent (open link between the two)', async () => {
    const dad = await person({ first: 'Joe', last: 'Famtest', gender: 'm', dob: '1980-01-01' });
    const son = await person({ first: 'Joe', last: 'Famtest', gender: 'm', dob: '2012-01-01', player: true });
    await rel(son, dad);
    const sg = await suggestion(dad, son, 'same_name_other_birth_date');
    const r = await preview(sg, dad);
    expect(r.body.data.blockers.map((x: any) => x.code)).toContain('OWN_PARENT');
    expect((await api().get(`/gotsport/suggestions/${sg}`).set(manager())).body.data.can_merge).toBe(false);
    const before = await dump();
    const m = await api().post(`/gotsport/suggestions/${sg}/merge`).set(manager()).send({ survivor_id: dad, plan_hash: r.body.data.plan_hash });
    expect(m.status).toBe(422);
    expect(m.body.code).toBe('OWN_PARENT');
    expect(await dump()).toEqual(before);
  });
  it('an ended link between the two stays as history and does not block', async () => {
    const a = await person({ first: 'Ann', last: 'Endtest' }); const b = await person({ first: 'Ann', last: 'Endtest', dob: '2012-01-01' });
    const ended = await rel(b, a, { ended: true });
    const sg = await suggestion(a, b);
    expect((await merge(sg, a)).status).toBe(201);
    expect((await one(`SELECT player_id, contact_id FROM person_relationships WHERE id = $1`, [ended])).player_id).toBe(b); // untouched, no self link
  });
  it('refuses a plan_hash from another plan', async () => {
    const a = await person({ first: 'Hash', last: 'Test' }); const b = await person({ first: 'Hash', last: 'Test', dob: '2011-01-01' });
    const sg = await suggestion(a, b);
    const r = await api().post(`/gotsport/suggestions/${sg}/merge`).set(manager()).send({ survivor_id: a, plan_hash: 'nope' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('PLAN_CHANGED');
    expect((await api().post(`/gotsport/suggestions/${sg}/merge`).set(manager()).send({ survivor_id: a })).status).toBe(400);
    expect((await one(`SELECT status FROM people WHERE id = $1`, [b])).status).toBe('active');
  });
});

describe('merge: what moves', () => {
  it('fills blanks, keeps the survivor on a conflict by default, takes the other when chosen, and keeps both names', async () => {
    const s = await person({ first: 'Josh', last: 'Mergetest', gender: null, dob: null, notes: 'survivor note' });
    const l = await person({ first: 'Joshua', last: 'Mergetest', gender: 'm', dob: '1982-02-03', player: true, notes: 'other note' });
    const sg = await suggestion(s, l, 'contact_name_variant');
    const p = await preview(sg, s);
    const f = Object.fromEntries(p.body.data.fields.map((x: any) => [x.field, x]));
    expect(f.first_name.how).toBe('conflict_kept');
    expect(f.gender.how).toBe('filled');
    expect(f.birth_date.how).toBe('filled');
    const r = await merge(sg, s, { 'first_name': 'other' });
    expect(r.status).toBe(201);
    const row = await one(`SELECT first_name, gender, to_char(birth_date, 'YYYY-MM-DD') AS dob, birth_year, is_player, aka, notes FROM people WHERE id = $1`, [s]);
    expect(row).toMatchObject({ 'first_name': 'Joshua', gender: 'm', dob: '1982-02-03', birth_year: 1982, is_player: true });
    expect(row.aka).toEqual(['Josh Mergetest']);
    expect(row.notes).toContain('survivor note');
    expect(row.notes).toContain('other note');
    const lose = await one(`SELECT status, merged_into_id FROM people WHERE id = $1`, [l]);
    expect(lose).toEqual({ status: 'merged', merged_into_id: s });
    expect((await one(`SELECT status, decided_by FROM gs_dup_suggestions WHERE id = $1`, [sg])).status).toBe('merged');
  });
  it('default is the survivor value for a conflict', async () => {
    const s = await person({ first: 'Keep', last: 'Me', gender: 'f', dob: '2010-05-05' }); const l = await person({ first: 'Kept', last: 'Me', gender: 'm', dob: '2010-05-06' });
    const sg = await suggestion(s, l);
    await merge(sg, s);
    expect(await one(`SELECT first_name, gender, to_char(birth_date, 'YYYY-MM-DD') AS dob FROM people WHERE id = $1`, [s])).toEqual({ 'first_name': 'Keep', gender: 'f', dob: '2010-05-05' });
  });

  it('moves contacts, dedupes the same address, keeps one primary, and never loses a suppression', async () => {
    const s = await person({ first: 'Con', last: 'Tact' }); const l = await person({ first: 'Con', last: 'Tact', dob: '2000-01-01' });
    const sShared = await link(s, 'email', 'shared@example.org', { primary: true });
    await link(l, 'email', 'shared@example.org', { primary: true });
    await link(l, 'email', 'only-loser@example.org');
    await link(l, 'sms', '+10005550111');
    const removedOnS = await link(s, 'email', 'back@example.org', { removed: true });
    await link(l, 'email', 'back@example.org');
    await link(l, 'email', 'gone@example.org', { removed: true });
    await suppress('only-loser@example.org'); await suppress('shared@example.org');
    const supBefore = await countRows(db.store(), 'mail_suppressions');
    const sg = await suggestion(s, l);
    const p = await preview(sg, s);
    expect(p.body.data.lines.find((x: any) => x.label.includes('only-loser')).label).toContain('opted out');
    expect((await merge(sg, s)).status).toBe(201);
    const active = (await q(`SELECT k.address_norm, p.is_primary FROM person_contact_points p JOIN contact_points k ON k.id = p.contact_point_id WHERE p.person_id = $1 AND p.removed_at IS NULL ORDER BY 1`, [s])).rows;
    expect(active.map((x: any) => x.address_norm)).toEqual(['+10005550111', 'back@example.org', 'only-loser@example.org', 'shared@example.org']);
    expect(active.filter((x: any) => x.is_primary)).toHaveLength(1);
    expect((await one(`SELECT removed_at FROM person_contact_points WHERE id = $1`, [removedOnS])).removed_at).toBeNull(); // reopened
    expect(await countRows(db.store(), 'person_contact_points', `person_id = '${l}' AND removed_at IS NULL`)).toBe(0);
    expect(await countRows(db.store(), 'person_contact_points', `person_id = '${l}' AND removed_at IS NOT NULL`)).toBe(3);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(supBefore); // the opt-outs belong to the address and are untouched
    expect(await countRows(db.store(), 'contact_points')).toBe(5);
    expect((await one(`SELECT removed_at FROM person_contact_points WHERE id = $1`, [sShared])).removed_at).toBeNull();
  });

  it('moves postal addresses and closes a duplicate', async () => {
    const s = await person({ first: 'Post', last: 'Al' }); const l = await person({ first: 'Post', last: 'Al', dob: '1990-01-01' });
    const ins = (pid: string, line1: string) => q(`INSERT INTO person_postal_addresses (person_id, kind, line1, city, postal_code) VALUES ($1, 'home', $2, 'Testville', '59901')`, [pid, line1]);
    await ins(s, '1 Test Way'); await ins(l, '1  test way'); await ins(l, '2 Other Way');
    await merge(await suggestion(s, l), s);
    expect(await countRows(db.store(), 'person_postal_addresses', `person_id = '${s}' AND removed_at IS NULL`)).toBe(2);
    expect(await countRows(db.store(), 'person_postal_addresses', `person_id = '${l}' AND removed_at IS NOT NULL`)).toBe(1);
  });

  it('a parent link that both people have becomes one, recipients follow, and no link points at itself', async () => {
    const kid = await person({ first: 'Kid', last: 'Famtest', player: true });
    const s = await person({ first: 'Mom', last: 'Famtest' }); const l = await person({ first: 'Mum', last: 'Famtest' });
    const relS = await rel(kid, s); const relL = await rel(kid, l);
    const pcpS = await link(s, 'email', 'mom@example.org'); const pcpL = await link(l, 'email', 'mom@example.org'); const pcpL2 = await link(l, 'email', 'mum2@example.org');
    const rec1 = await recipient(kid, pcpL, relL); const rec2 = await recipient(kid, pcpL2, relL); const recS = await recipient(kid, pcpS, relS);
    await merge(await suggestion(s, l), s);
    const rels = (await q(`SELECT id, player_id, contact_id, ended_on FROM person_relationships`)).rows;
    expect(rels.filter((r: any) => r.player_id === r.contact_id)).toHaveLength(0);
    expect(rels.find((r: any) => r.id === relL).ended_on).not.toBeNull(); // the duplicate is closed, not deleted
    expect(rels.find((r: any) => r.id === relS).ended_on).toBeNull();
    const open = rels.filter((r: any) => !r.ended_on && r.player_id === kid);
    expect(open.map((r: any) => r.contact_id)).toEqual([s]);
    const rec = (id: string) => one(`SELECT player_id, person_contact_point_id, relationship_id, ended_on FROM player_recipients WHERE id = $1`, [id]);
    expect((await rec(recS)).ended_on).toBeNull();
    expect((await rec(rec1)).ended_on).not.toBeNull(); // same address and parent as recS: now a duplicate, closed
    const r2 = await rec(rec2); // the loser's other address moved to the survivor and points at the survivor's link
    expect(r2.relationship_id).toBe(relS);
    expect(r2.ended_on).toBeNull();
    expect((await one(`SELECT person_id FROM person_contact_points WHERE id = $1`, [pcpL2])).person_id).toBe(s);
  });
  it('a child link moves with the player and recipients keep their address', async () => {
    const parent = await person({ first: 'Par', last: 'Ent' });
    const s = await person({ first: 'Kid', last: 'One', dob: '2012-01-01', player: true }); const l = await person({ first: 'Kid', last: 'One', player: true });
    const relL = await rel(l, parent); const pcp = await link(parent, 'email', 'par@example.org'); const rec = await recipient(l, pcp, relL);
    await merge(await suggestion(s, l), s);
    expect(await one(`SELECT player_id FROM person_relationships WHERE id = $1`, [relL])).toEqual({ player_id: s });
    expect(await one(`SELECT player_id, person_contact_point_id, ended_on FROM player_recipients WHERE id = $1`, [rec])).toEqual({ player_id: s, person_contact_point_id: pcp, ended_on: null });
  });

  it('moves roster rows with history, closes a duplicate membership, moves GotSport ids and import rows, keeps both ids', async () => {
    const season = await mkSeason('2026-27 Merge', '2026-08-01', '2027-07-31');
    const t1 = (await one(`INSERT INTO teams (season_id, name) VALUES ($1, 'T1') RETURNING id`, [season.id])).id;
    const t2 = (await one(`INSERT INTO teams (season_id, name) VALUES ($1, 'T2') RETURNING id`, [season.id])).id;
    const s = await person({ first: 'Ros', last: 'Ter', player: true }); const l = await person({ first: 'Ros', last: 'Ter', dob: '2011-01-01', player: true });
    const mem = (pid: string, team: string, started: string, ended: string | null) =>
      one(`INSERT INTO roster_memberships (season_id, team_id, person_id, role, started_on, ended_on) VALUES ($1, $2, $3, 'player', $4::date, $5::date) RETURNING id`, [season.id, team, pid, started, ended]);
    await mem(s, t1, '2026-09-01', null); const dupe = await mem(l, t1, '2026-10-01', null); const other = await mem(l, t2, '2026-09-01', null); const hist = await mem(l, t2, '2025-09-01', '2026-06-01');
    await q(`INSERT INTO gs_person_ids (kind, ext_id, person_id) VALUES ('player', 'S1', $1), ('player', 'L1', $2)`, [s, l]);
    const run = await one(`INSERT INTO gs_import_runs (kind, file_sha256, season_id, row_count, uploaded_by) VALUES ('players', 'y', $1, 1, 't') RETURNING id`, [season.id]);
    await q(`INSERT INTO gs_import_rows (run_id, row_no, data, person_id) VALUES ($1, 1, '{}', $2)`, [run.id, l]);
    const grp = (await one(`INSERT INTO mail_groups (name) VALUES ('G') RETURNING id`)).id;
    await q(`INSERT INTO mail_group_members (group_id, person_id) VALUES ($1, $2), ($1, $3)`, [grp, s, l]);
    await merge(await suggestion(s, l), s);
    expect((await one(`SELECT person_id, ended_on FROM roster_memberships WHERE id = $1`, [dupe.id])).ended_on).not.toBeNull();
    expect((await one(`SELECT person_id FROM roster_memberships WHERE id = $1`, [dupe.id])).person_id).toBe(l);
    expect((await one(`SELECT person_id FROM roster_memberships WHERE id = $1`, [other.id])).person_id).toBe(s);
    expect((await one(`SELECT person_id, to_char(ended_on, 'YYYY-MM-DD') AS e FROM roster_memberships WHERE id = $1`, [hist.id]))).toEqual({ person_id: s, e: '2026-06-01' });
    expect((await q(`SELECT ext_id FROM gs_person_ids WHERE person_id = $1 ORDER BY ext_id`, [s])).rows.map((r: any) => r.ext_id)).toEqual(['L1', 'S1']);
    expect(await countRows(db.store(), 'gs_import_rows', `person_id = '${s}'`)).toBe(1);
    expect(await countRows(db.store(), 'mail_group_members', `person_id = '${s}'`)).toBe(1);
  });

  it('re-points other open suggestions and writes audit rows and a merge log', async () => {
    const s = await person({ first: 'Aud', last: 'It' }); const l = await person({ first: 'Aud', last: 'It', dob: '2001-01-01' }); const x = await person({ first: 'Aud', last: 'Itt', dob: '2001-01-01' });
    const sg = await suggestion(s, l); const other = await suggestion(l, x, 'name_typo');
    const r = await merge(sg, s);
    expect((await one(`SELECT person_a, status FROM gs_dup_suggestions WHERE id = $1`, [other])).person_a).toBe(s);
    expect((await one(`SELECT status FROM gs_dup_suggestions WHERE id = $1`, [other])).status).toBe('open');
    expect(await countRows(db.store(), 'people_audit_log', `entity = 'merge' AND entity_id = '${r.body.data.merge_id}' AND action = 'merge'`)).toBe(2);
    const log = await api().get(`/gotsport/merges/${r.body.data.merge_id}`).set(manager());
    expect(log.body.data).toMatchObject({ survivor_id: s, loser_id: l, status: 'merged', suggestion_id: sg });
    expect((await api().get('/gotsport/merges').set(manager())).body.data).toHaveLength(1);
  });
});

describe('merge: undo', () => {
  it('puts every row back exactly as it was', async () => {
    const kid = await person({ first: 'Kid', last: 'Undo', player: true });
    const s = await person({ first: 'Und', last: 'Oh' }); const l = await person({ first: 'Undo', last: 'Oh', gender: 'f', dob: '1985-05-05', player: true, notes: 'x' });
    await link(s, 'email', 'u@example.org', { primary: true }); const pl = await link(l, 'email', 'u@example.org', { primary: true }); await link(l, 'sms', '+10005550122');
    await rel(kid, s); const relL = await rel(kid, l); await recipient(kid, pl, relL);
    await q(`INSERT INTO gs_person_ids (kind, ext_id, person_id) VALUES ('player', 'U1', $1)`, [l]);
    const sg = await suggestion(s, l);
    const before = await dump();
    const m = await merge(sg, s, { 'first_name': 'other' });
    expect(m.status).toBe(201);
    expect(await dump()).not.toEqual(before);
    const u = await api().post(`/gotsport/merges/${m.body.data.merge_id}/undo`).set(manager());
    expect(u.status).toBe(200);
    expect(await dump()).toEqual(before);
    expect((await one(`SELECT status FROM people_merges WHERE id = $1`, [m.body.data.merge_id])).status).toBe('undone');
    expect((await api().post(`/gotsport/merges/${m.body.data.merge_id}/undo`).set(manager())).status).toBe(409);
    expect((await merge(sg, s)).status).toBe(201); // the suggestion is open again and can be merged again
  });
  it('refuses to undo when something it moved changed afterwards, and changes nothing', async () => {
    const s = await person({ first: 'Chg', last: 'Since' }); const l = await person({ first: 'Chg', last: 'Since', dob: '1999-09-09' });
    await q(`INSERT INTO gs_person_ids (kind, ext_id, person_id) VALUES ('player', 'C1', $1)`, [l]);
    const m = await merge(await suggestion(s, l), s);
    const third = await person({ first: 'Third', last: 'One' });
    await q(`UPDATE gs_person_ids SET person_id = $1`, [third]);
    const after = await dump();
    const u = await api().post(`/gotsport/merges/${m.body.data.merge_id}/undo`).set(manager());
    expect(u.status).toBe(409);
    expect(u.body.code).toBe('MERGE_CHANGED_SINCE');
    expect(await dump()).toEqual(after);
  });
});

describe('merge: routes', () => {
  it('need a signed-in manager and answer a preflight', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    for (const [method, url] of [['get', `/gotsport/suggestions/${id}`], ['post', `/gotsport/suggestions/${id}/merge/preview`], ['post', `/gotsport/suggestions/${id}/merge`], ['get', '/gotsport/merges'], ['get', `/gotsport/merges/${id}`], ['post', `/gotsport/merges/${id}/undo`]] as const) {
      expect((await (api() as any)[method](url)).status).toBe(401);
      const pre = await api().options(url).set('Origin', 'https://marketing.flatheadrapids.com').set('Access-Control-Request-Method', method.toUpperCase());
      expect(pre.status).toBe(204);
      expect(pre.headers['access-control-allow-origin']).toBe('https://marketing.flatheadrapids.com');
    }
  });
  it('rejects unknown choice fields and values', async () => {
    const a = await person({ first: 'V', last: 'Alid' }); const b = await person({ first: 'V', last: 'Alid', dob: '2000-01-01' });
    const sg = await suggestion(a, b);
    expect((await preview(sg, a, { 'first_name': 'both' })).status).toBe(400);
    expect((await preview(sg, a, { notes: 'other' })).status).toBe(400);
  });
});

// ---- re-import after a merge -------------------------------------------------------------------------------------------------
const csvOf = (rows: Record<string, string>[]) =>
  [PLAYER_HEADER, ...rows.map((r) => PLAYER_HEADER.map((h: string) => r[h] ?? ''))].map((r) => r.map((c: string) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
async function importPlayers(rows: Record<string, string>[], seasonId: string) {
  const up = await api().post(`/gotsport/imports?season_id=${seasonId}&filename=players.csv`).set(manager()).set('Content-Type', 'text/csv').send(csvOf(rows));
  const id = up.body.data.id as string;
  let hash = '';
  for (let i = 0; i < 50 && !hash; i++) { const r = await api().post(`/gotsport/imports/${id}/preview`).set(manager()).send({}); if (r.body.data.done) hash = r.body.data.preview_hash; }
  let applied: any;
  for (let i = 0; i < 50 && !applied; i++) { const r = await api().post(`/gotsport/imports/${id}/apply`).set(manager()).send(i === 0 ? { preview_hash: hash } : {}); if (r.body.data.done) applied = r.body.data.applied_counts; }
  return applied as Record<string, number>;
}
const PLAYERS: Record<string, string>[] = [
  { Id: '7001', 'First Name': 'Pat', 'Last Name': 'Playerone', Gender: 'm', 'Date of Birth': '2012-03-04', 'Parent One First Name': 'Alex', 'Parent One Last Name': 'Playerone', 'Parent One Email': 'family@example.org' },
  { Id: '7002', 'First Name': 'Pat', 'Last Name': 'Playeron', Gender: 'm', 'Date of Birth': '2012-03-04' },
];

describe('merge: re-import', () => {
  let season: any;
  beforeEach(async () => { season = await mkSeason('2026-27 Fall', '2026-08-01', '2027-07-31'); });

  it('importing the same files again after a merge matches the survivor, makes no loser and raises no suggestion', async () => {
    const first = await importPlayers(PLAYERS, season.id);
    expect(first.suggestions_new).toBeGreaterThan(0);
    const sg = await one(`SELECT id, person_a, person_b FROM gs_dup_suggestions WHERE reason = 'name_typo'`);
    const survivor = (await one(`SELECT id FROM people WHERE last_name = 'Playerone' AND is_player`)).id;
    expect([sg.person_a, sg.person_b]).toContain(survivor);
    expect((await merge(sg.id, survivor)).status).toBe(201);
    const people = await countRows(db.store(), 'people'); const sugs = await countRows(db.store(), 'gs_dup_suggestions');
    const again = await importPlayers(PLAYERS, season.id);
    expect(again.people_new ?? 0).toBe(0);
    expect(again.suggestions_new ?? 0).toBe(0);
    expect(await countRows(db.store(), 'people')).toBe(people);
    expect(await countRows(db.store(), 'gs_dup_suggestions')).toBe(sugs);
    expect(await countRows(db.store(), 'gs_person_ids', `person_id = '${survivor}'`)).toBe(2); // the survivor keeps both GotSport ids
    expect(await countRows(db.store(), 'people', `status = 'merged'`)).toBe(1);
  });

  it('matches the merged record by its name and birth date when it has no GotSport id', async () => {
    const survivor = await person({ first: 'Pat', last: 'Playerone', gender: 'male', dob: '2012-03-04', player: true });
    const loser = await person({ first: 'Pat', last: 'Playeron', gender: 'male', dob: '2012-03-04', player: true });
    expect((await merge(await suggestion(survivor, loser, 'name_typo'), survivor)).status).toBe(201);
    const people = await countRows(db.store(), 'people');
    const r = await importPlayers([PLAYERS[1]], season.id);
    expect(r.people_new ?? 0).toBe(0);
    expect(r.suggestions_new ?? 0).toBe(0);
    expect(await countRows(db.store(), 'people')).toBe(people);
    expect((await one(`SELECT person_id FROM gs_person_ids WHERE ext_id = '7002'`)).person_id).toBe(survivor);
  });

  it('an undone merge no longer stands in for the loser', async () => {
    const survivor = await person({ first: 'Pat', last: 'Playerone', gender: 'male', dob: '2012-03-04', player: true });
    const loser = await person({ first: 'Pat', last: 'Playeron', gender: 'male', dob: '2012-03-04', player: true });
    const m = await merge(await suggestion(survivor, loser, 'name_typo'), survivor);
    await api().post(`/gotsport/merges/${m.body.data.merge_id}/undo`).set(manager());
    await importPlayers([PLAYERS[1]], season.id);
    expect((await one(`SELECT person_id FROM gs_person_ids WHERE ext_id = '7002'`)).person_id).toBe(loser);
  });

  it('a parent written with the merged spelling is still the same parent', async () => {
    const kid = await person({ first: 'Pat', last: 'Playerone', gender: 'male', dob: '2012-03-04', player: true });
    const s = await person({ first: 'Alexander', last: 'Playerone' }); const l = await person({ first: 'Alex', last: 'Playerone' });
    await rel(kid, s); await link(s, 'email', 'family@example.org'); await link(l, 'email', 'other@example.org'); await rel(kid, l);
    expect((await merge(await suggestion(s, l, 'contact_name_variant'), s)).status).toBe(201);
    const people = await countRows(db.store(), 'people'); const rels = await countRows(db.store(), 'person_relationships');
    const r = await importPlayers([PLAYERS[0]], season.id);
    expect(r.people_new ?? 0).toBe(0);
    expect(r.suggestions_new ?? 0).toBe(0);
    expect(await countRows(db.store(), 'people')).toBe(people);
    expect(await countRows(db.store(), 'person_relationships')).toBe(rels);
  });
});
