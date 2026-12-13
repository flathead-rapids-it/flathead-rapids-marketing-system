// Addresses, and the shared address rule: one family address is ONE contact_points row, many owners.
import { api, countRows, mkAddress, mkFamily, mkPerson, mkRelationship } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { EMAILS, FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-13T12:00:00Z');

describe('addresses', () => {
  it('normalizes the address (trim, lower case) and keeps what was typed', async () => {
    const p = await mkPerson(FAMILY.jane);
    const { data } = await mkAddress(p.id, '  Jane.Doe@Example.COM ');
    expect(data).toMatchObject({ channel: 'email', address: 'Jane.Doe@Example.COM', address_norm: 'jane.doe@example.com', state: 'unverified', shared: false });
  });

  it('refuses text that is not exactly one email address, and any channel but email', async () => {
    const p = await mkPerson(FAMILY.jane);
    for (const address of ['jane', 'a@example.com, b@example.com', '']) {
      expect((await api().post(`/people/${p.id}/addresses`).set(manager()).send({ address })).status).toBe(400);
    }
    const sms = await api().post(`/people/${p.id}/addresses`).set(manager()).send({ address: '+14065550123', channel: 'sms' });
    expect(sms.status).toBe(400);
    expect(sms.body.code).toBe('CHANNEL_NOT_ENABLED');
  });

  it('SHARED ADDRESS: two people on one address make one contact_points row and two links, each sees it is shared', async () => {
    const jane = await mkPerson(FAMILY.jane);
    const john = await mkPerson(FAMILY.john);
    const a = (await mkAddress(jane.id, EMAILS.family)).data;
    const b = (await mkAddress(john.id, 'DOE.Family@example.com')).data; // same address, different case
    expect(a.contact_point_id).toBe(b.contact_point_id);
    expect(a.id).not.toBe(b.id);
    expect(await countRows(db.store(), 'contact_points')).toBe(1);
    expect(await countRows(db.store(), 'person_contact_points')).toBe(2);
    const janeAddrs = (await api().get(`/people/${jane.id}/addresses`).set(manager())).body.data;
    expect(janeAddrs[0]).toMatchObject({ shared: true, shared_with_count: 1 });
  });

  it('SHARED ADDRESS: verifying it once verifies it for everyone on it (it is a fact about the address)', async () => {
    const jane = await mkPerson(FAMILY.jane);
    const john = await mkPerson(FAMILY.john);
    const a = (await mkAddress(jane.id, EMAILS.family)).data;
    const b = (await mkAddress(john.id, EMAILS.family)).data;
    const r = await api().patch(`/people/${jane.id}/addresses/${a.id}`).set(manager()).send({ verified_method: 'staff' });
    expect(r.body.data).toMatchObject({ state: 'verified', verified_method: 'staff' });
    const other = (await api().get(`/people/${john.id}/addresses`).set(manager())).body.data.find((x: any) => x.id === b.id);
    expect(other.state).toBe('verified');
  });

  it('SHARED ADDRESS: removing it from one person leaves the other on it', async () => {
    const jane = await mkPerson(FAMILY.jane);
    const john = await mkPerson(FAMILY.john);
    const a = (await mkAddress(jane.id, EMAILS.family)).data;
    await mkAddress(john.id, EMAILS.family);
    const r = await api().delete(`/people/${jane.id}/addresses/${a.id}?reason=changed`).set(manager());
    expect(r.status).toBe(200);
    expect(r.body.data.state).toBe('removed');
    const johnAddrs = (await api().get(`/people/${john.id}/addresses`).set(manager())).body.data;
    expect(johnAddrs).toHaveLength(1);
    expect(johnAddrs[0].shared).toBe(false);
    expect(await countRows(db.store(), 'contact_points')).toBe(1); // the address row stays (opt-outs belong to it)
  });

  it('the same person cannot add the same address twice (409)', async () => {
    const p = await mkPerson(FAMILY.jane);
    await mkAddress(p.id, EMAILS.jane);
    const r = await api().post(`/people/${p.id}/addresses`).set(manager()).send({ address: EMAILS.jane.toUpperCase() });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('ADDRESS_ALREADY_LINKED');
  });

  it('adding an address back after removing it reopens the same link, with an audit row', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane)).data;
    await api().delete(`/people/${p.id}/addresses/${a.id}?reason=data_fix`).set(manager());
    const again = (await mkAddress(p.id, EMAILS.jane)).data;
    expect(again.id).toBe(a.id);
    expect(again.state).toBe('unverified');
    const actions = (await api().get(`/people/${p.id}/audit`).set(manager())).body.data.map((x: any) => `${x.entity}:${x.action}`);
    expect(actions).toEqual(expect.arrayContaining(['person_email:reopen', 'person_email:end', 'email:create']));
  });

  it('at most one primary address per person', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane, { is_primary: true })).data;
    const b = (await mkAddress(p.id, 'jane.work@example.com', { is_primary: true, label: 'work' })).data;
    const rows = (await api().get(`/people/${p.id}/addresses`).set(manager())).body.data;
    expect(rows.filter((r: any) => r.is_primary).map((r: any) => r.id)).toEqual([b.id]);
    await api().patch(`/people/${p.id}/addresses/${a.id}`).set(manager()).send({ is_primary: true });
    const after = (await api().get(`/people/${p.id}/addresses`).set(manager())).body.data;
    expect(after.filter((r: any) => r.is_primary).map((r: any) => r.id)).toEqual([a.id]);
  });

  it('remove needs a reason from the list', async () => {
    const p = await mkPerson(FAMILY.jane);
    const a = (await mkAddress(p.id, EMAILS.jane)).data;
    expect((await api().delete(`/people/${p.id}/addresses/${a.id}`).set(manager())).status).toBe(400);
    expect((await api().delete(`/people/${p.id}/addresses/${a.id}?reason=whim`).set(manager())).status).toBe(400);
    expect((await api().delete(`/people/${p.id}/addresses/${a.id}?reason=requested`).set(manager())).status).toBe(200);
    expect((await api().delete(`/people/${p.id}/addresses/${a.id}?reason=requested`).set(manager())).status).toBe(409);
  });

  it('removing an address ends its recipient links the same day, and keeps the rows', async () => {
    const f = await mkFamily();
    await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    expect((await api().get(`/players/${f.joey.id}/recipients?open=true`).set(manager())).body.data).toHaveLength(1);
    const r = await api().delete(`/people/${f.jane.id}/addresses/${f.janeAddr.id}?reason=changed`).set(manager());
    expect(r.body.ended_recipients).toHaveLength(1);
    expect((await api().get(`/players/${f.joey.id}/recipients?open=true`).set(manager())).body.data).toHaveLength(0);
    const all = (await api().get(`/players/${f.joey.id}/recipients`).set(manager())).body.data;
    expect(all).toHaveLength(1);
    expect(all[0].ended_on).toBe('2026-12-13');
  });

  it('adding an address to a contact OFFERS the open relationships and links nothing by itself', async () => {
    const f = await mkFamily();
    const jamie = await mkPerson(FAMILY.jamie);
    await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', recipient_address_ids: [] });
    await mkRelationship({ player_id: jamie.id, contact_id: f.jane.id, relation: 'parent', recipient_address_ids: [] });
    const added = await mkAddress(f.jane.id, 'jane.work@example.com', { label: 'work' });
    expect(added.recipients).toEqual([]);
    expect(added.offer.open_relationships.map((o: any) => o.player_id).sort()).toEqual([f.joey.id, jamie.id].sort());
    expect(await countRows(db.store(), 'player_recipients')).toBe(0);
  });

  it('link_relationship_ids links the ticked ones, and each id is checked', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', recipient_address_ids: [] })).data;
    const otherRel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.john.id, relation: 'parent', recipient_address_ids: [] })).data;
    const bad = async (ids: unknown[]) => api().post(`/people/${f.jane.id}/addresses`).set(manager()).send({ address: 'jane.work@example.com', link_relationship_ids: ids });
    expect((await bad(['not-a-uuid'])).status).toBe(400);
    expect((await bad(['99999999-9999-4999-8999-999999999999'])).status).toBe(422);
    const wrongContact = await bad([otherRel.id]); // belongs to John
    expect(wrongContact.status).toBe(422);
    expect(wrongContact.body.code).toBe('RELATIONSHIP_OTHER_CONTACT');
    expect(await countRows(db.store(), 'person_contact_points', `person_id = '${f.jane.id}'`)).toBe(1); // the failed tries rolled back
    const ok = await bad([rel.id]);
    expect(ok.status).toBe(201);
    expect(ok.body.recipients).toHaveLength(1);
    expect(ok.body.offer.open_relationships).toEqual([]);
  });

  it('caps the addresses of one person', async () => {
    const p = await mkPerson(FAMILY.jane);
    for (let i = 0; i < 25; i++) await mkAddress(p.id, `jane.${i}@example.com`);
    const r = await api().post(`/people/${p.id}/addresses`).set(manager()).send({ address: 'one.too.many@example.com' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('TOO_MANY_ADDRESSES');
  });

  it('an address of a person that does not exist is 404; a link id under the wrong person is 404', async () => {
    expect((await api().post('/people/99999999-9999-4999-8999-999999999999/addresses').set(manager()).send({ address: EMAILS.jane })).status).toBe(404);
    const f = await mkFamily();
    expect((await api().patch(`/people/${f.john.id}/addresses/${f.janeAddr.id}`).set(manager()).send({ label: 'work' })).status).toBe(404);
    expect((await api().delete(`/people/${f.john.id}/addresses/${f.janeAddr.id}?reason=changed`).set(manager())).status).toBe(404);
  });
});
