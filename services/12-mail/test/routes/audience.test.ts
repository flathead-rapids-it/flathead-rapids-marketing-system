// Groups, segments and the audience preview, through the real app.
import { api, countRows, mkPerson } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { joeyFamily, MAIL, onTeam, seasons, TODAY } from '../helpers/audience-world';

const db = useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const NOWHERE = '99999999-9999-4999-8999-999999999999';
const post = (url: string, body: unknown = {}) => api().post(url).set(manager()).send(body as object);
const patch = (url: string, body: unknown) => api().patch(url).set(manager()).send(body as object);
const get = (url: string) => api().get(url).set(manager());

describe('groups', () => {
  it('creates a group with members, reads it, lists its members with names', async () => {
    const a = await mkPerson({ first_name: 'Joey', last_name: 'Doe' });
    const b = await mkPerson({ first_name: 'Jane', last_name: 'Roe' });
    const r = await post('/groups', { name: 'Volunteers', description: 'Helpers', person_ids: [a.id, b.id, a.id] });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ name: 'Volunteers', deliver_to: 'contacts', archived: false, member_count: 2, created_by: expect.any(String) });
    const one = await get(`/groups/${r.body.data.id}`);
    expect(one.body.data.member_count).toBe(2);
    const members = await get(`/groups/${r.body.data.id}/members`);
    expect(members.body.total).toBe(2);
    expect(members.body.data.map((m: any) => m.first_name)).toEqual(['Joey', 'Jane']); // by last name: Doe, Roe
  });

  it('EACH ID IS CHECKED: bad ids 400, unknown group 404, unknown person 422 and nothing is added', async () => {
    const g = (await post('/groups', { name: 'G' })).body.data;
    const p = await mkPerson({ first_name: 'Joey', last_name: 'Doe' });
    expect((await get('/groups/x')).body.code).toBe('BAD_ID');
    expect((await get(`/groups/${NOWHERE}`)).status).toBe(404);
    expect((await post(`/groups/${NOWHERE}/members`, { person_ids: [p.id] })).status).toBe(404);
    expect((await post(`/groups/${g.id}/members`, { person_ids: ['x'] })).body.code).toBe('BAD_ID');
    const bad = await post(`/groups/${g.id}/members`, { person_ids: [p.id, NOWHERE] });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('UNKNOWN_PERSON');
    expect(await countRows(db.store(), 'mail_group_members')).toBe(0);
    expect((await post('/groups', { name: 'H', person_ids: [NOWHERE] })).status).toBe(422);
    expect(await countRows(db.store(), 'mail_groups', `name = 'H'`)).toBe(0); // the whole create rolled back
  });

  it('adding twice adds once; a member can be removed; removing a non-member is 404', async () => {
    const g = (await post('/groups', { name: 'G' })).body.data;
    const p = await mkPerson({ first_name: 'Joey', last_name: 'Doe' });
    expect((await post(`/groups/${g.id}/members`, { person_ids: [p.id] })).body).toEqual({ added: 1, already: 0 });
    expect((await post(`/groups/${g.id}/members`, { person_ids: [p.id] })).body).toEqual({ added: 0, already: 1 });
    expect((await api().delete(`/groups/${g.id}/members/${p.id}`).set(manager())).status).toBe(200);
    expect((await api().delete(`/groups/${g.id}/members/${p.id}`).set(manager())).status).toBe(404);
    expect((await get(`/groups/${g.id}`)).body.data.member_count).toBe(0);
  });

  it('name is unique, fields are checked, archived groups hide from the list and take no members', async () => {
    const g = (await post('/groups', { name: 'G' })).body.data;
    expect((await post('/groups', { name: 'G' })).body.code).toBe('GROUP_NAME_TAKEN');
    expect((await post('/groups', { name: 'X', deliver_to: 'everyone' })).status).toBe(400);
    expect((await post('/groups', { name: 'X', size: 3 })).status).toBe(400);
    expect((await post('/groups', {})).status).toBe(400);
    expect((await patch(`/groups/${g.id}`, {})).status).toBe(400);
    expect((await patch(`/groups/${g.id}`, { deliver_to: 'both', name: 'G2' })).body.data).toMatchObject({ deliver_to: 'both', name: 'G2' });
    await post('/groups', { name: 'Other' });
    expect((await patch(`/groups/${g.id}`, { name: 'Other' })).body.code).toBe('GROUP_NAME_TAKEN');
    expect((await patch(`/groups/${g.id}`, { archived: true })).body.data.archived).toBe(true);
    expect((await get('/groups')).body.data.map((x: any) => x.name)).toEqual(['Other']);
    expect((await get('/groups?archived=all')).body.data).toHaveLength(2);
    const p = await mkPerson({ first_name: 'Joey', last_name: 'Doe' });
    expect((await post(`/groups/${g.id}/members`, { person_ids: [p.id] })).body.code).toBe('GROUP_ARCHIVED');
  });

  it('DELETE removes an unused group and its members; a send or a segment that uses it blocks the delete (archive instead)', async () => {
    const p = await mkPerson({ first_name: 'Joey', last_name: 'Doe' });
    const g = (await post('/groups', { name: 'Gone', person_ids: [p.id] })).body.data;
    expect((await api().delete(`/groups/${NOWHERE}`).set(manager())).status).toBe(404);
    expect((await api().delete(`/groups/${g.id}`).set(manager())).body).toEqual({ deleted: true });
    expect((await get(`/groups/${g.id}`)).status).toBe(404);
    expect(await countRows(db.store(), 'mail_group_members')).toBe(0);

    const used = (await post('/groups', { name: 'Used by segment' })).body.data;
    await post('/segments', { name: 'S', rule: { group_id: used.id } });
    const blocked = await api().delete(`/groups/${used.id}`).set(manager());
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('GROUP_IN_USE');
    expect((await get(`/groups/${used.id}`)).status).toBe(200);

    const sent = (await post('/groups', { name: 'Used by send' })).body.data;
    const id = '11111111-1111-4111-8111-111111111111';
    await db.store().query(
      `INSERT INTO mail_sends (name, type, status, sender_id, content_version_id, email_template_version_id, subject, preheader, audience)
       VALUES ('old', 'marketing', 'sent', $1, $1, $1, 's', 'p', $2)`,
      [id, JSON.stringify({ deliver_to: 'contacts', rule: { group_id: sent.id }, source: { group_id: sent.id } })]);
    const b2 = await api().delete(`/groups/${sent.id}`).set(manager());
    expect(b2.status).toBe(409);
    expect(b2.body.message).toContain('1 send');
  });

  it('too many ids in one request are refused', async () => {
    const g = (await post('/groups', { name: 'G' })).body.data;
    expect((await post(`/groups/${g.id}/members`, { person_ids: Array(201).fill(NOWHERE) })).status).toBe(400);
    expect((await post(`/groups/${g.id}/members`, { person_ids: [] })).status).toBe(400);
  });
});

describe('segments', () => {
  it('saves a rule, reads it back, edits it, archives it', async () => {
    const t = await seasons();
    const r = await post('/segments', { name: 'U12 parents', deliver_to: 'contacts', rule: { team_id: t.u12.id, relation: ['parent'] } });
    expect(r.status).toBe(201);
    expect(r.body.data.rule).toEqual({ team_id: t.u12.id, relation: ['parent'] });
    const p = await patch(`/segments/${r.body.data.id}`, { rule: { age_group: 'U14' }, deliver_to: 'both' });
    expect(p.body.data).toMatchObject({ rule: { age_group: 'U14' }, deliver_to: 'both' });
    expect((await patch(`/segments/${r.body.data.id}`, { archived: true })).body.data.archived).toBe(true);
    expect((await get('/segments')).body.data).toHaveLength(0);
    expect((await get(`/segments/${r.body.data.id}`)).status).toBe(200);
  });

  it('refuses unknown rule fields, as_of, and ids that do not exist; nothing is saved', async () => {
    const t = await seasons();
    expect((await post('/segments', { name: 'S', rule: { teem_id: t.u12.id } })).body.message).toMatch(/Unknown field: teem_id/);
    expect((await post('/segments', { name: 'S', rule: { as_of: '2026-12-01' } })).status).toBe(400);
    expect((await post('/segments', { name: 'S', rule: { team_id: NOWHERE } })).body.code).toBe('UNKNOWN_TEAM');
    expect((await post('/segments', { name: 'S', rule: { season_id: NOWHERE } })).body.code).toBe('UNKNOWN_SEASON');
    expect((await post('/segments', { name: 'S', rule: { group_id: NOWHERE } })).body.code).toBe('UNKNOWN_GROUP');
    expect((await post('/segments', { name: 'S' })).status).toBe(201); // no rule = empty rule, allowed
    expect((await post('/segments', { name: 'S' })).body.code).toBe('SEGMENT_NAME_TAKEN');
    expect(await countRows(db.store(), 'mail_segments')).toBe(1);
    expect((await get(`/segments/${NOWHERE}`)).status).toBe(404);
    expect((await get('/segments/x')).body.code).toBe('BAD_ID');
  });
});

describe('POST /audience/preview', () => {
  it('shows counts, a sample, and the players with no reachable address', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    const riley = await mkPerson({ first_name: 'Riley', last_name: 'Roe', is_player: true });
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    await onTeam(t.u12.id, riley.id, '2026-08-15');
    const r = await post('/audience/preview', { rule: { team_id: t.u12.id }, sample: 2 });
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d).toMatchObject({ as_of: TODAY, deliver_to: 'contacts', type: 'marketing', suppression_checked: true, empty: false });
    expect(d.counts).toMatchObject({ subjects: 2, addresses_to_mail: 3, players_reached: 1, no_reachable_address: 1 });
    expect(d.sample).toHaveLength(2);
    expect(d.sample[0]).toMatchObject({ channel: 'email', player_first_names: ['Joey'] });
    expect(d.no_reachable_address).toEqual({ items: [{ person_id: riley.id, first_name: 'Riley', last_name: 'Roe' }], total: 1, truncated: false });
  });

  it('works from a saved segment (and as_of changes the day) and from a group (its deliver_to is used)', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    const seg = (await post('/segments', { name: 'U12', deliver_to: 'subjects', rule: { team_id: t.u12.id } })).body.data;
    const a = await post('/audience/preview', { segment_id: seg.id });
    expect(a.body.data.deliver_to).toBe('subjects');
    expect(a.body.data.sample.map((s: any) => s.address_norm)).toEqual([MAIL.joey]);
    expect((await post('/audience/preview', { segment_id: seg.id, as_of: '2026-07-01' })).body.data.empty).toBe(true);
    expect((await post('/audience/preview', { segment_id: seg.id, deliver_to: 'both' })).body.data.counts.addresses_to_mail).toBe(3);
    const g = (await post('/groups', { name: 'G', deliver_to: 'subjects', person_ids: [f.joey.id] })).body.data;
    const b = await post('/audience/preview', { group_id: g.id });
    expect(b.body.data.sample.map((s: any) => s.address_norm)).toEqual([MAIL.joey]);
  });

  it('refuses a mix of sources, a future day, unknown ids, unknown fields', async () => {
    const t = await seasons();
    expect((await post('/audience/preview', {})).status).toBe(400);
    expect((await post('/audience/preview', { rule: {}, group_id: NOWHERE })).status).toBe(400);
    expect((await post('/audience/preview', { rule: {}, as_of: '2026-12-14' })).body.code).toBe('AS_OF_IN_FUTURE');
    expect((await post('/audience/preview', { rule: { as_of: '2026-12-14' } })).body.code).toBe('AS_OF_IN_FUTURE');
    expect((await post('/audience/preview', { segment_id: NOWHERE })).status).toBe(404);
    expect((await post('/audience/preview', { group_id: NOWHERE })).status).toBe(404);
    expect((await post('/audience/preview', { rule: { team_id: NOWHERE } })).body.code).toBe('UNKNOWN_TEAM');
    expect((await post('/audience/preview', { rule: { team: t.u12.id } })).status).toBe(400);
    expect((await post('/audience/preview', { rule: {}, type: 'news' })).status).toBe(400);
    expect((await post('/audience/preview', { rule: {}, channels: ['sms'] })).body.code).toBe('CHANNEL_NOT_ENABLED');
    expect((await post('/audience/preview', { rule: {}, sample: 0 })).status).toBe(400);
  });

  it('an empty result is flagged, not a quiet success', async () => {
    const t = await seasons();
    const r = await post('/audience/preview', { rule: { team_id: t.u12.id } });
    expect(r.body.data.empty).toBe(true);
    expect(r.body.data.warnings.map((w: any) => w.code)).toContain('EMPTY_AUDIENCE');
  });
});
