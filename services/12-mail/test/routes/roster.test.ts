// Roster rows and the history questions of data model v3, section 8, with the Joey Doe fixtures:
//   who was on team T on date D / Joey's teams across seasons / a mid-season switch / overlapping seasons /
//   a former player who is now a coach.
import { api, countRows, mkFamily, mkPerson, mkRoster, mkSeason, mkTeam } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-13T12:00:00Z');
const NOWHERE = '99999999-9999-4999-8999-999999999999';
const post = (url: string, body: unknown = {}) => api().post(url).set(manager()).send(body as object);
const patch = (url: string, body: unknown) => api().patch(url).set(manager()).send(body as object);
const get = (url: string) => api().get(url).set(manager());
const names = (r: any) => r.body.data.map((x: any) => x.first_name).sort();

/** Last season (U10) and this season (U12, U14), Joey on U10 last season, U12 this season. */
async function world() {
  const last = await mkSeason('2025-26 Fall', '2025-08-15', '2025-12-15');
  const now = await mkSeason('2026-27 Fall', '2026-08-15', '2026-12-31');
  const u10 = await mkTeam(last.id, 'U10 Blue', { age_group: 'U10' });
  const u12 = await mkTeam(now.id, 'U12 Blue', { age_group: 'U12', carried_from_team_id: u10.id });
  const u14 = await mkTeam(now.id, 'U14 Red', { age_group: 'U14' });
  const f = await mkFamily();
  return { last, now, u10, u12, u14, ...f };
}

describe('adding a roster row', () => {
  it('adds a player with a start date, a role and who set it; the season comes from the team', async () => {
    const w = await world();
    const row = await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01', note: 'guest' });
    expect(row).toMatchObject({ team_id: w.u12.id, season_id: w.now.id, person_id: w.joey.id, role: 'player', started_on: '2026-09-01', ended_on: null, note: 'guest', set_by: '11111111-1111-4111-8111-111111111111' });
    const audit = await db.store().query(`SELECT person_id, action FROM people_audit_log WHERE entity = 'roster' AND entity_id = '${row.id}'`);
    expect(audit.rows).toEqual([{ person_id: w.joey.id, action: 'create' }]);
  });

  it('starts today when no date is given', async () => {
    const w = await world();
    expect((await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player' })).started_on).toBe('2026-12-13');
  });

  it('EACH ID IS CHECKED: unknown team 404, unknown person 422, bad ids 400, nothing written', async () => {
    const w = await world();
    expect((await post(`/teams/${NOWHERE}/roster`, { person_id: w.joey.id, role: 'player' })).status).toBe(404);
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: NOWHERE, role: 'player' })).body.code).toBe('UNKNOWN_PERSON');
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: 'x', role: 'player' })).body.code).toBe('BAD_ID');
    expect((await post('/teams/x/roster', { person_id: w.joey.id, role: 'player' })).body.code).toBe('BAD_ID');
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'striker' })).status).toBe(400);
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'player', ended_on: '2020-01-01', started_on: '2021-01-01' })).body.code).toBe('BAD_DATES');
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'player', age: 12 })).status).toBe(400);
    expect(await countRows(db.store(), 'roster_memberships')).toBe(0);
  });

  it('role player needs a person marked as a player; a coach does not', async () => {
    const w = await world();
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.jane.id, role: 'player' })).body.code).toBe('NOT_A_PLAYER');
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.jane.id, role: 'coach' })).status).toBe(201);
  });

  it('a deceased or merged person cannot be added', async () => {
    const w = await world();
    await patch(`/people/${w.john.id}`, { status: 'deceased' });
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.john.id, role: 'coach' })).body.code).toBe('PERSON_NOT_USABLE');
  });

  it('the open-row rule: the same person, team and role cannot be open twice, also not by a past-dated row', async () => {
    const w = await world();
    await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01' });
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'player', started_on: '2026-10-01' })).body.code).toBe('ROSTER_ALREADY_OPEN');
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01' })).status).toBe(409);
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'player', started_on: '2026-01-01', ended_on: '2026-09-01' })).body.code).toBe('ROSTER_ALREADY_OPEN');
    expect(await countRows(db.store(), 'roster_memberships')).toBe(1);
  });

  it('a closed row blocks an overlapping period but not a later one (history stays, a return is a new row)', async () => {
    const w = await world();
    const a = await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01' });
    await post(`/roster/${a.id}/end`, { ended_on: '2026-10-31' });
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'player', started_on: '2026-10-31' })).body.code).toBe('ROSTER_OVERLAP');
    expect((await post(`/teams/${w.u12.id}/roster`, { person_id: w.joey.id, role: 'player', started_on: '2026-11-15' })).status).toBe(201);
    expect(await countRows(db.store(), 'roster_memberships', `person_id = '${w.joey.id}'`)).toBe(2);
  });

  it('one person may hold two roles on a team, and be on two teams at once', async () => {
    const w = await world();
    await mkRoster(w.u12.id, { person_id: w.jane.id, role: 'coach', started_on: '2026-09-01' });
    await mkRoster(w.u12.id, { person_id: w.jane.id, role: 'manager', started_on: '2026-09-01' });
    await mkRoster(w.u14.id, { person_id: w.jane.id, role: 'assistant_coach', started_on: '2026-09-01' });
    expect((await get(`/people/${w.jane.id}/roster`)).body.data).toHaveLength(3);
  });
});

describe('history queries (data model v3, section 8)', () => {
  it('who was on team T on date D: start and end days both count', async () => {
    const w = await world();
    await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01', ended_on: '2026-10-31' });
    const jamie = await mkPerson(FAMILY.jamie);
    await mkRoster(w.u12.id, { person_id: jamie.id, role: 'player', started_on: '2026-10-01' }); // still on the team
    const on = async (d: string) => names(await get(`/teams/${w.u12.id}/roster?on=${d}`));
    expect(await on('2026-08-31')).toEqual([]);
    expect(await on('2026-09-01')).toEqual(['Joey']);
    expect(await on('2026-10-01')).toEqual(['Jamie', 'Joey']);
    expect(await on('2026-10-31')).toEqual(['Jamie', 'Joey']);
    expect(await on('2026-11-01')).toEqual(['Jamie']);
    expect(names(await get(`/teams/${w.u12.id}/roster`))).toEqual(['Jamie']); // default: today (2026-12-13)
    expect(names(await get(`/teams/${w.u12.id}/roster?all=true`))).toEqual(['Jamie', 'Joey']); // every row ever
    expect((await get(`/teams/${NOWHERE}/roster`)).status).toBe(404);
    expect((await get(`/teams/${w.u12.id}/roster?on=tomorrow`)).status).toBe(400);
  });

  it("Joey's teams across seasons, oldest first, with team and season names", async () => {
    const w = await world();
    await mkRoster(w.u10.id, { person_id: w.joey.id, role: 'player', started_on: '2025-08-20', ended_on: '2025-12-15' });
    await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-08-20' });
    const r = await get(`/people/${w.joey.id}/roster`);
    expect(r.body.data.map((x: any) => [x.season_name, x.team_name, x.age_group, x.started_on, x.ended_on])).toEqual([
      ['2025-26 Fall', 'U10 Blue', 'U10', '2025-08-20', '2025-12-15'],
      ['2026-27 Fall', 'U12 Blue', 'U12', '2026-08-20', null],
    ]);
    expect(r.body.data[0]).toMatchObject({ first_name: 'Joey', last_name: 'Doe' });
    // The same answer by plain SQL, as written in the data model.
    const sql = await db.store().query(
      `SELECT t.name FROM roster_memberships rm JOIN teams t ON t.id = rm.team_id JOIN seasons s ON s.id = rm.season_id WHERE rm.person_id = $1 ORDER BY rm.started_on`, [w.joey.id]);
    expect(sql.rows.map((x) => x.name)).toEqual(['U10 Blue', 'U12 Blue']);
    expect((await get(`/people/${NOWHERE}/roster`)).status).toBe(404);
  });

  it('a mid-season switch: the old row ends the day before, the new row starts that day, both show', async () => {
    const w = await world();
    const a = await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-08-20' });
    const m = await post(`/roster/${a.id}/move`, { to_team_id: w.u14.id, moved_on: '2026-10-15' });
    expect(m.status).toBe(201);
    expect(m.body.ended).toMatchObject({ id: a.id, ended_on: '2026-10-14' });
    expect(m.body.data).toMatchObject({ team_id: w.u14.id, season_id: w.now.id, role: 'player', started_on: '2026-10-15', ended_on: null });
    const onTeam = async (t: any, d: string) => names(await get(`/teams/${t.id}/roster?on=${d}`));
    expect(await onTeam(w.u12, '2026-10-14')).toEqual(['Joey']);
    expect(await onTeam(w.u14, '2026-10-14')).toEqual([]);
    expect(await onTeam(w.u12, '2026-10-15')).toEqual([]);
    expect(await onTeam(w.u14, '2026-10-15')).toEqual(['Joey']);
    // Never on neither and never on both: exactly one row per day of the season.
    for (const d of ['2026-08-20', '2026-10-14', '2026-10-15', '2026-12-13']) {
      expect((await get(`/roster?person_id=${w.joey.id}&on=${d}`)).body.data).toHaveLength(1);
    }
    // "Any time this season" includes both teams.
    const season = await get(`/roster?person_id=${w.joey.id}&season_id=${w.now.id}`);
    expect(season.body.data.map((x: any) => x.team_name)).toEqual(['U12 Blue', 'U14 Red']);
    expect(await countRows(db.store(), 'people_audit_log', `entity = 'roster' AND person_id = '${w.joey.id}'`)).toBe(3); // create, end, create
  });

  it('a move that is not possible changes nothing', async () => {
    const w = await world();
    const a = await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-10-15' });
    expect((await post(`/roster/${a.id}/move`, { to_team_id: w.u14.id, moved_on: '2026-10-15' })).body.code).toBe('MOVE_TOO_EARLY');
    expect((await post(`/roster/${a.id}/move`, { to_team_id: w.u12.id, moved_on: '2026-11-01' })).body.code).toBe('SAME_TEAM');
    expect((await post(`/roster/${a.id}/move`, { to_team_id: NOWHERE, moved_on: '2026-11-01' })).body.code).toBe('UNKNOWN_TEAM');
    await mkRoster(w.u14.id, { person_id: w.joey.id, role: 'player', started_on: '2026-10-20' }); // already on the target
    expect((await post(`/roster/${a.id}/move`, { to_team_id: w.u14.id, moved_on: '2026-11-01' })).body.code).toBe('ROSTER_ALREADY_OPEN');
    expect((await get(`/roster/${a.id}`)).body.data.ended_on).toBeNull(); // the failed move did not close the old row
    await post(`/roster/${a.id}/end`, { ended_on: '2026-11-05' });
    expect((await post(`/roster/${a.id}/move`, { to_team_id: w.u14.id, moved_on: '2026-11-06' })).body.code).toBe('ROSTER_ENDED');
    expect((await post(`/roster/${NOWHERE}/move`, { to_team_id: w.u14.id })).status).toBe(404);
  });

  it('overlapping seasons: a player on a spring team and a futsal team at the same time', async () => {
    const spring = await mkSeason('2026 Spring', '2026-02-01', '2026-06-30');
    const futsal = await mkSeason('2026 Futsal', '2026-03-01', '2026-05-31');
    const f = await mkFamily();
    const a = await mkTeam(spring.id, 'U12 Spring');
    const b = await mkTeam(futsal.id, 'U12 Futsal');
    await mkRoster(a.id, { person_id: f.joey.id, role: 'player', started_on: '2026-02-10' });
    await mkRoster(b.id, { person_id: f.joey.id, role: 'player', started_on: '2026-03-05', ended_on: '2026-05-20' });
    expect((await get(`/roster?person_id=${f.joey.id}&on=2026-04-01`)).body.data.map((x: any) => x.team_name).sort()).toEqual(['U12 Futsal', 'U12 Spring']);
    expect((await get(`/roster?person_id=${f.joey.id}&on=2026-06-01`)).body.data.map((x: any) => x.team_name)).toEqual(['U12 Spring']);
    const both = (await get('/seasons?on=2026-04-01')).body.seasons.map((s: any) => s.id).sort();
    expect(both).toEqual([spring.id, futsal.id].sort());
    expect((await get(`/roster?season_id=${futsal.id}`)).body.data).toHaveLength(1); // everyone in season S, no join to teams needed by the caller
  });

  it('a former player who is now a coach: old player rows stay, new coach row is added', async () => {
    const w = await world();
    const grown = await mkPerson({ first_name: 'Robin', last_name: 'Roe', is_player: true });
    await mkRoster(w.u10.id, { person_id: grown.id, role: 'player', started_on: '2025-08-20', ended_on: '2025-12-15' });
    await patch(`/people/${grown.id}`, { is_player: false });
    await mkRoster(w.u12.id, { person_id: grown.id, role: 'coach', started_on: '2026-08-20' });
    expect((await get(`/people/${grown.id}/roster`)).body.data.map((x: any) => x.role)).toEqual(['player', 'coach']);
    const sql = await db.store().query(`SELECT first_name FROM people WHERE is_player = false AND id IN (SELECT person_id FROM roster_memberships WHERE role = 'player')`);
    expect(sql.rows).toEqual([{ first_name: 'Robin' }]);
    expect((await post(`/teams/${w.u14.id}/roster`, { person_id: grown.id, role: 'player' })).body.code).toBe('NOT_A_PLAYER'); // no new player row
  });
});

describe('ending and editing a row', () => {
  it('end closes the row, records who, keeps the row, and cannot be repeated', async () => {
    const w = await world();
    const a = await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01' });
    const r = await post(`/roster/${a.id}/end`, { ended_on: '2026-11-30' });
    expect(r.body.data).toMatchObject({ ended_on: '2026-11-30', ended_by: '11111111-1111-4111-8111-111111111111' });
    expect((await post(`/roster/${a.id}/end`, {})).body.code).toBe('ROSTER_ENDED');
    expect(await countRows(db.store(), 'roster_memberships')).toBe(1);
  });

  it('end defaults to today and cannot be before the start', async () => {
    const w = await world();
    const a = await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01' });
    expect((await post(`/roster/${a.id}/end`, { ended_on: '2026-08-31' })).body.code).toBe('BAD_DATES');
    expect((await post(`/roster/${a.id}/end`, { ended_on: 'x' })).status).toBe(400);
    expect((await post(`/roster/${a.id}/end`)).body.data.ended_on).toBe('2026-12-13');
    expect((await post(`/roster/${NOWHERE}/end`)).status).toBe(404);
  });

  it('PATCH changes only the note, and audits it', async () => {
    const w = await world();
    const a = await mkRoster(w.u12.id, { person_id: w.joey.id, role: 'player', started_on: '2026-09-01' });
    expect((await patch(`/roster/${a.id}`, { note: 'loan' })).body.data.note).toBe('loan');
    expect((await patch(`/roster/${a.id}`, { started_on: '2020-01-01' })).status).toBe(400);
    expect((await patch(`/roster/${a.id}`, {})).status).toBe(400);
    expect(await countRows(db.store(), 'people_audit_log', `entity = 'roster' AND action = 'update'`)).toBe(1);
  });
});

describe('copy roster from last season', () => {
  async function setup() {
    const w = await world();
    const jamie = await mkPerson(FAMILY.jamie);
    const riley = await mkPerson(FAMILY.riley);
    await mkRoster(w.u10.id, { person_id: w.joey.id, role: 'player', started_on: '2025-08-20' }); // still on at the end
    await mkRoster(w.u10.id, { person_id: jamie.id, role: 'player', started_on: '2025-08-20', ended_on: '2025-10-01' }); // left mid-season
    await mkRoster(w.u10.id, { person_id: riley.id, role: 'player', started_on: '2025-08-20' });
    await mkRoster(w.u10.id, { person_id: w.jane.id, role: 'coach', started_on: '2025-08-20' });
    return { ...w, jamie, riley };
  }

  it('copies who was on the old team on its last day as new rows from the new season start; old rows untouched', async () => {
    const w = await setup();
    const r = await post(`/teams/${w.u12.id}/copy-roster`, { from_team_id: w.u10.id });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ as_of: '2025-12-15', started_on: '2026-08-15', dry_run: false, skipped: [] });
    expect(r.body.data.map((x: any) => [x.person_id, x.role]).sort()).toEqual([[w.joey.id, 'player'], [w.riley.id, 'player'], [w.jane.id, 'coach']].sort());
    expect((await get(`/teams/${w.u12.id}/roster?on=2026-09-01`)).body.data).toHaveLength(3); // jamie left before the end and is not copied
    expect(await countRows(db.store(), 'roster_memberships', `team_id = '${w.u10.id}' AND ended_on IS NULL`)).toBe(3);
    expect(await countRows(db.store(), 'people_audit_log', `entity = 'roster' AND action = 'create' AND changes::text LIKE '%${w.u12.id}%'`)).toBe(3);
  });

  it('as_of picks another day, started_on another start, roles and person_ids narrow it', async () => {
    const w = await setup();
    const r = await post(`/teams/${w.u12.id}/copy-roster`, { from_team_id: w.u10.id, as_of: '2025-09-01', started_on: '2026-09-01', roles: ['player'], person_ids: [w.jamie.id, w.joey.id] });
    expect(r.body.data.map((x: any) => x.person_id).sort()).toEqual([w.jamie.id, w.joey.id].sort());
    expect(r.body.data.every((x: any) => x.started_on === '2026-09-01' && x.role === 'player')).toBe(true);
  });

  it('dry_run shows the result and writes nothing', async () => {
    const w = await setup();
    const r = await post(`/teams/${w.u12.id}/copy-roster`, { from_team_id: w.u10.id, dry_run: true });
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(3);
    expect(await countRows(db.store(), 'roster_memberships', `team_id = '${w.u12.id}'`)).toBe(0);
  });

  it('running it twice copies nobody twice; deceased and non-player people are skipped with a reason', async () => {
    const w = await setup();
    await post(`/teams/${w.u12.id}/copy-roster`, { from_team_id: w.u10.id });
    const again = await post(`/teams/${w.u12.id}/copy-roster`, { from_team_id: w.u10.id });
    expect(again.body.data).toEqual([]);
    expect(again.body.skipped.map((s: any) => s.reason)).toEqual(['ROSTER_ALREADY_OPEN', 'ROSTER_ALREADY_OPEN', 'ROSTER_ALREADY_OPEN']);
    await patch(`/people/${w.riley.id}`, { status: 'deceased' });
    await patch(`/people/${w.joey.id}`, { is_player: false });
    const other = await post(`/teams/${w.u14.id}/copy-roster`, { from_team_id: w.u10.id });
    expect(other.body.skipped.map((s: any) => [s.person_id, s.reason]).sort()).toEqual([[w.joey.id, 'NOT_A_PLAYER'], [w.riley.id, 'PERSON_NOT_USABLE']].sort());
    expect(other.body.data.map((x: any) => x.person_id)).toEqual([w.jane.id]);
  });

  it('EACH ID IS CHECKED, and the team rules hold', async () => {
    const w = await setup();
    const url = `/teams/${w.u12.id}/copy-roster`;
    expect((await post(`/teams/${NOWHERE}/copy-roster`, { from_team_id: w.u10.id })).status).toBe(404);
    expect((await post(url, { from_team_id: NOWHERE })).body.code).toBe('UNKNOWN_TEAM');
    expect((await post(url, { from_team_id: 'x' })).body.code).toBe('BAD_ID');
    expect((await post(url, {})).status).toBe(400);
    expect((await post(url, { from_team_id: w.u12.id })).body.code).toBe('SAME_TEAM');
    expect((await post(url, { from_team_id: w.u10.id, roles: ['striker'] })).status).toBe(400);
    expect((await post(url, { from_team_id: w.u10.id, person_ids: ['x'] })).status).toBe(400);
    expect((await post(url, { from_team_id: w.u10.id, started_on: 'x' })).status).toBe(400);
    await patch(`/teams/${w.u12.id}`, { status: 'archived' });
    expect((await post(url, { from_team_id: w.u10.id })).body.code).toBe('TEAM_ARCHIVED');
    expect(await countRows(db.store(), 'roster_memberships', `team_id = '${w.u12.id}'`)).toBe(0);
  });
});
