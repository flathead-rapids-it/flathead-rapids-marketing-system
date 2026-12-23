import { api, countRows, mkFamily, mkPerson, mkRelationship } from '../helpers/api';
import { as, manager, STAFF_OID } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { EMAILS, FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-13T12:00:00Z');

describe('people', () => {
  it('creates a person, records who did it, and writes an audit row', async () => {
    const p = await mkPerson(FAMILY.joey);
    expect(p).toMatchObject({ first_name: 'Joey', last_name: 'Doe', is_player: true, status: 'active', birth_year: 2015, created_by: STAFF_OID });
    const audit = (await api().get(`/people/${p.id}/audit`).set(manager())).body.data;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity: 'person', action: 'create', actor: STAFF_OID, person_id: p.id });
  });

  it('has no age rule: a player with no birth year, and a player born long ago, are both fine', async () => {
    expect((await api().post('/people').set(manager()).send({ first_name: 'Jamie', last_name: 'Doe', is_player: true })).status).toBe(201);
    expect((await api().post('/people').set(manager()).send({ first_name: 'Jo', last_name: 'Doe', is_player: true, birth_year: 1950 })).status).toBe(201);
  });

  it.each([
    [{ last_name: 'Doe' }],
    [{ first_name: 'Joey' }],
    [{ first_name: 'Joey', last_name: 'Doe', birth_year: '2015' }],
    [{ first_name: 'Joey', last_name: 'Doe', is_player: 'yes' }],
    [{ first_name: 'Joey', last_name: 'Doe', status: 'merged' }],
    [{ first_name: 'Joey', last_name: 'Doe', surprise: 1 }],
    [{ first_name: 'Joey', last_name: 'Doe', consent_player_id: 'nope' }],
  ])('refuses bad input %j', async (body) => {
    expect((await api().post('/people').set(manager()).send(body)).status).toBe(400);
  });

  it('refuses a body that is not JSON', async () => {
    const r = await api().post('/people').set(manager()).set('Content-Type', 'application/json').send('{oops');
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('BAD_REQUEST');
  });

  it('lists with search, filters and paging; merged people are hidden', async () => {
    await mkPerson(FAMILY.joey);
    await mkPerson(FAMILY.jane);
    await mkPerson(FAMILY.riley);
    expect((await api().get('/people').set(manager())).body.data).toHaveLength(3);
    expect((await api().get('/people?q=roe').set(manager())).body.data.map((p: any) => p.first_name)).toEqual(['Riley']);
    expect((await api().get('/people?is_player=true').set(manager())).body.data).toHaveLength(2);
    expect((await api().get('/people?limit=1&offset=1').set(manager())).body.data).toHaveLength(1);
    expect((await api().get('/people?q=%25').set(manager())).body.data).toHaveLength(0); // a typed % is not a wildcard
    expect((await api().get('/people?status=bogus').set(manager())).status).toBe(400);
    await db.store().query(`UPDATE people SET status = 'merged' WHERE first_name = 'Jane'`);
    expect((await api().get('/people').set(manager())).body.data).toHaveLength(2);
    expect((await api().get('/people?status=merged').set(manager())).body.data).toHaveLength(1);
  });

  it('a name change keeps the old name in aka and in the audit log', async () => {
    const p = await mkPerson(FAMILY.jane);
    const r = await api().patch(`/people/${p.id}`).set(manager()).send({ last_name: 'Roe' });
    expect(r.status).toBe(200);
    expect(r.body.data.last_name).toBe('Roe');
    expect(r.body.data.aka).toEqual(['Jane Doe']);
    expect((await api().get('/people?q=Jane Doe').set(manager())).body.data).toHaveLength(1);
    const audit = (await api().get(`/people/${p.id}/audit`).set(manager())).body.data;
    expect(audit[0]).toMatchObject({ action: 'update', changes: { last_name: ['Doe', 'Roe'] } });
  });

  it('an edit that changes nothing writes no audit row', async () => {
    const p = await mkPerson(FAMILY.jane);
    await api().patch(`/people/${p.id}`).set(manager()).send({ first_name: 'Jane' });
    expect(await countRows(db.store(), 'people_audit_log')).toBe(1);
  });

  it('archiving is an archive action in the audit log', async () => {
    const p = await mkPerson(FAMILY.jane);
    await api().patch(`/people/${p.id}`).set(manager()).send({ status: 'archived' });
    const audit = (await api().get(`/people/${p.id}/audit`).set(manager())).body.data;
    expect(audit[0].action).toBe('archive');
  });

  it('refuses to set merged, and refuses to edit a merged person', async () => {
    const p = await mkPerson(FAMILY.jane);
    expect((await api().patch(`/people/${p.id}`).set(manager()).send({ status: 'merged' })).status).toBe(400);
    await db.store().query(`UPDATE people SET status = 'merged' WHERE id = $1`, [p.id]);
    const r = await api().patch(`/people/${p.id}`).set(manager()).send({ notes: 'x' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('PERSON_MERGED');
  });

  it('a person who died: their relationships and recipient links close the same day, the player is untouched', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.john.id, relation: 'parent' })).data;
    const r = await api().patch(`/people/${f.john.id}`).set(manager()).send({ status: 'deceased' });
    expect(r.status).toBe(200);
    expect(r.body.ended_relationships.map((x: any) => x.id)).toEqual([rel.id]);
    const closed = (await api().get(`/relationships/${rel.id}`).set(manager())).body.data;
    expect(closed).toMatchObject({ ended_on: '2026-12-13', end_reason: 'deceased' });
    expect((await api().get(`/players/${f.joey.id}/recipients?open=true`).set(manager())).body.data).toHaveLength(0);
    expect((await api().get(`/people/${f.joey.id}`).set(manager())).body.data.status).toBe('active');
  });

  it('GET one person gives addresses, both sides of relationships and open recipient links', async () => {
    const f = await mkFamily();
    await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    const joey = (await api().get(`/people/${f.joey.id}`).set(manager())).body.data;
    expect(joey.relationships.as_player).toHaveLength(1);
    expect(joey.recipients).toHaveLength(1);
    const jane = (await api().get(`/people/${f.jane.id}`).set(manager())).body.data;
    expect(jane.relationships.as_contact).toHaveLength(1);
    expect(jane.addresses.map((a: any) => a.address_norm)).toEqual([EMAILS.jane]);
  });

  it('404 for a person that does not exist, 400 for an id that is not a UUID', async () => {
    expect((await api().get('/people/99999999-9999-4999-8999-999999999999').set(manager())).status).toBe(404);
    expect((await api().get('/people/not-an-id').set(manager())).status).toBe(400);
    expect((await api().get(`/people/${"1' OR '1'='1"}`).set(manager())).status).toBe(400);
  });

  it('a second staff member is recorded as the one who edited', async () => {
    const p = await mkPerson(FAMILY.jane);
    const other = '22222222-2222-4222-8222-222222222222';
    await api().patch(`/people/${p.id}`).set(as('admin', other)).send({ notes: 'call after 5' });
    const row = (await db.store().query('SELECT updated_by FROM people WHERE id = $1', [p.id])).rows[0];
    expect(row.updated_by).toBe(other);
  });
});

describe('people lookup (the narrow read)', () => {
  it('returns only id, name, status and merged_into_id, and leaves unknown ids out', async () => {
    const joey = await mkPerson(FAMILY.joey);
    const r = await api().get(`/people/lookup?ids=${joey.id},3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e99`).set(manager());
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual([{ id: joey.id, first_name: 'Joey', last_name: 'Doe', status: 'active', merged_into_id: null }]);
  });

  it('?merged_into= lists the people merged into one person', async () => {
    const a = await mkPerson(FAMILY.joey);
    const b = await mkPerson({ ...FAMILY.joey });
    await db.store().query("UPDATE people SET status = 'merged', merged_into_id = $1 WHERE id = $2", [a.id, b.id]);
    const r = await api().get(`/people/lookup?merged_into=${a.id}`).set(manager());
    expect(r.body.data.map((x: any) => x.id)).toEqual([b.id]);
    expect((await api().get(`/people/lookup?merged_into=${b.id}`).set(manager())).body.data).toEqual([]);
    expect((await api().get('/people/lookup?merged_into=nope').set(manager())).status).toBe(400);
  });

  it('?merged_into= pages with limit and offset, in a stable order, so a full page is never taken for the whole list', async () => {
    const a = await mkPerson(FAMILY.joey);
    const kids = [];
    for (let i = 0; i < 5; i++) kids.push((await mkPerson({ ...FAMILY.joey })).id);
    for (const k of kids) await db.store().query("UPDATE people SET status = 'merged', merged_into_id = $1 WHERE id = $2", [a.id, k]);
    const p1 = await api().get(`/people/lookup?merged_into=${a.id}&limit=2`).set(manager());
    const p2 = await api().get(`/people/lookup?merged_into=${a.id}&limit=2&offset=2`).set(manager());
    const p3 = await api().get(`/people/lookup?merged_into=${a.id}&limit=2&offset=4`).set(manager());
    expect([p1, p2, p3].map((r) => r.body.data.length)).toEqual([2, 2, 1]);
    expect([...p1.body.data, ...p2.body.data, ...p3.body.data].map((x: any) => x.id)).toEqual([...kids].sort());
    expect(p1.body).toMatchObject({ limit: 2, offset: 0 });
  });

  it('refuses no ids, a bad id, more than 50, and a caller who is not staff', async () => {
    expect((await api().get('/people/lookup').set(manager())).status).toBe(400);
    expect((await api().get('/people/lookup?ids=nope').set(manager())).status).toBe(400);
    const many = Array.from({ length: 51 }, (_, i) => `3f2b8c1e-5d4a-4e9b-9c7a-${String(i).padStart(12, '0')}`).join(',');
    expect((await api().get(`/people/lookup?ids=${many}`).set(manager())).status).toBe(400);
    expect((await api().get('/people/lookup?ids=3f2b8c1e-5d4a-4e9b-9c7a-1a2b3c4d5e99')).status).toBe(401);
  });
});
