// GET /people/table: search, chips, counts, sort and paging. Invented people only.
import { api, mkAddress, mkPerson, mkRelationship, mkRoster, mkSeason, mkTeam } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-17T12:00:00Z');
const get = (qs = '') => api().get(`/people/table${qs}`).set(manager());
const names = (r: any) => r.body.data.map((p: any) => p.last_name);

let kid: any; let mum: any; let coach: any; let loner: any;
beforeEach(async () => {
  kid = await mkPerson({ first_name: 'Joey', last_name: 'Blankdob', is_player: true, birth_year: 2014 });
  mum = await mkPerson({ first_name: 'Jane', last_name: 'Doe' });
  coach = await mkPerson({ first_name: 'John', last_name: 'Playerone' });
  loner = await mkPerson({ first_name: 'Jamie', last_name: 'Roe', status: 'inactive' });
  await mkAddress(mum.id, 'jane.doe@example.org');
  await mkRelationship({ player_id: kid.id, contact_id: mum.id, relation: 'parent' });
  const season = await mkSeason('2026-27', '2026-08-01', '2027-07-31');
  const team = await mkTeam(season.id, 'Test Team');
  await mkRoster(team.id, { person_id: coach.id, role: 'coach', started_on: '2026-09-01' });
  await mkRoster(team.id, { person_id: kid.id, role: 'player', started_on: '2026-09-01' });
  await db.store().query(`INSERT INTO gs_person_ids (kind, ext_id, person_id, run_id) VALUES ('player', '555123', $1, gen_random_uuid())`, [kid.id]);
});

describe('GET /people/table', () => {
  it('needs sign-in', async () => { expect((await api().get('/people/table')).status).toBe(401); });
  it('lists active people sorted by name, with the counts for the chips', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(names(r)).toEqual(['Blankdob', 'Doe', 'Playerone']); // Roe is inactive
    expect(r.body.total).toBe(3);
    expect(r.body.counts).toMatchObject({ all: 3, player: 1, parent: 1, coach: 1, has_email: 1, no_email: 2, opted_out: 0, dup: 0, recent: 0 });
    expect(r.body.facets.ages).toEqual([{ age: 13, n: 1 }]); // season ends 2027, born 2014
    expect(r.body.facets.seasons).toEqual([expect.objectContaining({ name: '2026-27', n: 2 })]);
    expect(r.body.data[0]).toMatchObject({ first_name: 'Joey', teams: 'Test Team', gotsport_ids: '555123' });
  });
  it('searches name, email, GotSport id and id start, and a typed % is just a character', async () => {
    expect(names(await get('?q=joey'))).toEqual(['Blankdob']);
    expect(names(await get('?q=doe%2C%20jane'))).toEqual(['Doe']);
    expect(names(await get('?q=jane.doe%40example'))).toEqual(['Doe']);
    expect(names(await get('?q=5551'))).toEqual(['Blankdob']);
    expect(names(await get(`?q=${coach.id.slice(0, 8)}`))).toEqual(['Playerone']);
    expect(names(await get('?q=%25'))).toEqual([]);
  });
  it('filters by chip, season, team, age, status', async () => {
    expect(names(await get('?role=parent'))).toEqual(['Doe']);
    expect(names(await get('?role=coach'))).toEqual(['Playerone']);
    expect(names(await get('?has_email=no'))).toEqual(['Blankdob', 'Playerone']);
    expect(names(await get('?age=13'))).toEqual(['Blankdob']);
    expect(names(await get('?gender=none'))).toEqual(['Blankdob', 'Doe', 'Playerone']);
    expect(names(await get('?status=all'))).toEqual(['Blankdob', 'Doe', 'Playerone', 'Roe']);
    const f = (await get()).body.facets.seasons[0].id;
    expect(names(await get(`?season_id=${f}`))).toEqual(['Blankdob', 'Playerone']);
    expect((await get('?role=nope')).status).toBe(400);
    expect((await get('?season_id=x')).status).toBe(400);
  });
  it('sorts and pages', async () => {
    expect(names(await get('?sort=name&dir=desc&limit=2'))).toEqual(['Playerone', 'Doe']);
    const p2 = await get('?limit=2&offset=2');
    expect(names(p2)).toEqual(['Playerone']);
    expect(p2.body.total).toBe(3);
    expect((await get('?sort=password')).status).toBe(400);
  });
  it('flags a possible duplicate', async () => {
    await db.store().query(`INSERT INTO gs_dup_suggestions (person_a, person_b, reason, run_id) VALUES ($1, $2, 'name_typo', gen_random_uuid())`, [kid.id, mum.id]);
    expect(names(await get('?dup=1'))).toEqual(['Blankdob', 'Doe']);
    expect((await get()).body.counts.dup).toBe(2);
  });
  it('counts an opted-out address', async () => {
    const k = (await db.store().query(`SELECT id, address_norm FROM contact_points LIMIT 1`)).rows[0];
    await db.store().query(`INSERT INTO mail_suppressions (channel, address_norm, contact_point_id, scope, source, reason_code) VALUES ('email', $1, $2, 'marketing', 'staff', 'other')`, [k.address_norm, k.id]);
    expect(names(await get('?opted_out=1'))).toEqual(['Doe']);
  });
});
