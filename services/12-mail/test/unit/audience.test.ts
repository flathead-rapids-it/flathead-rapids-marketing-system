// The pure parts of the resolver: rows in, rows out, no database. And the rule check.
import { finishAudience, groupByAddress, parseRule, type Candidate, type Subject } from '../../src/lib/audience';

const cand = (o: Partial<Candidate> & Pick<Candidate, 'address_norm' | 'owner_id'>): Candidate => ({
  channel: 'email', address: o.address_norm, owner_first: 'Jane', subject_id: 'p1', player_id: 'p1', player_first: 'Joey', link_id: 'l1', ...o,
});
const subj = (id: string, first = 'Joey'): Subject => ({ id, first_name: first, last_name: 'Doe', birth_year: 2014, is_player: true });

describe('groupByAddress', () => {
  it('turns many rows for one address into one entry', () => {
    const out = groupByAddress([
      cand({ address_norm: 'a@example.test', owner_id: 'o1', link_id: 'l1' }),
      cand({ address_norm: 'a@example.test', owner_id: 'o2', link_id: 'l2', owner_first: 'John' }),
      cand({ address_norm: 'b@example.test', owner_id: 'o3', link_id: 'l3' }),
    ]);
    expect(out.map((a) => a.address_norm)).toEqual(['a@example.test', 'b@example.test']);
    expect(out[0].players).toHaveLength(1); // one player, once
  });

  it('greets by name only when every row has the same owner', () => {
    const same = groupByAddress([cand({ address_norm: 'a@example.test', owner_id: 'o1' }), cand({ address_norm: 'a@example.test', owner_id: 'o1', player_id: 'p2', player_first: 'Jamie', link_id: 'l2' })]);
    expect(same[0]).toMatchObject({ first_name: 'Jane', greeting_person_id: 'o1' });
    const mixed = groupByAddress([cand({ address_norm: 'a@example.test', owner_id: 'o1' }), cand({ address_norm: 'a@example.test', owner_id: 'o2' })]);
    expect(mixed[0]).toMatchObject({ first_name: null, greeting_person_id: null, owner_ids: ['o1', 'o2'] });
  });

  it('lists each player once, first names in order, preferring the row that has a link', () => {
    const out = groupByAddress([
      cand({ address_norm: 'a@example.test', owner_id: 'o1', player_id: 'p1', link_id: null }),
      cand({ address_norm: 'a@example.test', owner_id: 'o1', player_id: 'p1', link_id: 'l9' }),
      cand({ address_norm: 'a@example.test', owner_id: 'o1', player_id: 'p3', player_first: 'Jamie', subject_id: 'p3', link_id: 'l2' }),
    ]);
    expect(out[0].players.map((p) => [p.first_name, p.link_id])).toEqual([['Jamie', 'l2'], ['Joey', 'l9']]);
  });

  it('a row with no player (a coach) gives an address with no players', () => {
    expect(groupByAddress([cand({ address_norm: 'a@example.test', owner_id: 'o1', player_id: null, player_first: null, link_id: null })])[0].players).toEqual([]);
  });

  it('the same text on another channel is another address', () => {
    expect(groupByAddress([cand({ address_norm: 'x', owner_id: 'o1' }), cand({ address_norm: 'x', owner_id: 'o1', channel: 'sms' })])).toHaveLength(2);
  });
});

describe('finishAudience', () => {
  const grouped = groupByAddress([
    cand({ address_norm: 'a@example.test', owner_id: 'o1', subject_id: 'p1' }),
    cand({ address_norm: 'b@example.test', owner_id: 'o2', subject_id: 'p2', player_id: 'p2', player_first: 'Jamie' }),
  ]);
  const key = (a: string) => `email\u0000${a}`;

  it('splits mailable from skipped and counts each list', () => {
    const f = finishAudience([subj('p1'), subj('p2', 'Jamie'), subj('p3', 'Jo')], grouped, new Map([[key('b@example.test'), 'bounced']]));
    expect(f.addresses.map((a) => a.address_norm)).toEqual(['a@example.test']);
    expect(f.skipped).toEqual([{ channel: 'email', address_norm: 'b@example.test', reason: 'bounced', subject_ids: ['p2'], player_ids: ['p2'] }]);
    expect(f.only_suppressed).toEqual([{ person_id: 'p2', first_name: 'Jamie', last_name: 'Doe', reasons: ['bounced'] }]);
    expect(f.no_reachable_address.map((p) => p.person_id)).toEqual(['p3']);
    expect(f.counts).toEqual({
      subjects: 3, addresses_to_mail: 1, addresses_skipped: 1, skipped_by_reason: { bounced: 1 }, players_reached: 1,
      no_reachable_address: 1, only_suppressed: 1, no_birth_year: 0,
    });
  });

  it('a player with two addresses, one skipped, is still reached and not "only suppressed"', () => {
    const two = groupByAddress([cand({ address_norm: 'a@example.test', owner_id: 'o1' }), cand({ address_norm: 'c@example.test', owner_id: 'o3', link_id: 'l3' })]);
    const f = finishAudience([subj('p1')], two, new Map([[key('a@example.test'), 'unsubscribed']]));
    expect(f.counts).toMatchObject({ players_reached: 1, only_suppressed: 0, addresses_to_mail: 1 });
  });
});

describe('parseRule', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  it('accepts every field', () => {
    expect(parseRule({ team_id: id, season_id: id, age_group: ' U12 ', role: 'player', is_player: true, birth_year: { from: 2014, to: 2015 }, person_status: 'active', relation: 'parent', group_id: id, as_of: '2026-12-01', window: 'any_time_in_season' }))
      .toEqual({ team_id: id, season_id: id, age_group: 'U12', role: 'player', is_player: true, birth_year: { from: 2014, to: 2015 }, person_status: 'active', relation: ['parent'], group_id: id, as_of: '2026-12-01', window: 'any_time_in_season' });
  });
  it('a single year is a range of one', () => {
    expect(parseRule({ birth_year: 2014 }).birth_year).toEqual({ from: 2014, to: 2014 });
  });
  it('refuses unknown fields, so a typo is not an empty filter', () => {
    expect(() => parseRule({ team: id })).toThrow(/Unknown field: team/);
    expect(() => parseRule({ birth_year: { from: 2014, until: 2015 } })).toThrow(/Unknown field/);
  });
  it('refuses bad values', () => {
    for (const bad of [{ team_id: 'x' }, { role: 'striker' }, { is_player: 'yes' }, { as_of: '2026-02-30' }, { birth_year: { from: 2016, to: 2014 } }, { birth_year: {} }, { birth_year: 'old' }, { relation: [] }, { relation: ['cousin'] }, { person_status: 'deceased' }, { window: 'forever' }, 'text', []]) {
      expect(() => parseRule(bad)).toThrow();
    }
  });
  it('a saved segment may not hold as_of', () => {
    expect(() => parseRule({ as_of: '2026-12-01' }, { allowAsOf: false })).toThrow(/Unknown field: as_of/);
  });
  it('an empty rule is allowed (everyone who is a player)', () => {
    expect(parseRule({})).toEqual({});
    expect(parseRule(undefined)).toEqual({});
  });
});
