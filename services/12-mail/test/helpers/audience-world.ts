// Builds the families the resolver contract tests (plan review 2.2, R1 to R20) need, through the real API, on dates.
// Today is 2026-12-13 (useFakeClock). Last season ended 2025-12-15, this season runs 2026-08-15 to 2026-12-31.
import { resolveAudience, type AudienceResult, type AudienceSpec } from '../../src/lib/audience';
import type { Suppressions } from '../../src/lib/audience-suppression';
import { getStore } from '../../src/lib/db';
import { api, mkAddress, mkPerson, mkRelationship, mkRoster, mkSeason, mkTeam } from './api';
import { manager } from './auth';

export const TODAY = '2026-12-13';

/** Everything on example.test. Different surnames for Mom and Dad on purpose. */
export const MAIL = {
  joey: 'joey.doe@example.test',
  dad: 'dad.doe@example.test',
  mom: 'mom.roe@example.test',
  family: 'family.doe@example.test',
  janet: 'janet.roe@example.test',
};

/** A stand-in for M5. rules[address_norm] = the reason per kind of mail. */
export function fakeSuppressions(rules: Record<string, { marketing?: string; guaranteed?: string }>): Suppressions {
  return { checked: true, isSuppressed: async (_c, addr, purpose) => rules[addr]?.[purpose] ?? null };
}

export const resolve = (spec: Partial<AudienceSpec> & Pick<AudienceSpec, 'rule'>, sup?: Suppressions): Promise<AudienceResult> =>
  resolveAudience(getStore(), { deliver_to: 'contacts', today: TODAY, ...spec }, { suppressions: sup ?? { checked: false, isSuppressed: async () => null } });

export const addrs = (r: AudienceResult) => r.addresses.map((a) => a.address_norm).sort();

export async function seasons() {
  const last = await mkSeason('2025-26 Fall', '2025-08-15', '2025-12-15');
  const now = await mkSeason('2026-27 Fall', '2026-08-15', '2026-12-31');
  const u10last = await mkTeam(last.id, 'U10 Blue', { age_group: 'U10' });
  const u10 = await mkTeam(now.id, 'U10 Blue', { age_group: 'U10' });
  const u12 = await mkTeam(now.id, 'U12 Blue', { age_group: 'U12' });
  const u14 = await mkTeam(now.id, 'U14 Red', { age_group: 'U14' });
  return { last, now, u10last, u10, u12, u14 };
}

/** A person with one address. */
export async function adult(first_name: string, last_name: string, email: string, extra: Record<string, unknown> = {}) {
  const person = await mkPerson({ first_name, last_name, ...extra });
  const address = (await mkAddress(person.id, email)).data;
  return { person, address };
}

/** The player's own address, linked as "the player's own" (no relationship). */
export async function ownAddress(playerId: string, email: string, started_on = '2025-08-01') {
  const address = (await mkAddress(playerId, email)).data;
  const r = await api().post('/player-recipients').set(manager()).send({ player_id: playerId, person_contact_point_id: address.id, started_on });
  if (r.status !== 201) throw new Error(`ownAddress ${r.status} ${JSON.stringify(r.body)}`);
  return { address, link: r.body.data };
}

/** contact becomes the player's relation, and every current address of the contact gets a link. */
export async function relate(playerId: string, contactId: string, relation = 'parent', started_on = '2025-08-01') {
  return mkRelationship({ player_id: playerId, contact_id: contactId, relation, started_on });
}

/** Joey Doe (R1): player, born 2014, own address, Dad (John Doe), Mom (Jane Roe). Not on a team yet. */
export async function joeyFamily() {
  const joey = await mkPerson({ first_name: 'Joey', last_name: 'Doe', is_player: true, birth_year: 2014 });
  const own = await ownAddress(joey.id, MAIL.joey);
  const dad = await adult('John', 'Doe', MAIL.dad);
  const mom = await adult('Jane', 'Roe', MAIL.mom);
  const dadRel = (await relate(joey.id, dad.person.id)).data;
  const momRel = (await relate(joey.id, mom.person.id)).data;
  return { joey, own, dad, mom, dadRel, momRel };
}

export const onTeam = (teamId: string, personId: string, started_on: string, ended_on?: string, role = 'player') =>
  mkRoster(teamId, { person_id: personId, role, started_on, ...(ended_on ? { ended_on } : {}) });
