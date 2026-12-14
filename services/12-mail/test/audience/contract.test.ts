// Resolver contract tests R1 to R20 (plan review 2.2): fixtures in, address rows out. The families are built through the
// real API on PGlite, and the resolver SQL runs as written. Suppression is a stand-in (M5 is a separate PR).
import { mkAddress, mkPerson, mkRoster } from '../helpers/api';
import { api, countRows } from '../helpers/api';
import { manager } from '../helpers/auth';
import { useFakeClock } from '../helpers/clock';
import { useTestDb } from '../helpers/pg';
import { addrs, adult, fakeSuppressions, joeyFamily, MAIL, onTeam, ownAddress, relate, resolve, seasons, TODAY } from '../helpers/audience-world';

const db = useTestDb();
useFakeClock(`${TODAY}T12:00:00Z`);
const sql = (s: string, p: unknown[] = []) => db.store().query(s, p);
const names = (r: any) => r.addresses.map((a: any) => a.players.map((p: any) => p.first_name));

describe('R1 to R3: who is mailed, by deliver_to', () => {
  it('R1 contacts: dad, mom and Joey own address, one mail each, greeting is the owner, names are Joey', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(addrs(r)).toEqual([MAIL.dad, MAIL.joey, MAIL.mom].sort());
    const by = Object.fromEntries(r.addresses.map((a) => [a.address_norm, a]));
    expect(by[MAIL.dad]).toMatchObject({ first_name: 'John', greeting_person_id: f.dad.person.id });
    expect(by[MAIL.mom]).toMatchObject({ first_name: 'Jane', greeting_person_id: f.mom.person.id });
    expect(by[MAIL.joey]).toMatchObject({ first_name: 'Joey', greeting_person_id: f.joey.id });
    for (const a of r.addresses) expect(a.players.map((p) => p.first_name)).toEqual(['Joey']);
    // the mail_recipient_players shape: player, the link that matched, the address owner
    expect(by[MAIL.mom].players[0]).toEqual({ player_id: f.joey.id, first_name: 'Joey', link_id: expect.any(String), person_id: f.mom.person.id });
    expect(r.counts).toMatchObject({ subjects: 1, addresses_to_mail: 3, players_reached: 1, no_reachable_address: 0 });
    expect(r.empty).toBe(false);
  });

  it('R2 subjects: only the player own address', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    const r = await resolve({ deliver_to: 'subjects', rule: { team_id: t.u12.id } });
    expect(addrs(r)).toEqual([MAIL.joey]);
    expect(r.addresses[0].players.map((p) => p.first_name)).toEqual(['Joey']);
  });

  it('R3 both: the same three, no duplicates (Joey own address comes from two sides and stays one row)', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    const r = await resolve({ deliver_to: 'both', rule: { team_id: t.u12.id } });
    expect(addrs(r)).toEqual([MAIL.dad, MAIL.joey, MAIL.mom].sort());
    expect(new Set(addrs(r)).size).toBe(r.addresses.length);
    expect(r.addresses.find((a) => a.address_norm === MAIL.joey)!.players).toHaveLength(1);
  });
});

describe('R4 to R6: shared address and suppression', () => {
  async function shared() {
    const t = await seasons();
    const joey = await mkPerson({ first_name: 'Joey', last_name: 'Doe', is_player: true });
    const dad = await adult('John', 'Doe', MAIL.family);
    const mom = await mkPerson({ first_name: 'Jane', last_name: 'Roe' });
    await mkAddress(mom.id, MAIL.family);
    await relate(joey.id, dad.person.id);
    await relate(joey.id, mom.id);
    await onTeam(t.u12.id, joey.id, '2026-08-15');
    return { t, joey, dad, mom };
  }

  it('R4 two parents on one address: one row, no greeting name, one player entry', async () => {
    const { t } = await shared();
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(r.addresses).toHaveLength(1);
    expect(r.addresses[0]).toMatchObject({ address_norm: MAIL.family, first_name: null, greeting_person_id: null });
    expect(r.addresses[0].owner_ids).toHaveLength(2);
    expect(r.addresses[0].players).toHaveLength(1);
  });

  it('R5 marketing suppression on the shared address: skipped for marketing, mailed for guaranteed, one skip row with a reason', async () => {
    const { t } = await shared();
    const sup = fakeSuppressions({ [MAIL.family]: { marketing: 'unsubscribed' } });
    const m = await resolve({ rule: { team_id: t.u12.id }, type: 'marketing' }, sup);
    expect(m.addresses).toHaveLength(0);
    expect(m.skipped).toEqual([expect.objectContaining({ address_norm: MAIL.family, reason: 'unsubscribed' })]);
    expect(m.counts.skipped_by_reason).toEqual({ unsubscribed: 1 });
    expect(m.only_suppressed).toEqual([expect.objectContaining({ first_name: 'Joey', reasons: ['unsubscribed'] })]);
    expect(m.no_reachable_address).toHaveLength(0);
    const g = await resolve({ rule: { team_id: t.u12.id }, type: 'guaranteed' }, sup);
    expect(addrs(g)).toEqual([MAIL.family]);
    expect(g.skipped).toHaveLength(0);
  });

  it('R6 a bounce skips both kinds', async () => {
    const { t } = await shared();
    const sup = fakeSuppressions({ [MAIL.family]: { marketing: 'bounced', guaranteed: 'bounced' } });
    for (const type of ['marketing', 'guaranteed'] as const) {
      const r = await resolve({ rule: { team_id: t.u12.id }, type }, sup);
      expect(r.addresses).toHaveLength(0);
      expect(r.skipped[0].reason).toBe('bounced');
    }
  });

  it('the stub says suppression was not checked, the real answer says it was', async () => {
    const { t } = await shared();
    expect((await resolve({ rule: { team_id: t.u12.id } })).suppression_checked).toBe(false);
    expect((await resolve({ rule: { team_id: t.u12.id } }, fakeSuppressions({}))).suppression_checked).toBe(true);
  });
});

describe('R7 and R8: a parent with three children', () => {
  async function pat() {
    const t = await seasons();
    const janet = await adult('Janet', 'Roe', MAIL.janet);
    const kids = [] as any[];
    for (const [first, last, team] of [['Jamie', 'Roe', t.u10], ['Joey', 'Roe', t.u12], ['Jo', 'Roe', t.u14]] as const) {
      const k = await mkPerson({ first_name: first, last_name: last, is_player: true, birth_year: 2014 });
      await relate(k.id, janet.person.id);
      await onTeam(team.id, k.id, '2026-08-15');
      kids.push(k);
    }
    return { t, janet, kids };
  }

  it('R7 all three teams (the whole season): one mail to Janet, three player rows, first names only', async () => {
    const { t, janet, kids } = await pat();
    const r = await resolve({ rule: { season_id: t.now.id } });
    expect(r.addresses).toHaveLength(1);
    expect(r.addresses[0].first_name).toBe('Janet');
    expect(r.addresses[0].players.map((p) => p.player_id).sort()).toEqual(kids.map((k) => k.id).sort());
    expect(r.addresses[0].players.map((p) => p.first_name)).toEqual(['Jamie', 'Jo', 'Joey']);
    expect(r.addresses[0].players.every((p) => p.person_id === janet.person.id)).toBe(true);
    expect(r.counts.players_reached).toBe(3);
  });

  it('R8 U12 only: the other two children are not in the mail', async () => {
    const { t } = await pat();
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(names(r)).toEqual([['Joey']]);
  });
});

describe('R9 to R12: history and ended links', () => {
  it('R9 last season: mailed through the links of that day; today the old team returns nobody, and says so', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u10last.id, f.joey.id, '2025-08-15', '2025-12-15');
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    const old = await resolve({ rule: { team_id: t.u10last.id, as_of: '2025-10-01' } });
    expect(addrs(old)).toEqual([MAIL.dad, MAIL.joey, MAIL.mom].sort());
    const today = await resolve({ rule: { team_id: t.u10last.id } });
    expect(today.addresses).toHaveLength(0);
    expect(today.empty).toBe(true);
    expect(today.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['AS_OF_OUTSIDE_SEASON', 'EMPTY_AUDIENCE']));
    // age group U10 today is the new U10 team, which Joey is not on
    expect((await resolve({ rule: { age_group: 'U10' } })).addresses).toHaveLength(0);
  });

  it('R10 mid-season switch U12 to U14 on 2026-11-01: each day reads one team; any time this season reads both; each address once', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    const row = await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    expect((await api().post(`/roster/${row.id}/move`).set(manager()).send({ to_team_id: t.u14.id, moved_on: '2026-11-01' })).status).toBe(201);
    const n = async (rule: any) => (await resolve({ rule })).addresses.length;
    expect(await n({ team_id: t.u12.id, as_of: '2026-10-15' })).toBe(3);
    expect(await n({ team_id: t.u14.id, as_of: '2026-10-15' })).toBe(0);
    expect(await n({ team_id: t.u14.id, as_of: '2026-11-15' })).toBe(3);
    expect(await n({ team_id: t.u12.id, as_of: '2026-11-15' })).toBe(0);
    expect(await n({ team_id: t.u12.id, window: 'any_time_in_season' })).toBe(3); // left U12, was on it this season
    const both = await resolve({ rule: { season_id: t.now.id, window: 'any_time_in_season' } });
    expect(both.addresses).toHaveLength(3);
    expect(both.counts.subjects).toBe(1);
  });

  it('R11 Mom link ended yesterday: Mom is not mailed, Dad and Joey are; the history row stays', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    const { rows } = await sql(`SELECT l.id FROM player_recipients l JOIN person_contact_points pe ON pe.id = l.person_contact_point_id WHERE pe.person_id = $1`, [f.mom.person.id]);
    expect((await api().post(`/player-recipients/${rows[0].id}/end`).set(manager()).send({ ended_on: '2026-12-12' })).status).toBe(200);
    expect(addrs(await resolve({ rule: { team_id: t.u12.id } }))).toEqual([MAIL.dad, MAIL.joey].sort());
    expect(await countRows(db.store(), 'player_recipients', `id = '${rows[0].id}'`)).toBe(1);
    // and on a day before it ended she is still reachable
    expect(addrs(await resolve({ rule: { team_id: t.u12.id, as_of: '2026-12-01' } }))).toContain(MAIL.mom);
  });

  it('R12 relationship ended but the link was left open (data error): the stale link mails nobody', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    await sql(`UPDATE person_relationships SET ended_on = '2026-12-01', end_reason = 'data_fix' WHERE id = $1`, [f.momRel.id]);
    const { rows } = await sql(`SELECT ended_on FROM player_recipients WHERE relationship_id = $1`, [f.momRel.id]);
    expect(rows[0].ended_on).toBeNull(); // the link really is still open
    expect(addrs(await resolve({ rule: { team_id: t.u12.id } }))).toEqual([MAIL.dad, MAIL.joey].sort());
  });
});

describe('R13 to R16: gaps and people who cannot be mailed', () => {
  it('R13 a player with no address: not an address row, listed once in no_reachable_address', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    const riley = await mkPerson({ first_name: 'Riley', last_name: 'Roe', is_player: true });
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    await onTeam(t.u12.id, riley.id, '2026-08-15');
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(r.addresses).toHaveLength(3);
    expect(r.no_reachable_address).toEqual([{ person_id: riley.id, first_name: 'Riley', last_name: 'Roe' }]);
    expect(r.counts).toMatchObject({ subjects: 2, players_reached: 1, no_reachable_address: 1 });
  });

  it('R13b the only address is removed or the link has no usable owner: the player is listed too', async () => {
    const t = await seasons();
    const joey = await mkPerson({ first_name: 'Joey', last_name: 'Doe', is_player: true });
    const mom = await adult('Jane', 'Roe', MAIL.mom);
    await relate(joey.id, mom.person.id);
    await onTeam(t.u12.id, joey.id, '2026-08-15');
    await sql(`UPDATE people SET status = 'archived' WHERE id = $1`, [mom.person.id]);
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(r.addresses).toHaveLength(0);
    expect(r.no_reachable_address.map((p) => p.person_id)).toEqual([joey.id]);
    expect(r.warnings.map((w) => w.code)).toContain('NO_ADDRESSES');
  });

  it('R14 birth-year audience: players without a birth year are left out and counted, in range only', async () => {
    const f = await joeyFamily(); // 2014
    const old = await mkPerson({ first_name: 'Jamie', last_name: 'Doe', is_player: true, birth_year: 2009 });
    await ownAddress(old.id, 'jamie.doe@example.test');
    const none = await mkPerson({ first_name: 'Jo', last_name: 'Doe', is_player: true });
    await ownAddress(none.id, 'jo.doe@example.test');
    const r = await resolve({ rule: { birth_year: { from: 2013, to: 2015 } } });
    expect(addrs(r)).toEqual([MAIL.dad, MAIL.joey, MAIL.mom].sort());
    expect(r.no_birth_year).toEqual([{ person_id: none.id, first_name: 'Jo', last_name: 'Doe' }]);
    expect(r.counts.no_birth_year).toBe(1);
    expect(f.joey.id).toBeTruthy();
    // one year only, and the open ends
    expect((await resolve({ rule: { birth_year: { to: 2010 } } })).counts.subjects).toBe(1);
    expect((await resolve({ rule: { birth_year: { from: 2014 } } })).counts.subjects).toBe(1);
  });

  it('R15 archived or deceased owner, and a deceased player, are never mailed or named', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    const jamie = await mkPerson({ first_name: 'Jamie', last_name: 'Doe', is_player: true });
    await relate(jamie.id, f.mom.person.id);
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    await onTeam(t.u12.id, jamie.id, '2026-08-15');
    await sql(`UPDATE people SET status = 'archived' WHERE id = $1`, [f.dad.person.id]);
    expect((await api().patch(`/people/${jamie.id}`).set(manager()).send({ status: 'deceased' })).status).toBe(200);
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(addrs(r)).toEqual([MAIL.joey, MAIL.mom].sort());
    expect(r.addresses.find((a) => a.address_norm === MAIL.mom)!.players.map((p) => p.first_name)).toEqual(['Joey']);
    expect(r.counts.subjects).toBe(1);
    // a deceased mom drops out too
    expect((await api().patch(`/people/${f.mom.person.id}`).set(manager()).send({ status: 'deceased' })).status).toBe(200);
    expect(addrs(await resolve({ rule: { team_id: t.u12.id } }))).toEqual([MAIL.joey]);
  });

  it('R16 a merged duplicate owner is ignored, the address is mailed once and greets the person kept', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    const dup = await mkPerson({ first_name: 'Jane', last_name: 'Roe' });
    await mkAddress(dup.id, MAIL.mom);
    await relate(f.joey.id, dup.id);
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    expect((await resolve({ rule: { team_id: t.u12.id } })).addresses.find((a) => a.address_norm === MAIL.mom)!.first_name).toBeNull(); // two owners
    await sql(`UPDATE people SET status = 'merged', merged_into_id = $2 WHERE id = $1`, [dup.id, f.mom.person.id]);
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(r.addresses.filter((a) => a.address_norm === MAIL.mom)).toHaveLength(1);
    expect(r.addresses.find((a) => a.address_norm === MAIL.mom)).toMatchObject({ first_name: 'Jane', greeting_person_id: f.mom.person.id });
  });
});

describe('R17 and R18: addresses are matched after they are normalized', () => {
  it('R17 case and spaces fold to one address; a plus tag is a different address (rule chosen: plus tags are NOT merged)', async () => {
    const t = await seasons();
    const joey = await mkPerson({ first_name: 'Joey', last_name: 'Doe', is_player: true });
    const a = await mkPerson({ first_name: 'John', last_name: 'Doe' });
    const b = await mkPerson({ first_name: 'Jane', last_name: 'Roe' });
    const c = await mkPerson({ first_name: 'Robin', last_name: 'Roe' });
    await mkAddress(a.id, '  DAD.Doe@Example.TEST ');
    await mkAddress(b.id, 'dad.doe@example.test');
    await mkAddress(c.id, 'dad.doe+club@example.test');
    for (const p of [a, b, c]) await relate(joey.id, p.id);
    await onTeam(t.u12.id, joey.id, '2026-08-15');
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(addrs(r)).toEqual(['dad.doe+club@example.test', 'dad.doe@example.test']);
    expect(r.addresses.find((x) => x.address_norm === 'dad.doe@example.test')!.owner_ids).toHaveLength(2);
  });

  it('R18 an upper case domain or accented name is stored once, and the same suppression applies', async () => {
    const t = await seasons();
    const joey = await mkPerson({ first_name: 'Joey', last_name: 'Doe', is_player: true });
    const a = await adult('John', 'Doe', 'Zoë.Doe@EXAMPLE.TEST');
    await relate(joey.id, a.person.id);
    await onTeam(t.u12.id, joey.id, '2026-08-15');
    const sup = fakeSuppressions({ 'zoë.doe@example.test': { marketing: 'unsubscribed' } });
    const r = await resolve({ rule: { team_id: t.u12.id } }, sup);
    expect(r.addresses).toHaveLength(0);
    expect(r.skipped[0].address_norm).toBe('zoë.doe@example.test');
  });
});

describe('R19: scale', () => {
  it('1,000 players and 1,800 addresses resolve in under 5 seconds on PGlite, each address once', async () => {
    // Bulk rows with plain SQL (ids built from a counter). The shape is the same as the API makes.
    const id = (kind: string, n: string) => `('${kind}0000000-0000-4000-8000-' || lpad(${n}::text, 12, '0'))::uuid`;
    await sql(`INSERT INTO seasons (id, name, starts_on, ends_on) VALUES ('50000000-0000-4000-8000-000000000001', 'Big', '2026-08-15', '2026-12-31')`);
    await sql(`INSERT INTO teams (id, season_id, name, age_group) VALUES ('70000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'Big U12', 'U12')`);
    await sql(`INSERT INTO people (id, first_name, last_name, is_player, birth_year) SELECT ${id('1', 'i')}, 'Jo', 'Doe', true, 2014 FROM generate_series(1, 1000) i`);
    await sql(`INSERT INTO people (id, first_name, last_name) SELECT ${id('2', 'i')}, 'Jane', 'Roe' FROM generate_series(1, 1800) i`);
    await sql(`INSERT INTO contact_points (id, channel, address, address_norm) SELECT ${id('3', 'i')}, 'email', 'p' || i || '@example.test', 'p' || i || '@example.test' FROM generate_series(1, 1800) i`);
    await sql(`INSERT INTO person_contact_points (id, person_id, contact_point_id) SELECT ${id('4', 'i')}, ${id('2', 'i')}, ${id('3', 'i')} FROM generate_series(1, 1800) i`);
    await sql(`INSERT INTO person_relationships (id, player_id, contact_id, relation, started_on) SELECT ${id('5', 'i')}, ${id('1', '((i - 1) % 1000 + 1)')}, ${id('2', 'i')}, 'parent', '2025-08-01' FROM generate_series(1, 1800) i`);
    await sql(`INSERT INTO player_recipients (id, player_id, person_contact_point_id, relationship_id, started_on) SELECT ${id('6', 'i')}, ${id('1', '((i - 1) % 1000 + 1)')}, ${id('4', 'i')}, ${id('5', 'i')}, '2025-08-01' FROM generate_series(1, 1800) i`);
    await sql(`INSERT INTO roster_memberships (id, season_id, team_id, person_id, role, started_on) SELECT ${id('8', 'i')}, '50000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', ${id('1', 'i')}, 'player', '2026-08-15' FROM generate_series(1, 1000) i`);
    const t0 = Date.now();
    const r = await resolve({ rule: { team_id: '70000000-0000-4000-8000-000000000001' } });
    const ms = Date.now() - t0;
    expect(r.counts).toMatchObject({ subjects: 1000, addresses_to_mail: 1800, players_reached: 1000, no_reachable_address: 0 });
    expect(new Set(addrs(r)).size).toBe(1800);
    expect(ms).toBeLessThan(5000);
  }, 30000);
});

describe('R20: a rule that cannot work is an error, an empty result is flagged', () => {
  it('a day after today is refused', async () => {
    await expect(resolve({ rule: { as_of: '2026-12-14' } })).rejects.toMatchObject({ status: 422, code: 'AS_OF_IN_FUTURE' });
  });
  it('an unknown team, season or group is refused', async () => {
    const none = '99999999-9999-4999-8999-999999999999';
    await expect(resolve({ rule: { team_id: none } })).rejects.toMatchObject({ code: 'UNKNOWN_TEAM' });
    await expect(resolve({ rule: { season_id: none } })).rejects.toMatchObject({ code: 'UNKNOWN_SEASON' });
    await expect(resolve({ rule: { group_id: none } })).rejects.toMatchObject({ code: 'UNKNOWN_GROUP' });
  });
  it('a team in another season than season_id is refused', async () => {
    const t = await seasons();
    await expect(resolve({ rule: { team_id: t.u12.id, season_id: t.last.id } })).rejects.toMatchObject({ code: 'TEAM_SEASON_MISMATCH' });
  });
  it('"any time this season" with no season at all is refused, not empty', async () => {
    await expect(resolve({ rule: { age_group: 'U12', window: 'any_time_in_season' } })).rejects.toMatchObject({ code: 'NO_SEASON' });
  });
  it('an empty result says empty and why', async () => {
    const t = await seasons();
    const r = await resolve({ rule: { team_id: t.u12.id } });
    expect(r).toMatchObject({ empty: true, addresses: [] });
    expect(r.warnings.map((w) => w.code)).toContain('EMPTY_AUDIENCE');
  });
  it('off season: the last season that ended is used and a warning says so', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u10last.id, f.joey.id, '2025-08-15', '2025-12-15');
    const r = await resolve({ rule: { role: 'player', window: 'any_time_in_season', as_of: '2026-03-01' } });
    expect(r.off_season).toBe(true);
    expect(r.seasons.map((s) => s.name)).toEqual(['2025-26 Fall']);
    expect(r.warnings.map((w) => w.code)).toContain('OFF_SEASON');
    expect(r.addresses).toHaveLength(3);
  });
  it('sms is not enabled', async () => {
    await expect(resolve({ rule: {}, channels: ['sms'] })).rejects.toMatchObject({ code: 'CHANNEL_NOT_ENABLED' });
  });
  it('contacts of a coach is refused: contacts belong to players', async () => {
    await expect(resolve({ rule: { role: 'coach' } })).rejects.toMatchObject({ code: 'ROLE_NEEDS_SUBJECTS' });
  });
});

describe('the other rules of v3 section 5', () => {
  it('coaches this season (subjects): own addresses; a coach on two teams is one row', async () => {
    const t = await seasons();
    const robin = await adult('Robin', 'Roe', 'robin.roe@example.test');
    await onTeam(t.u12.id, robin.person.id, '2026-08-15', undefined, 'coach');
    await onTeam(t.u14.id, robin.person.id, '2026-08-15', undefined, 'assistant_coach');
    const r = await resolve({ deliver_to: 'subjects', rule: { season_id: t.now.id, role: 'coach' } });
    expect(addrs(r)).toEqual(['robin.roe@example.test']);
    expect(r.addresses[0].players).toEqual([]); // a coach is not a player: no {{player_first_names}}
    const both = await mkRoster(t.u14.id, { person_id: robin.person.id, role: 'coach', started_on: '2026-08-15' });
    expect(both.id).toBeTruthy();
    expect((await resolve({ deliver_to: 'subjects', rule: { season_id: t.now.id, role: 'coach' } })).addresses).toHaveLength(1);
  });

  it('alumni (a former player, is_player false) are left out of team and birth-year audiences, but a group brings them in', async () => {
    const t = await seasons();
    const alum = await mkPerson({ first_name: 'Jamie', last_name: 'Doe', is_player: true, birth_year: 2005 });
    await ownAddress(alum.id, 'jamie.doe@example.test');
    await onTeam(t.u12.id, alum.id, '2025-08-15', '2025-12-15');
    await api().patch(`/people/${alum.id}`).set(manager()).send({ is_player: false });
    expect((await resolve({ deliver_to: 'subjects', rule: { team_id: t.u12.id } })).addresses).toHaveLength(0);
    expect((await resolve({ deliver_to: 'both', rule: { birth_year: { from: 2005, to: 2005 } } })).addresses).toHaveLength(0);
    const g = (await api().post('/groups').set(manager()).send({ name: 'Alumni', deliver_to: 'subjects', person_ids: [alum.id] })).body.data;
    const r = await resolve({ deliver_to: 'subjects', rule: { group_id: g.id } });
    expect(addrs(r)).toEqual(['jamie.doe@example.test']);
  });

  it('relation filter: only the guardians chosen; the player own address is not counted', async () => {
    const t = await seasons();
    const joey = await mkPerson({ first_name: 'Joey', last_name: 'Doe', is_player: true });
    await ownAddress(joey.id, MAIL.joey);
    const dad = await adult('John', 'Doe', MAIL.dad);
    const gran = await adult('Jane', 'Roe', MAIL.mom);
    await relate(joey.id, dad.person.id, 'parent');
    await relate(joey.id, gran.person.id, 'grandparent');
    await onTeam(t.u12.id, joey.id, '2026-08-15');
    expect(addrs(await resolve({ rule: { team_id: t.u12.id, relation: ['parent', 'guardian'] } }))).toEqual([MAIL.dad]);
    expect(addrs(await resolve({ rule: { team_id: t.u12.id, relation: ['grandparent'] } }))).toEqual([MAIL.mom]);
  });

  it('is_player false in a team audience, and person_status inactive, change who the subjects are', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    expect((await resolve({ rule: { team_id: t.u12.id, is_player: false } })).counts.subjects).toBe(0);
    await sql(`UPDATE people SET status = 'inactive' WHERE id = $1`, [f.joey.id]);
    expect((await resolve({ rule: { team_id: t.u12.id } })).counts.subjects).toBe(0);
    const inactive = await resolve({ rule: { team_id: t.u12.id, person_status: 'inactive' } });
    expect(addrs(inactive)).toEqual([MAIL.dad, MAIL.mom].sort()); // an inactive player is not mailed as himself
  });

  it('a removed address is not used', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    expect((await api().delete(`/people/${f.dad.person.id}/addresses/${f.dad.address.id}?reason=changed`).set(manager())).status).toBe(200);
    expect(addrs(await resolve({ rule: { team_id: t.u12.id } }))).toEqual([MAIL.joey, MAIL.mom].sort());
  });

  it('the answer is the same when run twice, and the numbers match the rows', async () => {
    const t = await seasons();
    const f = await joeyFamily();
    await onTeam(t.u12.id, f.joey.id, '2026-08-15');
    const a = await resolve({ deliver_to: 'both', rule: { team_id: t.u12.id } });
    const b = await resolve({ deliver_to: 'both', rule: { team_id: t.u12.id } });
    expect(b).toEqual(a);
    expect(a.counts.addresses_to_mail).toBe(a.addresses.length);
    expect(a.counts.addresses_skipped).toBe(a.skipped.length);
  });
});
