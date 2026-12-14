// Staff routes: list and search, add, remove. Per address. Bounce and complaint rows are protected.
import { api, countRows, mkAddress, mkPerson } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { EMAILS, FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
const add = (body: Record<string, unknown>, who = manager()) => api().post('/suppressions').set(who).send(body);
const seed = (cp: string | null, norm: string, scope: string, source: string) =>
  db.store().query(`INSERT INTO mail_suppressions (channel, address_norm, contact_point_id, scope, source, reason_code) VALUES ('email', $1, $2, $3, $4, 'not_asked') RETURNING id`, [norm, cp, scope, source]).then((r) => r.rows[0].id as string);

describe('staff add', () => {
  it('stops marketing mail to an address, with a reason, and records who and when', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane)).data;
    const r = await add({ address: ' Jane.Doe@Example.com ', scope: 'marketing', reason_code: 'never_signed_up', reason_text: 'wrote to the office' });
    expect(r.status).toBe(201);
    const row = (await db.store().query('SELECT * FROM mail_suppressions')).rows[0];
    expect(row).toMatchObject({ address_norm: EMAILS.jane, contact_point_id: a.contact_point_id, scope: 'marketing', source: 'staff', reason_code: 'never_signed_up', reason_text: 'wrote to the office', set_by: '11111111-1111-4111-8111-111111111111' });
    const list = (await api().get(`/people/${p.id}/addresses`).set(manager())).body.data;
    expect(list[0].state).toBe('blocked');
  });

  it('works for an address no person has yet, and repeating it is 200 with one row', async () => {
    const first = await add({ address: 'someone@example.net', scope: 'all', reason_code: 'other' });
    expect(first.status).toBe(201);
    const again = await add({ address: 'someone@example.net', scope: 'all' });
    expect(again.status).toBe(200);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(1);
    expect(await countRows(db.store(), 'contact_points')).toBe(1);
  });

  it('is checked: bad address, bad scope, unknown field, bad reason', async () => {
    for (const body of [{ scope: 'all' }, { address: 'nope', scope: 'all' }, { address: EMAILS.jane, scope: 'some' }, { address: EMAILS.jane }, { address: EMAILS.jane, scope: 'all', x: 1 }, { address: EMAILS.jane, scope: 'all', reason_code: 'bored' }]) {
      expect((await add(body)).status).toBe(400);
    }
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
  });

  it('a volunteer cannot add', async () => {
    expect((await add({ address: EMAILS.jane, scope: 'all' }, as('volunteer'))).status).toBe(403);
  });
});

describe('list and search', () => {
  it('lists newest first with the people who own each address, and a shared address is one row with two names', async () => {
    const jane = await mkPerson(FAMILY.jane);
    const john = await mkPerson(FAMILY.john);
    const shared = (await mkAddress(jane.id, EMAILS.family)).data;
    await mkAddress(john.id, EMAILS.family);
    await seed(shared.contact_point_id, EMAILS.family, 'marketing', 'link');
    await seed(null, 'lone@example.net', 'all', 'bounce');
    const r = await api().get('/suppressions').set(manager());
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(2);
    const sharedRow = r.body.data.find((x: any) => x.address_norm === EMAILS.family);
    expect(sharedRow.address).toBe(EMAILS.family);
    expect(sharedRow.people.map((x: any) => x.first_name).sort()).toEqual(['Jane', 'John']);
    expect(r.body.data.find((x: any) => x.address_norm === 'lone@example.net').people).toEqual([]);
  });

  it('filters by scope and source, searches part of an address, and treats % and _ as text', async () => {
    await seed(null, 'a.one@example.com', 'marketing', 'link');
    await seed(null, 'b.two@example.com', 'all', 'bounce');
    await seed(null, 'c_three@example.com', 'marketing', 'staff');
    expect((await api().get('/suppressions?source=bounce').set(manager())).body.data.map((x: any) => x.address_norm)).toEqual(['b.two@example.com']);
    expect((await api().get('/suppressions?scope=marketing').set(manager())).body.total).toBe(2);
    expect((await api().get('/suppressions?q=TWO').set(manager())).body.total).toBe(1);
    expect((await api().get('/suppressions?q=%25').set(manager())).body.total).toBe(0);
    expect((await api().get('/suppressions?q=c_t').set(manager())).body.total).toBe(1);
    expect((await api().get('/suppressions?q=c%5F').set(manager())).body.total).toBe(1);
    expect((await api().get('/suppressions?scope=bad').set(manager())).status).toBe(400);
  });

  it('pages', async () => {
    for (const n of ['a', 'b', 'c']) await seed(null, `${n}@example.com`, 'marketing', 'link');
    const r = await api().get('/suppressions?limit=2&offset=2').set(manager());
    expect(r.body).toMatchObject({ total: 3, limit: 2, offset: 2 });
    expect(r.body.data).toHaveLength(1);
  });

  it('one row shows its history', async () => {
    const p = await mkPerson(FAMILY.jane);
    await mkAddress(p.id, EMAILS.jane);
    const id = (await add({ address: EMAILS.jane, scope: 'marketing' })).body.data.id;
    const r = await api().get(`/suppressions/${id}`).set(manager());
    expect(r.status).toBe(200);
    expect(r.body.data.events.map((e: any) => e.event)).toEqual(['staff_added']);
    expect((await api().get('/suppressions/99999999-9999-4999-8999-999999999999').set(manager())).status).toBe(404);
    expect((await api().get('/suppressions/nope').set(manager())).status).toBe(400);
  });
});

describe('staff remove (admin only)', () => {
  it('removes a link, one-click or staff row and keeps the history', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane)).data;
    for (const source of ['link', 'one_click', 'staff']) {
      const id = await seed(a.contact_point_id, EMAILS.jane, 'marketing', source);
      expect((await api().delete(`/suppressions/${id}`).set(as('admin'))).status).toBe(204);
      expect(await countRows(db.store(), 'mail_suppressions')).toBe(0);
    }
    expect(await countRows(db.store(), 'mail_contact_events', `event = 'staff_removed'`)).toBe(3);
  });

  it('refuses a bounce and a complaint with 409 PROTECTED_SOURCE, and the row stays', async () => {
    for (const source of ['bounce', 'complaint']) {
      const id = await seed(null, `${source}@example.com`, 'all', source);
      const r = await api().delete(`/suppressions/${id}`).set(as('admin'));
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('PROTECTED_SOURCE');
    }
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(2);
  });

  it('a marketing manager gets 403, an unknown id 404', async () => {
    const id = await seed(null, 'x@example.com', 'marketing', 'link');
    expect((await api().delete(`/suppressions/${id}`).set(manager())).status).toBe(403);
    expect((await api().delete('/suppressions/99999999-9999-4999-8999-999999999999').set(as('admin'))).status).toBe(404);
    expect(await countRows(db.store(), 'mail_suppressions')).toBe(1);
  });
});

describe('address state on the people routes', () => {
  it('shows bounced, complained, blocked and opted_out, worst first, and the rows', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane)).data;
    const state = async () => (await api().get(`/people/${p.id}/addresses`).set(manager())).body.data[0];
    expect((await state()).state).toBe('unverified');
    await seed(a.contact_point_id, EMAILS.jane, 'marketing', 'link');
    expect((await state()).state).toBe('opted_out');
    await seed(a.contact_point_id, EMAILS.jane, 'all', 'complaint');
    expect((await state()).state).toBe('complained');
    await db.store().query(`UPDATE mail_suppressions SET source = 'bounce' WHERE source = 'complaint'`);
    const s = await state();
    expect(s.state).toBe('bounced');
    expect(s.suppressions.map((x: any) => x.source).sort()).toEqual(['bounce', 'link']);
  });

  it('a removed address says removed', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane)).data;
    await seed(a.contact_point_id, EMAILS.jane, 'marketing', 'link');
    await api().delete(`/people/${p.id}/addresses/${a.id}?reason=changed`).set(manager());
    const r = (await api().get(`/people/${p.id}/addresses?include_removed=true`).set(manager())).body.data[0];
    expect(r.state).toBe('removed');
  });
});
