// GotSport import with the season read from each team. Synthetic exports, real column headers.
import { api, countRows, mkSeason } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { COACH_HEADER, PLAYER_HEADER, TEAM_HEADER } from '../helpers/gotsport-headers';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
useFakeClock('2026-12-17T12:00:00Z');

type Row = Record<string, string>;
const csvOf = (header: string[], rows: Row[]) =>
  [header, ...rows.map((r) => header.map((h) => r[h] ?? ''))].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');

const CAL = 'Calendar Year (Jan-1 to Dec-31) Date of Birth';
const TEAMS: Row[] = [
  { 'Team ID': '800001', Team: 'TEST B2014AC', Age: 'U13', [CAL]: 'U13 (01/01/01)' }, // 2014 + 13 = 2027
  { 'Team ID': '800002', Team: 'TEST B2014AC', Age: 'U12', [CAL]: 'U12 (01/01/03)' }, // 2014 + 12 = 2026, same name
  { 'Team ID': '800003', Team: 'TEST GU10-U9', Age: 'U10', [CAL]: 'U10 (01/01/07)' }, // no birth year
];
const PLAYERS: Row[] = [
  { Id: '7001', 'First Name': 'Ann', 'Last Name': 'Testplayer', Gender: 'f', 'Date of Birth': '2014-02-03', Team: '800001' },
  { Id: '7002', 'First Name': 'Bo', 'Last Name': 'Testplayer', Gender: 'm', 'Date of Birth': '2015-02-03', Team: '800003' },
];

const FILES = { teams: [TEAM_HEADER, TEAMS], players: [PLAYER_HEADER, PLAYERS], coaches: [COACH_HEADER, []] } as const; // coaches have no season; unused here;
async function runFile(kind: keyof typeof FILES, seasonId: string | null) {
  const [header, rows] = FILES[kind];
  const q = seasonId ? `season_id=${seasonId}&` : '';
  const up = await api().post(`/gotsport/imports?${q}filename=${kind}.csv`).set(manager()).set('Content-Type', 'text/csv').send(csvOf(header as string[], rows as Row[]));
  expect(up.status).toBe(201);
  const id = up.body.data.id as string;
  let pv: any;
  for (let i = 0; i < 50 && !pv?.done; i++) pv = (await api().post(`/gotsport/imports/${id}/preview`).set(manager()).send({})).body.data;
  let ap: any;
  for (let i = 0; i < 50 && !ap?.done; i++) ap = (await api().post(`/gotsport/imports/${id}/apply`).set(manager()).send(i === 0 ? { preview_hash: pv.preview_hash } : {})).body.data;
  return { run: up.body.data, preview: pv.counts as Record<string, number>, applied: ap.applied_counts as Record<string, number> };
}
const CHANGE = ['people_new', 'roster_added', 'roster_moved', 'roster_ended', 'teams_new', 'teams_changed', 'teams_refiled', 'roster_refiled', 'seasons_new', 'coach_links_added', 'coach_links_ended', 'suggestions_new'];
const changes = (c: Record<string, number>) => Object.fromEntries(CHANGE.filter((k) => c[k]).map((k) => [k, c[k]]));
const seasonsOfTeams = async () => (await db.store().query(`SELECT t.gotsport_team_id AS gs, s.name, t.name AS team FROM teams t JOIN seasons s ON s.id = t.season_id WHERE t.gotsport_team_id IS NOT NULL ORDER BY t.gotsport_team_id`)).rows;

describe('inferred seasons', () => {
  it('files each team in its own season, makes the seasons, and a re-import changes nothing', async () => {
    const t = await runFile('teams', null);
    expect(t.run.season_mode).toBe('infer');
    expect(t.preview).toMatchObject({ teams_new: 3, seasons_new: 3, 'season:2026-27': 1, 'season:2025-26': 1, 'season:Unknown': 1, teams_unknown_season: 1 });
    expect(t.applied).toMatchObject({ teams_new: 3, seasons_new: 3 });
    expect(await seasonsOfTeams()).toEqual([
      { gs: '800001', name: '2026-27', team: 'TEST B2014AC' },
      { gs: '800002', name: '2025-26', team: 'TEST B2014AC' }, // same name, another season: no clash, no rename
      { gs: '800003', name: 'Unknown', team: 'TEST GU10-U9' },
    ]);
    const s = (await db.store().query(`SELECT name, to_char(starts_on, 'YYYY-MM-DD') AS a, to_char(ends_on, 'YYYY-MM-DD') AS b FROM seasons ORDER BY name`)).rows;
    expect(s).toContainEqual({ name: '2026-27', a: '2026-08-01', b: '2027-07-31' });
    const again = await runFile('teams', null);
    expect(changes(again.preview)).toEqual({});
    expect(changes(again.applied)).toEqual({});
  });

  it('puts a player on the team in that team\'s season, and a re-import changes nothing', async () => {
    await runFile('teams', null);
    const p = await runFile('players', null);
    expect(p.applied.roster_added).toBe(2);
    const r = (await db.store().query(`SELECT s.name FROM roster_memberships m JOIN seasons s ON s.id = m.season_id WHERE m.role = 'player' ORDER BY s.name`)).rows.map((x: any) => x.name);
    expect(r).toEqual(['2026-27', 'Unknown']);
    expect(changes((await runFile('players', null)).applied)).toEqual({});
  });

  it('re-files teams that were all put in one season, with their roster rows and an audit trail, then changes nothing', async () => {
    const one = await mkSeason('2027 Spring', '2027-01-01', '2027-06-30');
    await runFile('teams', one.id);
    await runFile('players', one.id);
    const hand = (await db.store().query(`INSERT INTO teams (season_id, name, created_by) VALUES ($1, 'Hand made', 'person@example.org') RETURNING id`, [one.id])).rows[0].id;
    expect((await seasonsOfTeams()).map((t: any) => t.name)).toEqual(['2027 Spring', '2027 Spring', '2027 Spring']);
    const auditBefore = await countRows(db.store(), 'people_audit_log');
    const rosterBefore = await countRows(db.store(), 'roster_memberships');

    const fix = await runFile('teams', null);
    expect(fix.preview).toMatchObject({ teams_refiled: 3, roster_refiled: 2, seasons_new: 3 });
    expect(fix.applied).toMatchObject({ teams_refiled: 3, roster_refiled: 2, seasons_new: 3 });
    expect((await seasonsOfTeams()).map((t: any) => t.name)).toEqual(['2026-27', '2025-26', 'Unknown']);
    expect((await db.store().query(`SELECT season_id FROM teams WHERE id = $1`, [hand])).rows[0].season_id).toBe(one.id); // by hand: left alone
    expect(await countRows(db.store(), 'roster_memberships')).toBe(rosterBefore); // nothing deleted or added
    const bad = (await db.store().query(`SELECT COUNT(*)::int AS n FROM roster_memberships m JOIN teams t ON t.id = m.team_id WHERE m.season_id <> t.season_id`)).rows[0].n;
    expect(bad).toBe(0);
    const audit = (await db.store().query(`SELECT entity, COUNT(*)::int AS n FROM people_audit_log WHERE actor = $1 GROUP BY entity ORDER BY entity`, [`gotsport:${fix.run.id}`])).rows;
    expect(audit).toEqual([{ entity: 'import', n: 3 }, { entity: 'roster', n: 2 }, { entity: 'team', n: 3 }]);
    expect(await countRows(db.store(), 'people_audit_log')).toBeGreaterThan(auditBefore);

    expect(changes((await runFile('teams', null)).applied)).toEqual({});
    expect(changes((await runFile('players', null)).applied)).toEqual({});
  });

  it('an optional season override files everything there, as before', async () => {
    const one = await mkSeason('Override', '2027-01-01', '2027-06-30');
    const t = await runFile('teams', one.id);
    expect(t.applied.seasons_new ?? 0).toBe(0);
    expect((await seasonsOfTeams()).map((x: any) => x.name)).toEqual(['Override', 'Override', 'Override']);
  });
});
