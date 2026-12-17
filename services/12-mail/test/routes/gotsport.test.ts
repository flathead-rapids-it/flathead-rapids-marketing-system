// GotSport CSV import. Real Express app, real SQL on PGlite, synthetic exports (invented people, real column headers).
import { api, countRows, mkSeason } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { COACH_HEADER, PLAYER_HEADER, TEAM_HEADER } from '../helpers/gotsport-headers';
import { useTestDb } from '../helpers/pg';

const db = useTestDb();
const clock = useFakeClock('2026-12-17T12:00:00Z');

const csvOf = (header: string[], rows: Record<string, string>[]) =>
  [header, ...rows.map((r) => header.map((h) => r[h] ?? ''))].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');

type Row = Record<string, string>;
const TEAMS: Row[] = [
  { 'Team ID': '900001', Team: 'TEST BU12', Gender: 'm', Age: 'U12', Level: 'Competitive', 'GotSoccer Team ID': '9000001', 'Primary Coach': 'Casey Coachman', 'Primary Coach Email': 'casey@example.org', 'Secondary Coach': 'Dana Assist', 'Secondary Coach Email': 'dana@example.org', 'Primary Manager': 'Nobody Found', 'Primary Manager Email': 'nobody@example.org' },
  { 'Team ID': '900002', Team: 'TEST GU10', Gender: 'f', Age: 'U10', Level: 'Competitive', 'GotSoccer Team ID': '9000002' },
  { 'Team ID': '900003', Team: 'TEST BU12', Gender: 'm', Age: 'U12', Level: '', 'GotSoccer Team ID': '' }, // same name as 900001
];
const COACHES: Row[] = [
  { 'First Name': 'Casey', 'Last Name': 'Coachman', Gender: 'm', 'Date of Birth': '1980-01-02', Email: 'casey@example.org', 'Mobile Phone Number': '(406) 555-0111', Address: '1 Test Way', City: 'Testville', 'State/Province': 'MT', 'Postal Code': '59901', 'Id Number': 'C1' },
  { 'First Name': 'Dana', 'Last Name': 'Assist', Gender: 'f', 'Date of Birth': '1985-05-05', Email: 'dana@example.org', 'Id Number': 'C2' },
  { 'First Name': 'Blank', 'Last Name': 'Dobson', Gender: 'm', 'Date of Birth': '', Email: 'blank@example.org', 'Id Number': 'C3' },
];
const P = (o: Row): Row => ({ Allergies: 'SENTINEL_ALLERGY', 'Medical Conditions': 'SENTINEL_MEDICAL', ...o });
const PLAYERS: Row[] = [
  P({ Id: '1001', 'First Name': 'Pat', 'Last Name': 'Playerone', Gender: 'm', 'Date of Birth': '2012-03-04', 'Alternate Email': 'family@example.org', Address: '2 Test Way', City: 'Testville', 'State/Province': 'MT', 'Postal Code': '59901', 'Mobile Phone Number': '4065550101',
    'Parent One First Name': 'Alex', 'Parent One Last Name': 'Playerone', 'Parent One Email': 'family@example.org', 'Parent One Phone Number': '406-555-0102',
    'Parent Two First Name': 'Sam', 'Parent Two Last Name': 'Playerone', 'Parent Two Email': 'sam@example.org', Team: '900001; 900001', 'Team Name': 'TEST BU12; TEST BU12' }),
  P({ Id: '1002', 'First Name': 'Kim', 'Last Name': 'Playerone', Gender: 'f', 'Date of Birth': '2014-06-07', 'Alternate Email': 'family@example.org',
    'Parent One First Name': 'Alex', 'Parent One Last Name': 'Playerone', 'Parent One Email': 'family@example.org', Team: '900002' }),
  P({ Id: '1003', 'First Name': 'pat', 'Last Name': 'PLAYERONE', Gender: 'm', 'Date of Birth': '2012-03-04', 'Alternate Email': 'family@example.org', 'Parent One First Name': 'Alex', 'Parent One Last Name': 'Playerone', 'Parent One Email': 'family@example.org' }), // second registration of Pat
  P({ Id: '1004', 'First Name': 'Pat', 'Last Name': 'Playeron', Gender: 'm', 'Date of Birth': '2012-03-04' }), // typo twin
  P({ Id: '1005', 'First Name': 'Lee', 'Last Name': 'Blankdob', Gender: 'm', 'Date of Birth': '' }),
  P({ Id: '1006', 'First Name': 'Bad', 'Last Name': 'Date', Gender: 'f', 'Date of Birth': 'notadate' }),
];

const upload = (kind: string, header: string[], rows: Record<string, string>[], seasonId: string) =>
  api().post(`/gotsport/imports?season_id=${seasonId}&filename=${kind}.csv`).set(manager()).set('Content-Type', 'text/csv').send(csvOf(header, rows));
const FILES = { teams: [TEAM_HEADER, TEAMS], coaches: [COACH_HEADER, COACHES], players: [PLAYER_HEADER, PLAYERS] } as const;

async function previewAll(id: string) {
  for (let i = 0; i < 100; i++) {
    const r = await api().post(`/gotsport/imports/${id}/preview`).set(manager()).send({});
    if (r.status !== 200) throw new Error(`preview ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.data.done) return r.body.data;
  }
  throw new Error('preview never finished');
}
async function applyAll(id: string, hash: string) {
  for (let i = 0; i < 100; i++) {
    const r = await api().post(`/gotsport/imports/${id}/apply`).set(manager()).send(i === 0 ? { preview_hash: hash } : {});
    if (r.status !== 200) throw new Error(`apply ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.data.done) return r.body.data;
  }
  throw new Error('apply never finished');
}
/** Upload, preview and apply one file. */
async function run(kind: keyof typeof FILES, seasonId: string, rows?: Record<string, string>[]) {
  const [header, dflt] = FILES[kind];
  const up = await upload(kind, header as string[], rows ?? (dflt as Record<string, string>[]), seasonId);
  if (up.status !== 201) throw new Error(`upload ${up.status} ${JSON.stringify(up.body)}`);
  const id = up.body.data.id as string;
  const pv = await previewAll(id);
  const ap = await applyAll(id, pv.preview_hash);
  return { id, preview: pv.counts as Record<string, number>, applied: ap.applied_counts as Record<string, number> };
}
const CHANGE = ['people_new', 'people_filled', 'gs_ids_linked', 'contact_emails_added', 'contact_phones_added', 'postal_added', 'relationships_added', 'roster_added', 'roster_moved', 'roster_ended', 'teams_new', 'teams_changed', 'coach_links_added', 'coach_links_ended', 'suggestions_new'];
const changes = (c: Record<string, number>) => Object.fromEntries(CHANGE.filter((k) => c[k]).map((k) => [k, c[k]]));
const TABLES = ['people', 'contact_points', 'person_contact_points', 'person_relationships', 'person_postal_addresses', 'roster_memberships', 'teams', 'gs_person_ids', 'gs_team_versions', 'gs_dup_suggestions', 'people_audit_log'];
const snapshot = async (skip: string[] = []) => Object.fromEntries(await Promise.all(TABLES.filter((t) => !skip.includes(t)).map(async (t) => [t, await countRows(db.store(), t)])));

let season: any;
beforeEach(async () => { season = await mkSeason('2026-27 Fall', '2026-08-01', '2027-07-31'); });

describe('upload', () => {
  it('detects each file by its header, whatever it is called', async () => {
    for (const [kind, [header, rows]] of Object.entries(FILES)) {
      const r = await api().post(`/gotsport/imports?season_id=${season.id}&filename=whatever.csv`).set(manager()).set('Content-Type', 'text/csv').send(csvOf(header as string[], rows as any));
      expect(r.status).toBe(201);
      expect(r.body.data.kind).toBe(kind);
    }
  });
  it('refuses a file that is none of the three, and an unknown season', async () => {
    const bad = await api().post(`/gotsport/imports?season_id=${season.id}`).set(manager()).set('Content-Type', 'text/csv').send('a,b\n1,2\n');
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('UNKNOWN_FILE');
    const ok = await api().post('/gotsport/imports?season_id=11111111-1111-4111-8111-111111111111').set(manager()).set('Content-Type', 'text/csv').send(csvOf(TEAM_HEADER, TEAMS));
    expect(ok.status).toBe(422);
  });
  it('writes only to its own tables, and keeps no health data', async () => {
    const SKIP = ['people_audit_log']; // the run itself is logged there on purpose
    const before = await snapshot(SKIP);
    const up = await upload('players', PLAYER_HEADER, PLAYERS, season.id);
    await previewAll(up.body.data.id);
    expect(await snapshot(SKIP)).toEqual(before);
    const { rows } = await db.store().query(`SELECT COUNT(*)::int AS n FROM gs_import_rows WHERE data::text LIKE '%SENTINEL%'`);
    expect(rows[0].n).toBe(0);
  });
});

describe('teams, coaches, players in order', () => {
  it('previews exactly what apply then does, and the data lands as designed', async () => {
    const t = await run('teams', season.id);
    expect(t.preview.teams_new).toBe(3);
    expect(t.applied.teams_new).toBe(3);
    expect(await countRows(db.store(), 'teams')).toBe(3);
    const names = (await db.store().query(`SELECT name FROM teams WHERE gotsport_team_id = '900003'`)).rows[0].name;
    expect(names).toBe('TEST BU12 (900003)'); // same name, other GotSport id: kept apart
    expect(t.applied.staff_not_found).toBe(3); // coaches are not imported yet

    const c = await run('coaches', season.id);
    expect(changes(c.preview)).toEqual(changes(c.applied));
    expect(c.applied.people_new).toBe(3);
    expect(await countRows(db.store(), 'people', 'birth_date IS NOT NULL')).toBe(2);
    expect(await countRows(db.store(), 'people', "last_name = 'Dobson' AND birth_date IS NULL")).toBe(1); // blank date, name unknown: created

    // the teams file again, now that the coaches exist: staff are linked with their role
    const t2 = await run('teams', season.id);
    expect(t2.applied.coach_links_added).toBe(2);
    expect(t2.applied.staff_not_found).toBe(1);
    expect((await db.store().query(`SELECT m.role FROM roster_memberships m JOIN teams t ON t.id = m.team_id WHERE t.gotsport_team_id = '900001' ORDER BY m.role`)).rows.map((r: any) => r.role)).toEqual(['assistant_coach', 'coach']);

    const p = await run('players', season.id);
    expect(changes(p.preview)).toEqual(changes(p.applied));
    expect(p.applied.rows_error).toBe(1); // the bad date; the other rows still applied
    // Pat (two lines joined) + Kim + Pat-typo twin + Lee are players; Alex and Sam are parents, Alex is one person on two children
    expect(await countRows(db.store(), 'people', 'is_player')).toBe(4);
    expect(await countRows(db.store(), 'people', "last_name = 'Playerone' AND NOT is_player")).toBe(2);
    expect(await countRows(db.store(), 'person_relationships')).toBe(3); // Pat-Alex, Pat-Sam, Kim-Alex
    expect(await countRows(db.store(), 'gs_person_ids', "kind = 'player'")).toBe(5); // 1001 and 1003 both point at Pat
    expect(await countRows(db.store(), 'roster_memberships', "role = 'player'")).toBe(2);
    expect(await countRows(db.store(), 'person_postal_addresses')).toBe(2); // Casey and Pat
    // the family address is one address, shared
    expect(await countRows(db.store(), 'contact_points', "address_norm = 'family@example.org'")).toBe(1);
    // typo twin: both people exist, a suggestion is open, nothing was merged
    expect(await countRows(db.store(), 'gs_dup_suggestions', "reason = 'name_typo' AND status = 'open'")).toBe(1);
    expect(await countRows(db.store(), 'people', "status = 'merged'")).toBe(0);
    // the import runs are on record
    const runs = await api().get('/gotsport/imports').set(manager());
    expect(runs.body.data.length).toBe(4);
    expect(runs.body.data.every((r: any) => r.file_sha256.length === 64 && r.uploaded_by)).toBe(true);
  });

  it('importing the same files again changes nothing', async () => {
    await run('teams', season.id); await run('coaches', season.id); await run('teams', season.id); await run('players', season.id);
    const before = await snapshot(['people_audit_log']);
    const auditBefore = await countRows(db.store(), 'people_audit_log', "entity <> 'import'");
    for (const kind of ['teams', 'coaches', 'players'] as const) {
      const again = await run(kind, season.id);
      expect(changes(again.preview)).toEqual({});
      expect(changes(again.applied)).toEqual({});
    }
    expect(await snapshot(['people_audit_log'])).toEqual(before);
    expect(await countRows(db.store(), 'people_audit_log', "entity <> 'import'")).toBe(auditBefore); // only the runs themselves are logged
    const last = await api().get('/gotsport/imports').set(manager());
    expect(last.body.data[0].file_notes.same_file_applied_in_run).toBeTruthy(); // the screen can say "this file was already imported"
  });
});

describe('roster changes since the last import', () => {
  it('shows moved and removed players, and keeps the old rows with an end date', async () => {
    await run('teams', season.id); await run('coaches', season.id); await run('players', season.id);
    clock.set('2027-01-10T12:00:00Z');
    const moved = PLAYERS.map((r) => (r.Id === '1001' ? { ...r, Team: '900002' } : r.Id === '1002' ? { ...r, Team: '' } : r));
    const [header] = FILES.players;
    const up = await upload('players', header as string[], moved, season.id);
    const pv = await previewAll(up.body.data.id);
    expect(pv.counts.roster_moved).toBe(1);
    expect(pv.counts.roster_ended).toBe(1);
    expect(pv.counts.roster_added).toBe(0);
    await applyAll(up.body.data.id, pv.preview_hash);
    const rows = (await db.store().query(`SELECT to_char(started_on, 'YYYY-MM-DD') AS s, to_char(ended_on, 'YYYY-MM-DD') AS e FROM roster_memberships WHERE role = 'player' ORDER BY started_on, ended_on`)).rows;
    expect(rows.length).toBe(3);
    expect(rows.filter((r: any) => r.e === '2027-01-10').length).toBe(2);
    expect(rows.filter((r: any) => r.e === null).length).toBe(1);
  });
});

describe('matching', () => {
  it('holds a row with a blank date of birth when the name is already known, and never creates a second person', async () => {
    await api().post('/people').set(manager()).send({ first_name: 'Lee', last_name: 'Blankdob', birth_year: 2013, is_player: true });
    await run('teams', season.id);
    const p = await run('players', season.id);
    expect(p.applied.rows_held).toBe(1);
    expect(await countRows(db.store(), 'people', "last_name = 'Blankdob'")).toBe(1);
    expect(await countRows(db.store(), 'gs_dup_suggestions', "reason = 'same_name_blank_field' AND person_b IS NULL")).toBe(1);
  });
  it('matches exactly on name + gender + date of birth (case and accents ignored) and fills a blank gender', async () => {
    const made = await api().post('/people').set(manager()).send({ first_name: 'Pat', last_name: 'Playerone', birth_year: 2012, is_player: true });
    await db.store().query(`UPDATE people SET birth_date = '2012-03-04' WHERE id = $1`, [made.body.data.id]);
    await run('teams', season.id);
    await run('players', season.id);
    expect(await countRows(db.store(), 'people', "first_name = 'Pat' AND last_name = 'Playerone'")).toBe(1);
    expect(await countRows(db.store(), 'people', "id = '" + made.body.data.id + "' AND gender = 'male'")).toBe(1);
  });
  it('suggests, and never merges, the same name with another date of birth', async () => {
    await run('teams', season.id);
    await run('players', season.id, [PLAYERS[0]]);
    await run('players', season.id, [{ ...PLAYERS[0], Id: '2001', 'Date of Birth': '2013-03-04', 'Parent One First Name': '', 'Parent Two First Name': '' }]);
    expect(await countRows(db.store(), 'people', "last_name = 'Playerone' AND is_player")).toBe(2);
    expect(await countRows(db.store(), 'gs_dup_suggestions', "reason = 'same_name_other_birth_date'")).toBe(1);
    const sug = await api().get('/gotsport/suggestions').set(manager());
    expect(sug.body.data.length).toBe(1);
    const d = await api().post(`/gotsport/suggestions/${sug.body.data[0].id}/dismiss`).set(manager());
    expect(d.status).toBe(200);
  });
  it('links a parent through a shared email, and only suggests when the name differs', async () => {
    await run('teams', season.id);
    await run('players', season.id, [PLAYERS[0]]);
    await run('players', season.id, [{ ...PLAYERS[1], 'Parent One First Name': 'Alexander' }]); // same family email, nearly the same name
    expect(await countRows(db.store(), 'people', "last_name = 'Playerone' AND NOT is_player")).toBe(3); // Alex, Sam, Alexander: nothing merged
    expect(await countRows(db.store(), 'gs_dup_suggestions', "reason = 'contact_name_variant'")).toBe(1);
  });
});

describe('parents', () => {
  it('a parent with the player\'s own name and email (Sr / Jr) is another person, not the player', async () => {
    await run('teams', season.id);
    const jr = { ...PLAYERS[1], 'First Name': 'Pat', 'Parent One First Name': 'Pat', 'Parent Two First Name': '' };
    const p = await run('players', season.id, [jr]);
    expect(p.applied.rows_error ?? 0).toBe(0);
    expect(await countRows(db.store(), 'people', "first_name = 'Pat'")).toBe(2);
    expect(await countRows(db.store(), 'person_relationships')).toBe(1);
  });
});

describe('run history and safety', () => {
  it('refuses apply without the preview hash of the preview that was looked at', async () => {
    const up = await upload('teams', TEAM_HEADER, TEAMS, season.id);
    await previewAll(up.body.data.id);
    const no = await api().post(`/gotsport/imports/${up.body.data.id}/apply`).set(manager()).send({});
    expect(no.status).toBe(400);
    const wrong = await api().post(`/gotsport/imports/${up.body.data.id}/apply`).set(manager()).send({ preview_hash: 'x' });
    expect(wrong.status).toBe(409);
    expect(await countRows(db.store(), 'teams')).toBe(0);
    const early = await upload('teams', TEAM_HEADER, TEAMS, season.id);
    expect((await api().post(`/gotsport/imports/${early.body.data.id}/apply`).set(manager()).send({ preview_hash: 'x' })).status).toBe(409);
  });
  it('needs a signed-in manager, and answers a preflight', async () => {
    expect((await api().get('/gotsport/imports')).status).toBe(401);
    expect((await api().options('/gotsport/imports').set('Origin', 'https://marketing.flatheadrapids.com')).status).toBe(204);
  });
  it('lists problems per row without stopping the file', async () => {
    const up = await upload('players', PLAYER_HEADER, PLAYERS, season.id);
    await previewAll(up.body.data.id);
    const r = await api().get(`/gotsport/imports/${up.body.data.id}`).set(manager());
    expect(r.body.data.counts.rows_error).toBe(1);
    expect(r.body.data.problems.some((p: any) => p.outcome === 'error')).toBe(true);
  });
});
