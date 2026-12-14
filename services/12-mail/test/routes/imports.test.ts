// M4: CSV import. Real Express app, real SQL on PGlite.
import { api, countRows, mkAddress, mkPerson } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { EMAILS, FAMILY } from '../helpers/fixtures';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-13T12:00:00Z');

const HEAD = 'ref,first_name,last_name,birth_year,is_player,email1,email2,related_to,mail_about,self_mail,relation_start,roster';
const JOEY_FAMILY = [
  HEAD,
  'P001,Joey,Doe,2015,y,joey.doe@example.org,,,none,y,,2026-27 Fall/U12 Boys Blue:player',
  'P002,John,Doe,1982,n,john.doe@example.com,,P001:parent,all,n,,',
  'P003,Jane,Doe,1984,n,jane.f@example.net,jane.work@example.org,P001:parent,all,n,,',
].join('\n');

const upload = (csv: string, name = 'roster.csv') => api().post(`/imports?filename=${name}`).set(manager()).set('Content-Type', 'text/csv').send(csv);
const preview = (id: string, q = '') => api().get(`/imports/${id}/preview${q}`).set(manager());
const apply = (id: string, body: Record<string, unknown>) => api().post(`/imports/${id}/apply`).set(manager()).send(body);

/** Calls apply until it says done (as the browser does). Returns the last answer and the number of calls. */
async function applyAll(id: string, body: Record<string, unknown> = {}) {
  let hash = body.plan_hash as string | undefined;
  if (!hash) hash = (await preview(id)).body.data.plan_hash;
  let calls = 0;
  for (;;) {
    const r = await apply(id, { plan_hash: hash, ...body });
    calls++;
    if (r.status !== 200) return { r, calls };
    if (r.body.data.done || calls > 100) return { r, calls };
  }
}

const tables = () => ['people', 'contact_points', 'person_contact_points', 'person_relationships', 'player_recipients', 'people_audit_log'] as const;
async function snapshot() {
  const out: Record<string, number> = {};
  for (const t of tables()) out[t] = await countRows(db.store(), t);
  return out;
}
const COUNT_KEYS = ['people_created', 'people_filled', 'addresses_created', 'address_links_created', 'relationships_created', 'recipient_links_created'];
const pick = (o: Record<string, number>) => Object.fromEntries(COUNT_KEYS.map((k) => [k, o[k] ?? 0]));

describe('upload and preview', () => {
  it('writes nothing to people, addresses or links (upload, preview, problems.csv)', async () => {
    const before = await snapshot();
    const up = await upload(JOEY_FAMILY);
    expect(up.status).toBe(201);
    const id = up.body.data.id;
    await preview(id);
    await preview(id, '?all=true');
    await api().get(`/imports/${id}/problems.csv`).set(manager());
    expect(await snapshot()).toEqual(before);
    expect(await countRows(db.store(), 'mail_import_rows')).toBe(3);
    expect(await countRows(db.store(), 'mail_import_changes')).toBe(0);
  });

  it('counts what would be made, for the Joey family', async () => {
    const up = await upload(JOEY_FAMILY);
    const c = up.body.preview.counts;
    expect(c).toMatchObject({
      rows_ok: 3, rows_error: 0, people_created: 3, addresses_created: 4, address_links_created: 4, relationships_created: 2,
      // John's address, Jane's two, and Joey's own
      recipient_links_created: 4, roster_cells_ignored: 1,
    });
    expect(up.body.preview.players_without_address).toEqual([]);
    const p = await preview(up.body.data.id);
    expect(p.body.data.plan_hash).toBe(up.body.preview.plan_hash);
    expect(p.body.data.can_apply).toBe(true);
    // the roster cell is read and reported, never applied (M2b)
    expect(p.body.data.rows.find((r: any) => r.ref === 'P001').warnings.map((w: any) => w.code)).toContain('ROSTER_NOT_ENABLED');
  });

  it('refuses a file with a missing column, no rows, no body, too many rows, a too large file, a JSON body', async () => {
    expect((await upload('ref,first_name\nP1,Joey')).body.code).toBe('MISSING_COLUMNS');
    expect((await upload(HEAD)).body.code).toBe('NO_ROWS');
    expect((await api().post('/imports').set(manager()).send({ csv: 'x' })).status).toBe(400);
    const many = [HEAD, ...Array.from({ length: 5001 }, (_, i) => `R${i},Joey,Doe`)].join('\n');
    const r = await upload(many);
    expect(r.status).toBe(413);
    expect(r.body.code).toBe('TOO_MANY_ROWS');
    const big = await upload(`ref,first_name,last_name\nP1,Joey,${'x'.repeat(5.2 * 1024 * 1024)}`);
    expect(big.body.code).toBe('FILE_TOO_LARGE');
    expect(big.status).toBe(413);
  });

  it('is allowed for admin too, and refused to a volunteer', async () => {
    expect((await api().post('/imports').set(as('admin')).set('Content-Type', 'text/csv').send(JOEY_FAMILY)).status).toBe(201);
    expect((await api().post('/imports').set(as('volunteer')).set('Content-Type', 'text/csv').send(JOEY_FAMILY)).status).toBe(403);
  });
});

describe('bad rows', () => {
  const BAD = [
    HEAD,
    'P001,Joey,Doe,2015,y,joey.doe@example.org,,,all,y,,', // good
    'P002,,Doe,,,,,,,,,', // no first name
    'P003,Jane,Doe,1984-02-03,,,,,,,,', // a full date
    'P004,John,Doe,1982,,not-an-email,,,,,,', // bad email
    'P005,Jamie,Doe,2017,y,,,P001:uncle,,,,', // bad relation
    'P006,Jo,Doe,,,jo@example.com,,ZZZ:parent,,,,', // unknown ref
    'P001,Robin,Roe,,,,,,,,,', // ref used twice
    'P008,Janet,Doe,,,janet@example.com,,P002:parent,,,,', // points at a row with errors
    'P009,Riley,Roe,,n,riley@example.org,,,,y,,', // self_mail but not a player
    'P010,Robin,Doe,,,robin@example.com,,P009:parent,,,,', // P009 has an error and is no player
    '=P011,Janet,Roe,,,,,,,,,', // formula
    'P012,Jo,Roe,,,jo.roe@example.com,,P001:parent,all,n,,', // good, points at P001
  ].join('\n');

  it('lists each problem with its row, and nothing is applied until the person says skip', async () => {
    const up = await upload(BAD);
    expect(up.status).toBe(201);
    const rows: any[] = (await preview(up.body.data.id, '?all=true')).body.data.rows;
    const byRef = (ref: string, n?: number) => rows.find((r) => r.ref === ref && (n === undefined || r.row_no === n));
    const codes = (r: any) => r.errors.map((e: any) => e.code);
    expect(byRef('P002').status).toBe('error');
    expect(codes(byRef('P002'))).toContain('MISSING_NAME');
    expect(codes(byRef('P003'))).toContain('BAD_BIRTH_YEAR');
    expect(codes(byRef('P004'))).toContain('BAD_EMAIL');
    expect(codes(byRef('P005'))).toContain('BAD_RELATED_TO');
    expect(codes(byRef('P006'))).toContain('UNKNOWN_REF');
    expect(codes(rows.find((r) => r.row_no === 7))).toContain('DUPLICATE_REF');
    expect(codes(byRef('P008'))).toContain('REF_ROW_HAS_ERRORS');
    expect(codes(byRef('P009'))).toContain('SELF_MAIL_NOT_PLAYER');
    expect(codes(byRef('P010'))).toEqual(expect.arrayContaining(['REF_ROW_HAS_ERRORS']));
    expect(codes(rows.find((r) => r.row_no === 11))).toContain('FORMULA_CELL');
    expect(byRef('P001', 1).status).toBe('ok');
    expect(byRef('P012').status).toBe('ok');
    expect(up.body.preview.counts).toMatchObject({ rows_ok: 2, rows_error: 10 });

    const id = up.body.data.id;
    const hash = (await preview(id)).body.data.plan_hash;
    const refused = await apply(id, { plan_hash: hash });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('HAS_ERRORS');
    expect(await countRows(db.store(), 'people')).toBe(0);

    const { r } = await applyAll(id, { skip_error_rows: true });
    expect(r.body.data.status).toBe('applied');
    expect(await countRows(db.store(), 'people')).toBe(3 - 1); // P001 and P012 (P001 is Joey)
    expect(r.body.data.matches_preview).toBe(true);
  });

  it('problems.csv lists them, and a cell that starts with = is quoted so a spreadsheet will not run it', async () => {
    const up = await upload(`${HEAD}\n=HYPERLINK("x"),Joey,Doe,,,,,,,,,\n`);
    const r = await api().get(`/imports/${up.body.data.id}/problems.csv`).set(manager());
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.text).toContain('FORMULA_CELL');
    // no line starts a cell with an active formula character
    for (const line of r.text.split('\r\n').slice(1)) expect(line).not.toMatch(/(^|,)[=+@-]/);
    expect(r.text).toContain(`'=HYPERLINK`);
  });

  it('reports a column the import does not know, and ignores it', async () => {
    const up = await upload('ref,first_name,last_name,shoe_size\nP1,Joey,Doe,5');
    expect(up.body.data.file_notes).toEqual({ unknown_columns: ['shoe_size'] });
    expect(up.body.preview.counts.rows_ok).toBe(1);
  });
});

describe('apply', () => {
  it('creates the Joey family: preview counts equal what apply made, actor is import:<id>, source is csv', async () => {
    const up = await upload(JOEY_FAMILY);
    const id = up.body.data.id;
    const { r } = await applyAll(id);
    expect(r.body.data.done).toBe(true);
    expect(r.body.data.matches_preview).toBe(true);
    expect(pick(r.body.data.applied_counts)).toEqual(pick(up.body.preview.counts));
    expect(pick(r.body.data.applied_counts)).toEqual({ people_created: 3, people_filled: 0, addresses_created: 4, address_links_created: 4, relationships_created: 2, recipient_links_created: 4 });

    const s = db.store();
    expect(await countRows(s, 'people', `source = 'csv' AND created_by = 'import:${id}'`)).toBe(3);
    expect(await countRows(s, 'person_relationships', `source = 'csv' AND set_by = 'import:${id}'`)).toBe(2);
    expect(await countRows(s, 'people_audit_log', `actor = 'import:${id}'`)).toBeGreaterThan(10);
    expect(await countRows(s, 'people_audit_log', `actor <> 'import:${id}'`)).toBe(0);
    // Joey's own address works at any age (he is 11): a link with no relationship
    const joey = (await s.query(`SELECT id FROM people WHERE first_name = 'Joey'`)).rows[0].id;
    const links = (await s.query(`SELECT relationship_id FROM player_recipients WHERE player_id = $1`, [joey])).rows;
    expect(links).toHaveLength(4);
    expect(links.filter((l: any) => l.relationship_id === null)).toHaveLength(1);
    expect((await api().get(`/players/${joey}/recipients?open=true`).set(manager())).body.data).toHaveLength(4);
  });

  it('refuses apply without the plan_hash, and when the data changed since the preview', async () => {
    const id = (await upload(JOEY_FAMILY)).body.data.id;
    expect((await apply(id, {})).status).toBe(400);
    const hash = (await preview(id)).body.data.plan_hash;
    await mkPerson({ ...FAMILY.jane, first_name: 'Jane', last_name: 'Doe' }); // a new person that is a possible duplicate
    const r = await apply(id, { plan_hash: hash });
    expect(r.status).toBe(409);
    expect(['PLAN_CHANGED', 'UNRESOLVED_DUPLICATES']).toContain(r.body.code);
    expect(await countRows(db.store(), 'person_relationships')).toBe(0);
  });

  it('is idempotent: the same file again changes nothing, and the second preview says so', async () => {
    const first = await upload(JOEY_FAMILY);
    await applyAll(first.body.data.id);
    const after = await snapshot();

    const second = await upload(JOEY_FAMILY);
    expect(second.body.preview.counts).toMatchObject({
      people_created: 0, people_filled: 0, addresses_created: 0, address_links_created: 0, relationships_created: 0, recipient_links_created: 0,
      people_matched: 3, rows_possible_duplicate: 0, relationships_existing: 2, recipient_links_existing: 4,
    });
    const { r } = await applyAll(second.body.data.id);
    expect(r.body.data.status).toBe('applied');
    expect(pick(r.body.data.applied_counts)).toEqual(pick({}));
    expect(await snapshot()).toEqual(after);
  });

  it('a parent with three kids: three relationships, three links, one address, one person', async () => {
    const csv = [
      HEAD,
      'K1,Joey,Doe,2015,y,,,,,,,', 'K2,Jamie,Doe,2017,y,,,,,,,', 'K3,Jo,Doe,2019,y,,,,,,,',
      'P1,Jane,Doe,1984,n,jane.doe@example.com,,K1:parent;K2:parent;K3:step_parent,all,n,,',
    ].join('\n');
    const up = await upload(csv);
    expect(up.body.preview.counts).toMatchObject({ people_created: 4, relationships_created: 3, recipient_links_created: 3, addresses_created: 1 });
    expect(up.body.preview.players_without_address.map((p: any) => p.name).sort()).toEqual([]); // each kid is reached through Jane
    await applyAll(up.body.data.id);
    const s = db.store();
    expect(await countRows(s, 'person_relationships')).toBe(3);
    expect(await countRows(s, 'player_recipients')).toBe(3);
    expect(await countRows(s, 'contact_points')).toBe(1);
    expect(await countRows(s, 'person_contact_points')).toBe(1);
  });

  it('a shared address: one address row, two owners, two links, and the preview says it is shared', async () => {
    const csv = [
      HEAD,
      'K1,Joey,Doe,2015,y,,,,,,,',
      'P1,Jane,Doe,1984,n,doe.family@example.com,,K1:parent,all,n,,',
      'P2,John,Doe,1982,n,doe.family@example.com,,K1:parent,all,n,,',
    ].join('\n');
    const up = await upload(csv);
    expect(up.body.preview.counts).toMatchObject({ addresses_created: 1, address_links_created: 2, shared_address_links: 1, recipient_links_created: 2, rows_possible_duplicate: 0 });
    await applyAll(up.body.data.id);
    const s = db.store();
    expect(await countRows(s, 'contact_points')).toBe(1);
    expect(await countRows(s, 'person_contact_points')).toBe(2);
    expect(await countRows(s, 'player_recipients')).toBe(2);
  });

  it('a player with no address is listed, so the owner can see who nobody can reach', async () => {
    const up = await upload(`${HEAD}\nK1,Joey,Doe,2015,y,,,,,,,\n`);
    expect(up.body.preview.players_without_address).toEqual([{ row_no: 1, name: 'Joey Doe' }]);
  });

  it('carries on after a stop: small time budgets give the same result as one call', async () => {
    const rows = [HEAD];
    for (let i = 0; i < 230; i++) rows.push(`R${i},${['Joey', 'Jane', 'John', 'Jamie', 'Janet', 'Jo', 'Riley', 'Robin'][i % 8]},${['Doe', 'Roe'][(i >> 3) & 1]},${1950 + (i >> 4)},,r${i}@example.com,,,,,,`);
    const up = await upload(rows.join('\n'));
    const { r, calls } = await applyAll(up.body.data.id, { time_budget_ms: 1 });
    expect(calls).toBeGreaterThan(3); // 230 people = two people chunks, then 230 addresses = three chunks, then links
    expect(r.body.data.matches_preview).toBe(true);
    expect(await countRows(db.store(), 'people')).toBe(230);
    expect(await countRows(db.store(), 'person_contact_points')).toBe(230);
  });

  it('does not let two calls apply at once', async () => {
    const id = (await upload(JOEY_FAMILY)).body.data.id;
    await db.store().query(`UPDATE mail_imports SET lease_until = NOW() + interval '1 minute' WHERE id = $1`, [id]);
    const hash = (await preview(id)).body.data.plan_hash;
    const r = await apply(id, { plan_hash: hash });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('IMPORT_BUSY');
  });
});

describe('matching, and possible duplicates', () => {
  it('matches an existing person by address + name, and fills blanks only (never overwrites)', async () => {
    const jane = await mkPerson({ first_name: 'Jane', last_name: 'Doe' }); // no birth year, not a player
    await mkAddress(jane.id, EMAILS.jane);
    const up = await upload(`${HEAD}\nP1,Jane,Doe,1984,y,${EMAILS.jane},,,,,,\n`);
    expect(up.body.preview.counts).toMatchObject({ people_created: 0, people_matched: 1, people_filled: 1, rows_possible_duplicate: 0, addresses_created: 0 });
    await applyAll(up.body.data.id);
    const p = (await db.store().query(`SELECT birth_year, is_player, first_name FROM people WHERE id = $1`, [jane.id])).rows[0];
    expect(p).toMatchObject({ birth_year: 1984, is_player: true, first_name: 'Jane' });

    // a different year in the file does not overwrite the year, and is not the same person
    const again = await upload(`${HEAD}\nP1,Jane,Doe,1990,,,,,,,,\n`);
    expect(again.body.preview.counts.people_matched).toBe(0);
    expect((await db.store().query(`SELECT birth_year FROM people WHERE id = $1`, [jane.id])).rows[0].birth_year).toBe(1984);
  });

  it('same name, different address: a possible duplicate that blocks apply until a person answers', async () => {
    const jane = await mkPerson({ first_name: 'Jane', last_name: 'Doe', birth_year: 1984 });
    await mkAddress(jane.id, EMAILS.jane);
    const up = await upload(`${HEAD}\nP1,Jane,Doe,1984,,other.jane@example.net,,,,,,\n`);
    const id = up.body.data.id;
    const p = (await preview(id)).body.data;
    expect(p.counts).toMatchObject({ rows_possible_duplicate: 1, people_created: 0 });
    expect(p.can_apply).toBe(false);
    expect(p.possible_duplicates[0].candidates[0]).toMatchObject({ kind: 'existing', person_id: jane.id });
    const blocked = await apply(id, { plan_hash: p.plan_hash });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('UNRESOLVED_DUPLICATES');

    // an answer must be one of the candidates
    const bad = await api().post(`/imports/${id}/resolve`).set(manager()).send({ decisions: [{ row_no: 1, action: 'merge', person_id: '99999999-9999-4999-8999-999999999999' }] });
    expect(bad.status).toBe(422);

    const ok = await api().post(`/imports/${id}/resolve`).set(manager()).send({ decisions: [{ row_no: 1, action: 'merge', person_id: jane.id }] });
    expect(ok.status).toBe(200);
    expect(ok.body.data.counts).toMatchObject({ rows_possible_duplicate: 0, people_created: 0, address_links_created: 1, addresses_created: 1 });
    const { r } = await applyAll(id);
    expect(r.body.data.matches_preview).toBe(true);
    expect(await countRows(db.store(), 'people')).toBe(1);
    expect(await countRows(db.store(), 'person_contact_points', `person_id = '${jane.id}'`)).toBe(2);
  });

  it('"new person" is also an answer, and a cleared answer asks again', async () => {
    const jane = await mkPerson({ first_name: 'Jane', last_name: 'Doe', birth_year: 1984 });
    const id = (await upload(`${HEAD}\nP1,Jane,Doe,1984,,x.jane@example.net,,,,,,\n`)).body.data.id;
    const r1 = await api().post(`/imports/${id}/resolve`).set(manager()).send({ decisions: [{ row_no: 1, action: 'new' }] });
    expect(r1.body.data.counts).toMatchObject({ rows_possible_duplicate: 0, people_created: 1 });
    const r2 = await api().post(`/imports/${id}/resolve`).set(manager()).send({ decisions: [{ row_no: 1, action: 'clear' }] });
    expect(r2.body.data.counts.rows_possible_duplicate).toBe(1);
    await api().post(`/imports/${id}/resolve`).set(manager()).send({ decisions: [{ row_no: 1, action: 'new' }] });
    await applyAll(id);
    expect(await countRows(db.store(), 'people')).toBe(2);
    void jane;
  });

  it('the same child twice in the file: flagged, rows that depend on it wait, merge makes one person', async () => {
    const csv = [
      HEAD,
      'K1,Joey,Doe,2015,y,,,,,,,',
      'K2,Joey,Doe,2015,y,joey.doe@example.org,,,,y,,',
      'P1,Jane,Doe,1984,n,jane.doe@example.com,,K2:parent,all,n,,',
    ].join('\n');
    const up = await upload(csv);
    const id = up.body.data.id;
    expect(up.body.preview.counts).toMatchObject({ rows_possible_duplicate: 1, rows_blocked: 1, rows_ok: 1 });
    expect(up.body.preview.possible_duplicates[0]).toMatchObject({ row_no: 2, candidates: [{ kind: 'row', row_no: 1 }] });
    const r = await api().post(`/imports/${id}/resolve`).set(manager()).send({ decisions: [{ row_no: 2, action: 'merge', merge_row: 1 }] });
    expect(r.body.data.counts).toMatchObject({ rows_ok: 3, people_created: 2, relationships_created: 1, recipient_links_created: 2 }); // Jane -> Joey, Joey's own address
    await applyAll(id);
    expect(await countRows(db.store(), 'people')).toBe(2);
    expect(await countRows(db.store(), 'player_recipients')).toBe(2);
  });

  it('a UUID ref means an existing person, and an unknown UUID is an error; related_to can name a known player as "First Last|year"', async () => {
    const joey = await mkPerson(FAMILY.joey);
    const csv = [
      HEAD,
      `${joey.id},Joey,Doe,,,,,,,,,`,
      'P1,Jane,Doe,1984,n,jane.doe@example.com,,Joey Doe|2015:parent,all,n,,',
      '99999999-9999-4999-8999-999999999999,Jo,Doe,,,,,,,,,',
    ].join('\n');
    const up = await upload(csv);
    expect(up.body.preview.counts).toMatchObject({ rows_ok: 2, rows_error: 1, people_created: 1, relationships_created: 1, recipient_links_created: 1 });
    await applyAll(up.body.data.id, { skip_error_rows: true });
    expect(await countRows(db.store(), 'person_relationships', `player_id = '${joey.id}'`)).toBe(1);
  });
});

describe('additive only', () => {
  it('does not add back an address staff removed, a relationship or a link staff ended', async () => {
    const first = await upload(JOEY_FAMILY);
    await applyAll(first.body.data.id);
    const s = db.store();
    const jane = (await s.query(`SELECT id FROM people WHERE first_name = 'Jane'`)).rows[0].id;
    const john = (await s.query(`SELECT id FROM people WHERE first_name = 'John'`)).rows[0].id;
    const workPcp = (await s.query(`SELECT p.id FROM person_contact_points p JOIN contact_points c ON c.id = p.contact_point_id WHERE c.address_norm = 'jane.work@example.org'`)).rows[0].id;
    expect((await api().delete(`/people/${jane}/addresses/${workPcp}?reason=changed`).set(manager())).status).toBe(200);
    const johnRel = (await s.query(`SELECT id FROM person_relationships WHERE contact_id = $1`, [john])).rows[0].id;
    expect((await api().post(`/relationships/${johnRel}/end`).set(manager()).send({ end_reason: 'requested' })).status).toBe(200);
    const before = await snapshot();

    const second = await upload(JOEY_FAMILY);
    expect(second.body.preview.counts).toMatchObject({ people_created: 0, address_links_created: 0, relationships_created: 0, recipient_links_created: 0 });
    const codes = (await preview(second.body.data.id, '?all=true')).body.data.rows.flatMap((r: any) => r.warnings.map((w: any) => w.code));
    expect(codes).toEqual(expect.arrayContaining(['ADDRESS_REMOVED_SKIP', 'RELATIONSHIP_ENDED_SKIP']));
    await applyAll(second.body.data.id);
    expect(await snapshot()).toEqual(before);
  });
});

describe('undo', () => {
  it('lists what the import made, then closes it without deleting anything', async () => {
    const id = (await upload(JOEY_FAMILY)).body.data.id;
    await applyAll(id);
    const list = await api().get(`/imports/${id}/changes?limit=500`).set(manager());
    const by = (e: string) => list.body.data.filter((c: any) => c.entity === e).length;
    expect([by('person'), by('contact_point'), by('person_contact_point'), by('relationship'), by('player_recipient')]).toEqual([3, 4, 4, 2, 4]);

    const people = await countRows(db.store(), 'people');
    const u = await api().post(`/imports/${id}/undo`).set(manager()).send({});
    expect(u.body.data).toMatchObject({ done: true, status: 'undone' });
    expect(await countRows(db.store(), 'people')).toBe(people); // nothing deleted
    expect(await countRows(db.store(), 'people', `status = 'archived'`)).toBe(3);
    expect(await countRows(db.store(), 'player_recipients', 'ended_on IS NULL')).toBe(0);
    expect(await countRows(db.store(), 'person_relationships', 'ended_on IS NULL')).toBe(0);
    expect(await countRows(db.store(), 'person_contact_points', 'removed_at IS NULL')).toBe(0);
    expect(await countRows(db.store(), 'mail_import_changes', 'undone_at IS NULL')).toBe(0);
    expect((await api().post(`/imports/${id}/undo`).set(manager()).send({})).status).toBe(409);

    // and the same file can be imported again as new people
    const again = await upload(JOEY_FAMILY);
    expect(again.body.preview.counts).toMatchObject({ people_created: 3, relationships_created: 2, recipient_links_created: 4 });
  });
});

describe('a file of 1,000 rows', () => {
  it('uploads, previews and applies quickly, and apply equals the preview', async () => {
    const F = ['Joey', 'Jane', 'John', 'Jamie', 'Janet', 'Jo', 'Riley', 'Robin'];
    const L = ['Doe', 'Roe'];
    const rows = [HEAD];
    for (let i = 0; i < 1000; i++) {
      const player = i % 5 === 0;
      const rel = !player && i % 5 === 1 ? `R${i - 1}:parent` : '';
      rows.push(`R${i},${F[i % 8]},${L[(i >> 3) & 1]},${1950 + (i >> 4)},${player ? 'y' : 'n'},p${i}@example.com,,${rel},all,${player ? 'y' : 'n'},,`);
    }
    const t0 = Date.now();
    const up = await upload(rows.join('\n'));
    const tUpload = Date.now() - t0;
    expect(up.status).toBe(201);
    expect(up.body.preview.counts).toMatchObject({ rows_ok: 1000, rows_error: 0, rows_possible_duplicate: 0, people_created: 1000, relationships_created: 200, recipient_links_created: 400 });
    const t1 = Date.now();
    const p = await preview(up.body.data.id);
    const tPreview = Date.now() - t1;
    const t2 = Date.now();
    const { r } = await applyAll(up.body.data.id, { time_budget_ms: 25000 });
    const tApply = Date.now() - t2;
    // on in-memory Postgres. A regression guard, not a promise for DSQL.
    expect(tUpload).toBeLessThan(10_000);
    expect(tPreview).toBeLessThan(5_000);
    expect(tApply).toBeLessThan(25_000);
    expect(r.body.data.done).toBe(true);
    expect(r.body.data.matches_preview).toBe(true);
    expect(pick(r.body.data.applied_counts)).toEqual(pick(p.body.data.counts));
    expect(await countRows(db.store(), 'people')).toBe(1000);
    // eslint-disable-next-line no-console
    console.log(`1000 rows: upload ${tUpload} ms, preview ${tPreview} ms, apply ${tApply} ms`);
  }, 60_000);
});
