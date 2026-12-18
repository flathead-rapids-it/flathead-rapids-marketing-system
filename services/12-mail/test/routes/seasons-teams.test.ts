// Seasons and teams: dates, overlap, "this season" for a date, unique names, the optional "continues" link, archive.
import { api, countRows, mkPerson, mkRoster, mkSeason, mkTeam } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { FAMILY } from '../helpers/fixtures';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-13T12:00:00Z');
const NOWHERE = '99999999-9999-4999-8999-999999999999';
const post = (url: string, body: unknown) => api().post(url).set(manager()).send(body as object);
const patch = (url: string, body: unknown) => api().patch(url).set(manager()).send(body as object);
const get = (url: string) => api().get(url).set(manager());

describe('seasons', () => {
  it('creates a season and reads it back', async () => {
    const r = await post('/seasons', { name: '2026-27 Fall', starts_on: '2026-08-15', ends_on: '2026-12-15' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ name: '2026-27 Fall', starts_on: '2026-08-15', ends_on: '2026-12-15', created_by: '11111111-1111-4111-8111-111111111111' });
    expect((await get(`/seasons/${r.body.data.id}`)).body.data.name).toBe('2026-27 Fall');
  });

  it('checks input: dates, name, unknown fields, duplicates', async () => {
    const ok = { name: 'S', starts_on: '2026-08-15', ends_on: '2026-12-15' };
    expect((await post('/seasons', { ...ok, ends_on: '2026-08-14' })).body.code).toBe('BAD_DATES');
    expect((await post('/seasons', { ...ok, ends_on: '2026-02-30' })).status).toBe(400);
    expect((await post('/seasons', { ...ok, name: '' })).status).toBe(400);
    expect((await post('/seasons', { name: 'S', starts_on: '2026-08-15' })).status).toBe(400);
    expect((await post('/seasons', { ...ok, color: 'red' })).status).toBe(400);
    expect((await post('/seasons', ok)).status).toBe(201);
    expect((await post('/seasons', ok)).body.code).toBe('SEASON_NAME_TAKEN');
  });

  it('seasons may overlap', async () => {
    await mkSeason('2026 Spring', '2026-02-01', '2026-06-30');
    const futsal = await post('/seasons', { name: '2026 Futsal', starts_on: '2026-03-01', ends_on: '2026-05-31' });
    expect(futsal.status).toBe(201);
  });

  it('PATCH changes fields, checks the merged dates, and 404s for an unknown id', async () => {
    const s = await mkSeason('2026 Spring', '2026-02-01', '2026-06-30');
    const r = await patch(`/seasons/${s.id}`, { ends_on: '2026-07-15' });
    expect(r.body.data).toMatchObject({ starts_on: '2026-02-01', ends_on: '2026-07-15' });
    expect((await patch(`/seasons/${s.id}`, { starts_on: '2026-08-01' })).body.code).toBe('BAD_DATES');
    expect((await patch(`/seasons/${s.id}`, {})).status).toBe(400);
    await mkSeason('Other', '2026-02-01', '2026-06-30');
    expect((await patch(`/seasons/${s.id}`, { name: 'Other' })).status).toBe(409);
    expect((await patch(`/seasons/${s.id}`, { name: '2026 Spring' })).status).toBe(200); // its own name is fine
    expect((await patch(`/seasons/${NOWHERE}`, { name: 'x' })).status).toBe(404);
    expect((await get('/seasons/not-an-id')).status).toBe(400);
  });

  describe('"this season" for a date (GET /seasons?on=)', () => {
    it('inside one season, inside two overlapping seasons, between seasons, before the first', async () => {
      await mkSeason('2025-26 Fall', '2025-08-15', '2025-12-15');
      await mkSeason('2026 Spring', '2026-02-01', '2026-06-30');
      await mkSeason('2026 Futsal', '2026-03-01', '2026-05-31');
      const names = async (on: string) => {
        const r = await get(`/seasons?on=${on}`);
        return { names: r.body.seasons.map((s: any) => s.name), off: r.body.off_season };
      };
      expect(await names('2025-10-01')).toEqual({ names: ['2025-26 Fall'], off: false });
      expect(await names('2026-04-01')).toEqual({ names: ['2026 Futsal', '2026 Spring'], off: false }); // latest start first
      expect(await names('2026-07-04')).toEqual({ names: ['2026 Spring'], off: true }); // off-season: the one that ended last
      expect(await names('2025-01-01')).toEqual({ names: [], off: true });
      expect(await names('2026-06-30')).toEqual({ names: ['2026 Spring'], off: false }); // the last day counts
      expect((await get('/seasons?on=soon')).status).toBe(400);
    });

    it('lists all seasons, newest first, when no date is given', async () => {
      await mkSeason('Old', '2024-01-01', '2024-06-01');
      await mkSeason('New', '2026-01-01', '2026-06-01');
      expect((await get('/seasons')).body.data.map((s: any) => s.name)).toEqual(['New', 'Old']);
    });
  });
});

describe('teams', () => {
  it('creates a team in a season and audits it', async () => {
    const s = await mkSeason('2026-27 Fall', '2026-08-15', '2026-12-15');
    const t = await mkTeam(s.id, 'U12 Boys Blue', { age_group: 'U12' });
    expect(t).toMatchObject({ season_id: s.id, name: 'U12 Boys Blue', age_group: 'U12', status: 'active', carried_from_team_id: null });
    expect(await countRows(db.store(), 'people_audit_log', `entity = 'team' AND entity_id = '${t.id}' AND action = 'create'`)).toBe(1);
  });

  it('EACH ID IS CHECKED: unknown season (422), bad ids (400), unknown team (404)', async () => {
    const s = await mkSeason('S', '2026-08-15', '2026-12-15');
    expect((await post('/teams', { season_id: NOWHERE, name: 'A' })).body.code).toBe('UNKNOWN_SEASON');
    expect((await post('/teams', { season_id: 'x', name: 'A' })).body.code).toBe('BAD_ID');
    expect((await post('/teams', { season_id: s.id, name: 'A', carried_from_team_id: NOWHERE })).body.code).toBe('UNKNOWN_TEAM');
    expect((await post('/teams', { season_id: s.id, name: 'A', carried_from_team_id: 'x' })).body.code).toBe('BAD_ID');
    expect((await get(`/teams/${NOWHERE}`)).status).toBe(404);
    expect((await get('/teams/x')).status).toBe(400);
    expect(await countRows(db.store(), 'teams')).toBe(0);
  });

  it('a name is unique inside a season, and free in another', async () => {
    const a = await mkSeason('A', '2025-08-15', '2025-12-15');
    const b = await mkSeason('B', '2026-08-15', '2026-12-15');
    await mkTeam(a.id, 'U12 Blue');
    expect((await post('/teams', { season_id: a.id, name: 'U12 Blue' })).body.code).toBe('TEAM_NAME_TAKEN');
    expect((await post('/teams', { season_id: b.id, name: 'U12 Blue' })).status).toBe(201);
  });

  it('continues: link to a team of another season only, never itself, can be cleared', async () => {
    const a = await mkSeason('A', '2025-08-15', '2025-12-15');
    const b = await mkSeason('B', '2026-08-15', '2026-12-15');
    const old = await mkTeam(a.id, 'U10 Blue');
    const sameSeason = await mkTeam(b.id, 'U12 Red');
    const next = (await post('/teams', { season_id: b.id, name: 'U11 Blue', carried_from_team_id: old.id })).body.data;
    expect(next.carried_from_team_id).toBe(old.id);
    expect((await post('/teams', { season_id: b.id, name: 'U13', carried_from_team_id: sameSeason.id })).body.code).toBe('SAME_SEASON');
    expect((await patch(`/teams/${next.id}`, { carried_from_team_id: next.id })).body.code).toBe('SAME_TEAM');
    expect((await patch(`/teams/${next.id}`, { carried_from_team_id: null })).body.data.carried_from_team_id).toBeNull();
  });

  it('PATCH edits name and age group, never the season; archiving is audited and history stays', async () => {
    const s = await mkSeason('S', '2026-08-15', '2026-12-15');
    const t = await mkTeam(s.id, 'U12 Blue');
    const joey = await mkPerson(FAMILY.joey);
    await mkRoster(t.id, { person_id: joey.id, role: 'player', started_on: '2026-09-01' });
    expect((await patch(`/teams/${t.id}`, { name: 'U12 Boys Blue', age_group: 'U12' })).body.data).toMatchObject({ name: 'U12 Boys Blue', age_group: 'U12' });
    expect((await patch(`/teams/${t.id}`, { season_id: NOWHERE })).status).toBe(400);
    expect((await patch(`/teams/${t.id}`, {})).status).toBe(400);
    expect((await patch(`/teams/${t.id}`, { status: 'gone' })).status).toBe(400);
    const r = await patch(`/teams/${t.id}`, { status: 'archived' });
    expect(r.body.data.status).toBe('archived');
    expect(await countRows(db.store(), 'people_audit_log', `entity = 'team' AND entity_id = '${t.id}' AND action = 'archive'`)).toBe(1);
    expect(await countRows(db.store(), 'roster_memberships', `team_id = '${t.id}' AND ended_on IS NULL`)).toBe(1); // untouched
    expect((await post(`/teams/${t.id}/roster`, { person_id: joey.id, role: 'coach' })).body.code).toBe('TEAM_ARCHIVED');
  });

  it('archive and unarchive: soft, audited both ways, the same answer twice is a no-op, an imported team works too', async () => {
    const s = await mkSeason('S', '2026-08-15', '2026-12-15');
    const t = await mkTeam(s.id, 'U13 Imported', { age_group: 'U13' });
    await db.store().query(`UPDATE teams SET gotsport_team_id = 'gs-1', gender = 'boys', level = 'A' WHERE id = $1`, [t.id]);
    const joey = await mkPerson(FAMILY.joey);
    await mkRoster(t.id, { person_id: joey.id, role: 'player', started_on: '2026-09-01' });
    const audit = (action: string) => countRows(db.store(), 'people_audit_log', `entity = 'team' AND entity_id = '${t.id}' AND action = '${action}'`);
    expect((await patch(`/teams/${t.id}`, { status: 'archived' })).body.data.status).toBe('archived');
    expect((await patch(`/teams/${t.id}`, { status: 'archived' })).status).toBe(200); // second click: nothing new to audit
    expect(await audit('archive')).toBe(1);
    expect((await get('/teams?status=active')).body.data.map((x: any) => x.id)).not.toContain(t.id);
    expect((await get('/teams?status=archived')).body.data.map((x: any) => x.id)).toContain(t.id);
    expect((await patch(`/teams/${t.id}`, { status: 'active' })).body.data.status).toBe('active');
    expect(await audit('reopen')).toBe(1);
    expect((await get('/teams?status=active')).body.data.map((x: any) => x.id)).toContain(t.id);
    expect(await countRows(db.store(), 'roster_memberships', `team_id = '${t.id}'`)).toBe(1);
    expect((await db.store().query(`SELECT gotsport_team_id FROM teams WHERE id = $1`, [t.id])).rows[0].gotsport_team_id).toBe('gs-1');
    // the browser's call: PATCH answers a preflight with no sign-in
    const pre = await api().options(`/teams/${t.id}`).set('Origin', 'https://marketing.flatheadrapids.com').set('Access-Control-Request-Method', 'PATCH');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-methods']).toContain('PATCH');
  });

  it('lists by season and status', async () => {
    const a = await mkSeason('A', '2025-08-15', '2025-12-15');
    const b = await mkSeason('B', '2026-08-15', '2026-12-15');
    await mkTeam(a.id, 'One');
    const two = await mkTeam(b.id, 'Two');
    await patch(`/teams/${two.id}`, { status: 'archived' });
    expect((await get(`/teams?season_id=${a.id}`)).body.data.map((t: any) => t.name)).toEqual(['One']);
    expect((await get('/teams?status=archived')).body.data.map((t: any) => t.name)).toEqual(['Two']);
    expect((await get('/teams?status=nope')).status).toBe(400);
  });
});
