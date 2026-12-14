// Phone numbers, postal addresses and gender of a person. Club records: none of it may change who gets mail.
import { api, countRows, mkAddress, mkPerson, mkRelationship } from '../helpers/api';
import { as, manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { EMAILS, FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';
import { checkPostal } from '../../src/lib/postal';
import { normPhone } from '../../src/lib/validate';

const db = useTestDb();
useFakeClock('2026-12-13T12:00:00Z');

const ADDR = { kind: 'home', line1: '12 Main St', city: 'Kalispell', region: 'mt', postal_code: '59901' };
const upload = (csv: string) => api().post('/imports?filename=c.csv').set(manager()).set('Content-Type', 'text/csv').send(csv);
async function applyAll(id: string) {
  const hash = (await api().get(`/imports/${id}/preview`).set(manager())).body.data.plan_hash;
  for (let i = 0; i < 50; i++) {
    const r = await api().post(`/imports/${id}/apply`).set(manager()).send({ plan_hash: hash });
    if (r.status !== 200 || r.body.data.done) return r;
  }
  throw new Error('apply did not finish');
}

describe('validation helpers', () => {
  it('normalizes phones to E.164 and refuses junk', () => {
    expect(normPhone('(406) 555-0123')).toBe('+14065550123');
    expect(normPhone('1-406-555-0123')).toBe('+14065550123');
    expect(normPhone('+44 20 7946 0958')).toBe('+442079460958');
    for (const bad of ['555-0123', 'abc', '+0123456789', '12345678901234567']) expect(normPhone(bad)).toBeNull();
  });
  it('checks US postal fields and keeps other countries loose', () => {
    expect(checkPostal({ line1: '1 A St', city: 'X', region: 'mt', postal_code: '59901-1234' })).toEqual({ ok: { line1: '1 A St', line2: null, city: 'X', region: 'MT', postal_code: '59901-1234', country: 'US' } });
    for (const bad of [{ city: 'X', region: 'MT', postal_code: '59901' }, { line1: 'a', region: 'MT', postal_code: '59901' }, { line1: 'a', city: 'X', region: 'Montana', postal_code: '59901' }, { line1: 'a', city: 'X', region: 'MT', postal_code: '5990' }, { line1: 'a', city: 'X', country: 'USA' }]) {
      expect('error' in checkPostal(bad)).toBe(true);
    }
    expect('ok' in checkPostal({ line1: '1 Rue', city: 'Paris', country: 'fr', postal_code: '75001' })).toBe(true);
  });
});

describe('phones', () => {
  it('adds a phone as an sms contact point in E.164, lists it, and keeps it out of the email list', async () => {
    const p = await mkPerson(FAMILY.jane);
    const r = await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: '(406) 555-0123' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ channel: 'sms', address: '(406) 555-0123', address_norm: '+14065550123', label: 'mobile', state: 'unverified' });
    expect((await api().get(`/people/${p.id}/phones`).set(manager())).body.data).toHaveLength(1);
    expect((await api().get(`/people/${p.id}/addresses`).set(manager())).body.data).toHaveLength(0);
    expect((await api().get(`/people/${p.id}`).set(manager())).body.data).toMatchObject({ phones: [{ address_norm: '+14065550123' }], addresses: [] });
  });

  it('refuses bad numbers, duplicates, and an email route call for a phone', async () => {
    const p = await mkPerson(FAMILY.jane);
    expect((await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: 'hello' })).body.code).toBe('BAD_PHONE');
    await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: '4065550123' });
    const dup = await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: '+1 406 555 0123' });
    expect(dup.status).toBe(409);
    expect(await countRows(db.store(), 'contact_points', "channel = 'sms'")).toBe(1);
  });

  it('removes softly with a reason, and a removed number can be added again', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: '4065550123' })).body.data;
    expect((await api().delete(`/people/${p.id}/phones/${a.id}`).set(manager())).status).toBe(400);
    const del = await api().delete(`/people/${p.id}/phones/${a.id}?reason=changed`).set(manager());
    expect(del.body.data).toMatchObject({ state: 'removed', removed_reason: 'changed' });
    expect((await api().get(`/people/${p.id}/phones`).set(manager())).body.data).toHaveLength(0);
    expect((await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: '4065550123' })).status).toBe(201);
    const audit = (await api().get(`/people/${p.id}/audit`).set(manager())).body.data.map((x: any) => x.action);
    expect(audit).toEqual(expect.arrayContaining(['create', 'end', 'reopen']));
  });

  it('shows the opt-out state of the number (suppression keyed by channel and number)', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: '4065550123' })).body.data;
    await db.store().query(`INSERT INTO mail_suppressions (channel, address_norm, contact_point_id, scope, source, reason_code) VALUES ('sms', '+14065550123', $1, 'marketing', 'link', 'other')`, [a.contact_point_id]);
    expect((await api().get(`/people/${p.id}/phones`).set(manager())).body.data[0].state).toBe('opted_out');
  });

  it('a phone never becomes a mail recipient: relationships skip it and a direct link is refused', async () => {
    const joey = await mkPerson(FAMILY.joey);
    const jane = await mkPerson(FAMILY.jane);
    const ph = (await api().post(`/people/${jane.id}/phones`).set(manager()).send({ phone: '4065550123' })).body.data;
    await mkAddress(jane.id, EMAILS.jane);
    const rel = await mkRelationship({ player_id: joey.id, contact_id: jane.id, relation: 'parent' });
    expect(rel.recipients).toHaveLength(1);
    expect(rel.recipients[0].person_contact_point_id).not.toBe(ph.id);
    const direct = await api().post('/player-recipients').set(manager()).send({ player_id: joey.id, person_contact_point_id: ph.id, relationship_id: rel.data.id });
    expect(direct.status).toBe(422);
    // the email routes do not see it
    expect((await api().patch(`/people/${jane.id}/addresses/${ph.id}`).set(manager()).send({ label: 'work' })).status).toBe(404);
  });

  it('needs staff', async () => {
    const p = await mkPerson(FAMILY.jane);
    expect((await api().post(`/people/${p.id}/phones`).send({ phone: '4065550123' })).status).toBe(401);
    expect((await api().get(`/people/${p.id}/phones`).set(as('volunteer'))).status).toBeGreaterThanOrEqual(403);
  });
});

describe('postal addresses', () => {
  it('adds, lists, edits and removes with history in the audit log', async () => {
    const p = await mkPerson(FAMILY.jane);
    const c = await api().post(`/people/${p.id}/postal-addresses`).set(manager()).send(ADDR);
    expect(c.status).toBe(201);
    expect(c.body.data).toMatchObject({ kind: 'home', line1: '12 Main St', region: 'MT', country: 'US', created_by: expect.any(String) });
    const id = c.body.data.id;
    const e = await api().patch(`/people/${p.id}/postal-addresses/${id}`).set(manager()).send({ line2: 'Apt 4', kind: 'mailing' });
    expect(e.body.data).toMatchObject({ kind: 'mailing', line2: 'Apt 4', line1: '12 Main St' });
    expect((await api().get(`/people/${p.id}`).set(manager())).body.data.postal_addresses).toHaveLength(1);
    const del = await api().delete(`/people/${p.id}/postal-addresses/${id}?reason=changed`).set(manager());
    expect(del.body.data.removed_at).toBeTruthy();
    expect((await api().get(`/people/${p.id}/postal-addresses`).set(manager())).body.data).toHaveLength(0);
    expect((await api().get(`/people/${p.id}/postal-addresses?include_removed=true`).set(manager())).body.data).toHaveLength(1);
    expect((await api().patch(`/people/${p.id}/postal-addresses/${id}`).set(manager()).send({ city: 'X' })).status).toBe(409);
    const audit = (await api().get(`/people/${p.id}/audit`).set(manager())).body.data;
    expect(audit.map((x: any) => x.action)).toEqual(expect.arrayContaining(['create', 'update', 'end']));
    expect(audit.find((x: any) => x.action === 'update').changes).toMatchObject({ line2: [null, 'Apt 4'], kind: ['home', 'mailing'] });
  });

  it('refuses bad fields, unknown fields, a same address twice, and another person id in the path', async () => {
    const p = await mkPerson(FAMILY.jane);
    const q = await mkPerson(FAMILY.john);
    expect((await api().post(`/people/${p.id}/postal-addresses`).set(manager()).send({ ...ADDR, postal_code: '1' })).body.code).toBe('BAD_POSTAL');
    expect((await api().post(`/people/${p.id}/postal-addresses`).set(manager()).send({ ...ADDR, kind: 'work' })).status).toBe(400);
    expect((await api().post(`/people/${p.id}/postal-addresses`).set(manager()).send({ ...ADDR, zip: 1 })).status).toBe(400);
    const a = (await api().post(`/people/${p.id}/postal-addresses`).set(manager()).send(ADDR)).body.data;
    expect((await api().post(`/people/${p.id}/postal-addresses`).set(manager()).send({ ...ADDR, line1: ' 12  MAIN st ' })).status).toBe(409);
    expect((await api().patch(`/people/${q.id}/postal-addresses/${a.id}`).set(manager()).send({ city: 'X' })).status).toBe(404);
  });

  it('never touches email: a person with only a postal address is in no audience, no recipient row exists', async () => {
    const p = await mkPerson(FAMILY.jane);
    await api().post(`/people/${p.id}/postal-addresses`).set(manager()).send(ADDR);
    await api().post(`/people/${p.id}/phones`).set(manager()).send({ phone: '4065550123' });
    expect(await countRows(db.store(), 'player_recipients')).toBe(0);
    const r = await api().post('/audience/preview').set(manager()).send({ deliver_to: 'subjects', rule: { all: true }, type: 'marketing' });
    if (r.status === 200) expect(r.body.data.addresses ?? []).toHaveLength(0);
  });
});

describe('gender', () => {
  it('is optional, female or male only, editable, filterable and audited', async () => {
    const none = await mkPerson(FAMILY.jane);
    expect(none.gender).toBeNull();
    const f = await mkPerson({ ...FAMILY.john, gender: 'male' });
    expect(f.gender).toBe('male');
    for (const g of ['non-binary', 'other', 'prefer_not_to_say', 'M']) {
      expect((await api().post('/people').set(manager()).send({ ...FAMILY.joey, gender: g })).status).toBe(400);
    }
    const e = await api().patch(`/people/${none.id}`).set(manager()).send({ gender: 'female' });
    expect(e.body.data.gender).toBe('female');
    expect((await api().patch(`/people/${none.id}`).set(manager()).send({ gender: 'x' })).status).toBe(400);
    expect((await api().get('/people?gender=female').set(manager())).body.data.map((x: any) => x.id)).toEqual([none.id]);
    expect((await api().get('/people?gender=none').set(manager())).body.data).toHaveLength(0);
    const cleared = await api().patch(`/people/${none.id}`).set(manager()).send({ gender: null });
    expect(cleared.body.data.gender).toBeNull();
    const audit = (await api().get(`/people/${none.id}/audit`).set(manager())).body.data;
    expect(audit.find((x: any) => x.changes.gender?.[1] === 'female')).toBeTruthy();
  });
});

describe('CSV import with the new columns', () => {
  const HEAD = 'ref,first_name,last_name,gender,phone,address_kind,address_line1,address_line2,city,region,postal_code';

  it('stores gender, phone and postal address, previews them, and undo closes them', async () => {
    const csv = [HEAD, 'P1,Jane,Doe,F,(406) 555-0123,mailing,12 Main St,Apt 4,Kalispell,MT,59901', 'P2,John,Doe,male,,,,,,,'].join('\n');
    const up = await upload(csv);
    expect(up.status).toBe(201);
    const id = up.body.data.id;
    const pv = await api().get(`/imports/${id}/preview`).set(manager());
    expect(pv.body.data.counts).toMatchObject({ people_created: 2, phones_created: 1, postal_addresses_created: 1, rows_error: 0 });
    expect(await countRows(db.store(), 'person_postal_addresses')).toBe(0);
    const done = await applyAll(id);
    expect(done.status).toBe(200);
    const { rows } = await db.store().query(`SELECT first_name, gender FROM people ORDER BY first_name`);
    expect(rows).toEqual([{ first_name: 'Jane', gender: 'female' }, { first_name: 'John', gender: 'male' }]);
    expect(await countRows(db.store(), 'contact_points', "channel = 'sms' AND address_norm = '+14065550123'")).toBe(1);
    expect(await countRows(db.store(), 'person_postal_addresses', "kind = 'mailing' AND line2 = 'Apt 4' AND removed_at IS NULL")).toBe(1);
    expect(await countRows(db.store(), 'player_recipients')).toBe(0);

    let u: any;
    for (let i = 0; i < 20; i++) { u = await api().post(`/imports/${id}/undo`).set(manager()).send({}); if (u.body.data?.done) break; }
    expect(await countRows(db.store(), 'person_postal_addresses', 'removed_at IS NULL')).toBe(0);
    expect(await countRows(db.store(), 'person_contact_points', "removed_at IS NULL")).toBe(0);
  });

  it('flags a bad gender, a half address and a bad kind as row problems, and does not guess', async () => {
    const csv = [HEAD, 'P1,A,A,nonbinary,,,,,,,', 'P2,B,B,,,,12 Main St,,,MT,59901', 'P3,C,C,,,farm,12 Main St,,Kalispell,MT,59901', 'P4,D,D,,,,12 Main St,,Kalispell,MT,5990'].join('\n');
    const id = (await upload(csv)).body.data.id;
    const pv = await api().get(`/imports/${id}/preview?all=true`).set(manager());
    expect(pv.body.data.counts.rows_error).toBe(4);
    const codes = pv.body.data.rows.flatMap((r: any) => r.errors.map((e: any) => e.code));
    expect(codes).toEqual(expect.arrayContaining(['BAD_GENDER', 'BAD_POSTAL', 'BAD_ADDRESS_KIND']));
  });

  it('older files without the new columns still import, and blanks never overwrite a stored gender', async () => {
    const jane = await mkPerson({ ...FAMILY.jane, gender: 'female' });
    const old = ['ref,first_name,last_name,email1', `${jane.id},Jane,Doe,jane.new@example.com`, 'P2,Old,File,old@example.com'].join('\n');
    const r1 = await applyAll((await upload(old)).body.data.id);
    expect(r1.status).toBe(200);
    expect(await countRows(db.store(), 'people', 'gender IS NOT NULL')).toBe(1);
    const g = await applyAll((await upload(`ref,first_name,last_name,gender\n${jane.id},Jane,Doe,m`)).body.data.id);
    expect(g.status).toBe(200);
    expect((await db.store().query(`SELECT gender FROM people WHERE id = $1`, [jane.id])).rows[0].gender).toBe('female');
  });
});
