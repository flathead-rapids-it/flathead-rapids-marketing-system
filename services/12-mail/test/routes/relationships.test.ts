// Relationships and recipient links: every id is checked, the open-row rule, history is never deleted.
import { api, countRows, mkAddress, mkFamily, mkPerson, mkRelationship } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { EMAILS, FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
const clock = useFakeClock('2026-12-13T12:00:00Z');
const NOWHERE = '99999999-9999-4999-8999-999999999999';
const post = (url: string, body: unknown) => api().post(url).set(manager()).send(body as object);

describe('creating a relationship', () => {
  it('links a parent to a player, sets who and when, and links every current address of the parent', async () => {
    const f = await mkFamily();
    await mkAddress(f.jane.id, 'jane.work@example.com', { label: 'work' });
    const { data, recipients } = await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    expect(data).toMatchObject({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', started_on: '2026-12-13', ended_on: null, set_by: '11111111-1111-4111-8111-111111111111' });
    expect(recipients).toHaveLength(2);
    expect(recipients.every((r: any) => r.relationship_id === data.id && r.started_on === '2026-12-13')).toBe(true);
  });

  it('an untick: recipient_address_ids picks fewer addresses, [] picks none', async () => {
    const f = await mkFamily();
    const second = (await mkAddress(f.jane.id, 'jane.work@example.com')).data;
    const one = await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', recipient_address_ids: [second.id] });
    expect(one.recipients.map((r: any) => r.person_contact_point_id)).toEqual([second.id]);
    const none = await mkRelationship({ player_id: f.joey.id, contact_id: f.john.id, relation: 'parent', recipient_address_ids: [] });
    expect(none.recipients).toEqual([]);
  });

  it('takes a past start date (history) and records the source', async () => {
    const f = await mkFamily();
    const { data } = await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', started_on: '2024-03-01', source: 'csv' });
    expect(data).toMatchObject({ started_on: '2024-03-01', source: 'csv' });
  });

  it('EACH ID IS CHECKED: unknown player, unknown contact, not a player, same person, bad ids, foreign address', async () => {
    const f = await mkFamily();
    const base = { player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' };
    const expectBad = async (body: object, status: number, code?: string) => {
      const r = await post('/relationships', body);
      expect([r.status, r.body.code]).toEqual([status, code ?? r.body.code]);
    };
    await expectBad({ ...base, player_id: NOWHERE }, 422, 'UNKNOWN_PLAYER');
    await expectBad({ ...base, contact_id: NOWHERE }, 422, 'UNKNOWN_CONTACT');
    await expectBad({ ...base, player_id: f.jane.id, contact_id: f.john.id }, 422, 'NOT_A_PLAYER'); // Jane is not marked as a player
    await expectBad({ ...base, contact_id: f.joey.id }, 400, 'SAME_PERSON');
    await expectBad({ ...base, player_id: 'nope' }, 400, 'BAD_ID');
    await expectBad({ ...base, contact_id: undefined }, 400);
    await expectBad({ ...base, relation: 'aunt' }, 400);
    await expectBad({ ...base, started_on: '2026-02-30' }, 400);
    await expectBad({ ...base, recipient_address_ids: [f.johnAddr.id] }, 422, 'ADDRESS_NOT_CONTACTS'); // John's address, Jane's relationship
    await expectBad({ ...base, recipient_address_ids: [NOWHERE] }, 422, 'ADDRESS_NOT_CONTACTS');
    // Nothing was left behind by the failed tries.
    expect(await countRows(db.store(), 'person_relationships')).toBe(0);
    expect(await countRows(db.store(), 'player_recipients')).toBe(0);
  });

  it('a merged or deceased person cannot be linked', async () => {
    const f = await mkFamily();
    await db.store().query(`UPDATE people SET status = 'deceased' WHERE id = $1`, [f.jane.id]);
    const r = await post('/relationships', { player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    expect([r.status, r.body.code]).toEqual([422, 'PERSON_NOT_USABLE']);
  });

  it('a guardian of many players, a player with many guardians, and two kinds of link for one pair', async () => {
    const f = await mkFamily();
    const jamie = await mkPerson(FAMILY.jamie);
    await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    await mkRelationship({ player_id: jamie.id, contact_id: f.jane.id, relation: 'parent' });
    await mkRelationship({ player_id: f.joey.id, contact_id: f.john.id, relation: 'parent' });
    await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'guardian' });
    expect(await countRows(db.store(), 'person_relationships')).toBe(4);
    expect((await api().get(`/relationships?contact_id=${f.jane.id}&open=true`).set(manager())).body.data).toHaveLength(3);
  });
});

describe('OPEN-ROW RULE', () => {
  it('no two open rows for the same player, contact and relation (409)', async () => {
    const f = await mkFamily();
    const first = await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    const r = await post('/relationships', { player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', started_on: '2026-12-20' });
    expect([r.status, r.body.code]).toEqual([409, 'RELATIONSHIP_ALREADY_OPEN']);
    expect(r.body.message).toContain(first.data.id);
    expect(await countRows(db.store(), 'person_relationships')).toBe(1);
    expect(await countRows(db.store(), 'player_recipients')).toBe(1);
  });

  it('after it is ended, a new row can open, and the old row stays as history', async () => {
    const f = await mkFamily();
    const first = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' })).data;
    const end = await post(`/relationships/${first.id}/end`, { end_reason: 'changed', ended_on: '2026-12-13' });
    expect(end.status).toBe(200);
    clock.advance(24 * 3600_000);
    const second = await post('/relationships', { player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    expect(second.status).toBe(201);
    expect(second.body.data.id).not.toBe(first.id);
    const all = (await api().get(`/relationships?player_id=${f.joey.id}`).set(manager())).body.data;
    expect(all.map((r: any) => r.ended_on).sort()).toEqual(['2026-12-13', null]);
  });

  it('a closed row is never re-opened: there is no route for it', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' })).data;
    await post(`/relationships/${rel.id}/end`, { end_reason: 'changed' });
    expect((await api().patch(`/relationships/${rel.id}`).set(manager()).send({ ended_on: null })).status).toBe(404);
    expect((await post(`/relationships/${rel.id}/end`, { end_reason: 'changed' })).status).toBe(409);
  });

  it('the same day again after ending is refused with a clear answer, not a crash', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' })).data;
    await post(`/relationships/${rel.id}/end`, { end_reason: 'data_fix' });
    const r = await post('/relationships', { player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    expect([r.status, r.body.code]).toEqual([409, 'RELATIONSHIP_SAME_DAY']);
  });

  it('recipient links: no two open rows for the same player, address and relationship', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' })).data;
    const r = await post('/player-recipients', { player_id: f.joey.id, person_contact_point_id: f.janeAddr.id, relationship_id: rel.id, started_on: '2026-12-20' });
    expect([r.status, r.body.code]).toEqual([409, 'RECIPIENT_ALREADY_OPEN']);
    expect(await countRows(db.store(), 'player_recipients')).toBe(1);
  });

  it('two parents on one address give two rows pointing at the same address (they collapse to one mail later)', async () => {
    const f = await mkFamily();
    const shared = (await mkAddress(f.jane.id, EMAILS.family)).data;
    const sharedJohn = (await mkAddress(f.john.id, EMAILS.family)).data;
    await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', recipient_address_ids: [shared.id] });
    await mkRelationship({ player_id: f.joey.id, contact_id: f.john.id, relation: 'parent', recipient_address_ids: [sharedJohn.id] });
    const rows = (await api().get(`/players/${f.joey.id}/recipients?open=true`).set(manager())).body.data;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r: any) => r.address_norm))).toEqual(new Set([EMAILS.family]));
    expect(new Set(rows.map((r: any) => r.owner_id))).toEqual(new Set([f.jane.id, f.john.id]));
  });
});

describe('ending a relationship', () => {
  it('closes its recipient links the same day, in one transaction, and leaves the contact and their other children alone', async () => {
    const f = await mkFamily();
    const jamie = await mkPerson(FAMILY.jamie);
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' })).data;
    await mkRelationship({ player_id: jamie.id, contact_id: f.jane.id, relation: 'parent' });
    clock.advance(3 * 24 * 3600_000);
    const r = await post(`/relationships/${rel.id}/end`, { end_reason: 'no_longer_involved' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ ended_on: '2026-12-16', end_reason: 'no_longer_involved', ended_by: '11111111-1111-4111-8111-111111111111' });
    expect(r.body.ended_recipients).toHaveLength(1);
    expect((await api().get(`/players/${f.joey.id}/recipients?open=true`).set(manager())).body.data).toHaveLength(0);
    expect((await api().get(`/players/${jamie.id}/recipients?open=true`).set(manager())).body.data).toHaveLength(1);
    expect((await api().get(`/people/${f.jane.id}/addresses`).set(manager())).body.data).toHaveLength(1);
  });

  it('refuses an end date before the start, a bad reason, and an unknown relationship', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', started_on: '2026-06-01' })).data;
    expect((await post(`/relationships/${rel.id}/end`, { end_reason: 'changed', ended_on: '2026-05-31' })).status).toBe(400);
    expect((await post(`/relationships/${rel.id}/end`, { end_reason: 'because I said so' })).status).toBe(400);
    expect((await post(`/relationships/${rel.id}/end`, {})).status).toBe(400);
    expect((await post(`/relationships/${NOWHERE}/end`, { end_reason: 'changed' })).status).toBe(404);
  });

  it('writes audit rows for the relationship and each link', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' })).data;
    await post(`/relationships/${rel.id}/end`, { end_reason: 'changed' });
    const audit = (await api().get(`/people/${f.joey.id}/audit`).set(manager())).body.data.map((a: any) => `${a.entity}:${a.action}`).sort();
    expect(audit).toEqual(['person:create', 'player_recipient:create', 'player_recipient:end', 'relationship:create', 'relationship:end']);
  });
});

describe('player recipient links', () => {
  it("the player's own address needs no relationship, but only the player's own address", async () => {
    const f = await mkFamily();
    const own = (await mkAddress(f.joey.id, EMAILS.joey)).data;
    const ok = await post('/player-recipients', { player_id: f.joey.id, person_contact_point_id: own.id });
    expect(ok.status).toBe(201);
    expect(ok.body.data.relationship_id).toBeNull();
    const notOwn = await post('/player-recipients', { player_id: f.joey.id, person_contact_point_id: f.janeAddr.id });
    expect([notOwn.status, notOwn.body.code]).toEqual([422, 'NOT_PLAYERS_ADDRESS']);
  });

  it('EACH ID IS CHECKED: player, address link, relationship', async () => {
    const f = await mkFamily();
    const jamie = await mkPerson(FAMILY.jamie);
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', recipient_address_ids: [] })).data;
    const johnRel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.john.id, relation: 'parent', recipient_address_ids: [] })).data;
    const ok = { player_id: f.joey.id, person_contact_point_id: f.janeAddr.id, relationship_id: rel.id };
    const check = async (body: object, status: number, code: string) => {
      const r = await post('/player-recipients', body);
      expect([r.status, r.body.code]).toEqual([status, code]);
    };
    await check({ ...ok, player_id: NOWHERE }, 422, 'UNKNOWN_PLAYER');
    await check({ ...ok, person_contact_point_id: NOWHERE }, 422, 'UNKNOWN_ADDRESS_LINK');
    await check({ ...ok, relationship_id: NOWHERE }, 422, 'UNKNOWN_RELATIONSHIP');
    await check({ ...ok, player_id: jamie.id }, 422, 'RELATIONSHIP_OTHER_PLAYER'); // the relationship is for Joey
    await check({ ...ok, relationship_id: johnRel.id }, 422, 'ADDRESS_NOT_CONTACTS'); // Jane's address under John's relationship
    await check({ ...ok, player_id: 'x' }, 400, 'BAD_ID');
    await check({ ...ok, person_contact_point_id: 7 }, 400, 'BAD_ID');
    expect((await post('/player-recipients', { ...ok, extra: 1 })).status).toBe(400);
    expect(await countRows(db.store(), 'player_recipients')).toBe(0);
    expect((await post('/player-recipients', ok)).status).toBe(201);
  });

  it('refuses a removed address and an ended relationship', async () => {
    const f = await mkFamily();
    const rel = (await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent', recipient_address_ids: [] })).data;
    const second = (await mkAddress(f.jane.id, 'jane.work@example.com')).data;
    await api().delete(`/people/${f.jane.id}/addresses/${second.id}?reason=changed`).set(manager());
    const removed = await post('/player-recipients', { player_id: f.joey.id, person_contact_point_id: second.id, relationship_id: rel.id });
    expect([removed.status, removed.body.code]).toEqual([422, 'ADDRESS_REMOVED']);
    await post(`/relationships/${rel.id}/end`, { end_reason: 'changed' });
    const ended = await post('/player-recipients', { player_id: f.joey.id, person_contact_point_id: f.janeAddr.id, relationship_id: rel.id });
    expect([ended.status, ended.body.code]).toEqual([422, 'RELATIONSHIP_ENDED']);
  });

  it('one link can be ended on its own (staff untick one address, history stays)', async () => {
    const f = await mkFamily();
    await mkAddress(f.jane.id, 'jane.work@example.com');
    const { recipients } = await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    expect(recipients).toHaveLength(2);
    const r = await post(`/player-recipients/${recipients[0].id}/end`, {});
    expect(r.status).toBe(200);
    expect(r.body.data.ended_on).toBe('2026-12-13');
    expect((await post(`/player-recipients/${recipients[0].id}/end`, {})).status).toBe(409);
    expect((await post(`/player-recipients/${NOWHERE}/end`, {})).status).toBe(404);
    expect((await api().get(`/players/${f.joey.id}/recipients?open=true`).set(manager())).body.data).toHaveLength(1);
    expect((await api().get(`/players/${f.joey.id}/recipients`).set(manager())).body.data).toHaveLength(2);
  });

  it('lists recipients of a player that does not exist: 404', async () => {
    expect((await api().get(`/players/${NOWHERE}/recipients`).set(manager())).status).toBe(404);
  });
});

describe('divorce, two homes', () => {
  it('each parent keeps their own link and address; ending one parent leaves the other', async () => {
    const f = await mkFamily();
    const a = await mkRelationship({ player_id: f.joey.id, contact_id: f.jane.id, relation: 'parent' });
    await mkRelationship({ player_id: f.joey.id, contact_id: f.john.id, relation: 'parent' });
    await post(`/relationships/${a.data.id}/end`, { end_reason: 'requested' });
    const open = (await api().get(`/players/${f.joey.id}/recipients?open=true`).set(manager())).body.data;
    expect(open.map((r: any) => r.address_norm)).toEqual([EMAILS.john]);
  });
});
