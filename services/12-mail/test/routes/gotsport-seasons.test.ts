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
async function runFile(kind: keyof typeof FILES, seasonId: string | null, term: 'spring' | 'fall' | null = null) {
  const [header, rows] = FILES[kind];
  const q = (seasonId ? `season_id=${seasonId}&` : '') + (term ? `term=${term}&` : '');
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

describe('inferred seasons (year + Spring or Fall)', () => {
  it('with no term chosen, a team whose year is known but not its term is Unknown, with the year counted; a re-import changes nothing', async () => {
    const t = await runFile('teams', null);
    expect(t.run.season_mode).toBe('infer');
    expect(t.preview).toMatchObject({ teams_new: 3, seasons_new: 1, 'season:Unknown': 3, teams_unknown_season: 3, 'season_year_only:2027': 1, 'season_year_only:2026': 1 });
    expect(t.applied).toMatchObject({ teams_new: 3, seasons_new: 1 });
    expect((await seasonsOfTeams()).map((x: any) => x.name)).toEqual(['Unknown', 'Unknown', 'Unknown']);
    const again = await runFile('teams', null);
    expect(changes(again.preview)).toEqual({});
    expect(changes(again.applied)).toEqual({});
  });

  it('an assumed term files each team in a Spring or Fall season of a calendar year, with year and term stored', async () => {
    const t = await runFile('teams', null, 'spring');
    expect(t.run.season_mode).toBe('infer:spring');
    expect(t.preview).toMatchObject({ teams_new: 3, seasons_new: 3, 'season:2027 Spring': 1, 'season:2026 Spring': 1, 'season:Unknown': 1 });
    expect(await seasonsOfTeams()).toEqual([
      { gs: '800001', name: '2027 Spring', team: 'TEST B2014AC' },
      { gs: '800002', name: '2026 Spring', team: 'TEST B2014AC' }, // same name, another season: no clash, no rename
      { gs: '800003', name: 'Unknown', team: 'TEST GU10-U9' },
    ]);
    const s = (await db.store().query(`SELECT name, year, term, to_char(starts_on, 'YYYY-MM-DD') AS a, to_char(ends_on, 'YYYY-MM-DD') AS b FROM seasons ORDER BY name`)).rows;
    expect(s).toContainEqual({ name: '2027 Spring', year: 2027, term: 'Spring', a: '2027-01-01', b: '2027-06-30' });
    expect(s).toContainEqual({ name: 'Unknown', year: null, term: null, a: '1900-01-01', b: '1900-01-01' });
    expect(changes((await runFile('teams', null, 'spring')).applied)).toEqual({});
    const fall = await runFile('teams', null, 'fall'); // another choice re-files, and says so
    expect(fall.preview).toMatchObject({ teams_refiled: 2, 'season:2026 Fall': 1, 'season:2025 Fall': 1 });
  });

  it('puts a player on the team in that team\'s season, and a re-import changes nothing', async () => {
    await runFile('teams', null, 'spring');
    const p = await runFile('players', null, 'spring');
    expect(p.applied.roster_added).toBe(2);
    const r = (await db.store().query(`SELECT s.name FROM roster_memberships m JOIN seasons s ON s.id = m.season_id WHERE m.role = 'player' ORDER BY s.name`)).rows.map((x: any) => x.name);
    expect(r).toEqual(['2027 Spring', 'Unknown']);
    expect(changes((await runFile('players', null, 'spring')).applied)).toEqual({});
  });

  it('re-files old-style seasons into Spring / Fall seasons with an audit trail, retires the emptied ones, deletes nothing, then changes nothing', async () => {
    const old1 = await mkSeason('2026-27', '2026-08-01', '2027-07-31');
    const old2 = await mkSeason('2025-26', '2025-08-01', '2026-07-31');
    const spring = await mkSeason('2027 Spring', '2027-01-01', '2027-06-30');
    await runFile('teams', old1.id);
    await runFile('players', old1.id);
    const hand = (await db.store().query(`INSERT INTO teams (season_id, name, created_by) VALUES ($1, 'Hand made', 'person@example.org') RETURNING id`, [spring.id])).rows[0].id;
    await db.store().query(`UPDATE teams SET season_id = $1 WHERE gotsport_team_id = '800002'`, [old2.id]);
    const auditBefore = await countRows(db.store(), 'people_audit_log');
    const rosterBefore = await countRows(db.store(), 'roster_memberships');
    const teamsBefore = await countRows(db.store(), 'teams');

    const fix = await runFile('teams', null, 'spring');
    expect(fix.applied).toMatchObject({ teams_refiled: 3, roster_refiled: 2, seasons_new: 2 }); // Unknown and 2026 Spring; 2027 Spring existed
    expect((await seasonsOfTeams()).map((t: any) => t.name)).toEqual(['2027 Spring', '2026 Spring', 'Unknown']);
    expect((await db.store().query(`SELECT season_id FROM teams WHERE id = $1`, [hand])).rows[0].season_id).toBe(spring.id); // by hand: left alone
    expect(await countRows(db.store(), 'roster_memberships')).toBe(rosterBefore); // nothing deleted or added
    expect(await countRows(db.store(), 'teams')).toBe(teamsBefore);
    expect((await db.store().query(`SELECT COUNT(*)::int AS n FROM roster_memberships m JOIN teams t ON t.id = m.team_id WHERE m.season_id <> t.season_id`)).rows[0].n).toBe(0);
    expect(await countRows(db.store(), 'people_audit_log')).toBeGreaterThan(auditBefore);

    // the old seasons are still there, retired, with an audit row each
    const olds = (await db.store().query(`SELECT name, retired_at IS NOT NULL AS retired FROM seasons WHERE name LIKE '____-__' ORDER BY name`)).rows;
    expect(olds).toEqual([{ name: '2025-26', retired: true }, { name: '2026-27', retired: true }]);
    const aud = (await db.store().query(`SELECT COUNT(*)::int AS n FROM people_audit_log WHERE entity = 'import' AND entity_id = ANY($1::uuid[]) AND changes ? 'season_retired'`, [[old1.id, old2.id]])).rows[0].n;
    expect(aud).toBe(2);
    const listed = (await api().get('/seasons').set(manager())).body.data.map((x: any) => x.name);
    expect(listed).not.toContain('2026-27');
    expect(listed).toContain('2027 Spring');
    expect((await api().get('/seasons?include_retired=1').set(manager())).body.data.map((x: any) => x.name)).toContain('2026-27');

    expect(changes((await runFile('teams', null, 'spring')).applied)).toEqual({});
    expect(changes((await runFile('players', null, 'spring')).applied)).toEqual({});
  });

  it('a bad term is refused', async () => {
    const r = await api().post('/gotsport/imports?term=winter&filename=t.csv').set(manager()).set('Content-Type', 'text/csv').send(csvOf(TEAM_HEADER, TEAMS));
    expect(r.status).toBe(400);
  });

  it('an optional season override files everything there, as before', async () => {
    const one = await mkSeason('Override', '2027-01-01', '2027-06-30');
    const t = await runFile('teams', one.id);
    expect(t.applied.seasons_new ?? 0).toBe(0);
    expect((await seasonsOfTeams()).map((x: any) => x.name)).toEqual(['Override', 'Override', 'Override']);
  });
});
