// Fixture people. Test data may use ONLY these names and fake domains. test/generic/fixture-lint.test.ts fails the
// build for anything else, so a real family's name or address can never land in the repo.
//
// The Joey Doe family: one player (Joey), two parents who live apart (Jane, John), and a shared family address.
export const FAKE_DOMAINS = ['example.com', 'example.org', 'example.net', 'example.test', 'simulator.amazonses.com'];

/** Names allowed in fixtures. Add to these lists only with invented names. */
export const ALLOWED_FIRST_NAMES = ['Joey', 'Jane', 'John', 'Jamie', 'Janet', 'Jo', 'Riley', 'Robin', 'Pat', 'Lee'];
export const ALLOWED_LAST_NAMES = ['Doe', 'Roe', 'Playerone', 'Blankdob'];

export const FAMILY = {
  joey: { first_name: 'Joey', last_name: 'Doe', is_player: true, birth_year: 2015 },
  jane: { first_name: 'Jane', last_name: 'Doe' },
  john: { first_name: 'John', last_name: 'Doe' },
  jamie: { first_name: 'Jamie', last_name: 'Doe', is_player: true }, // a sibling, second child of Jane
  riley: { first_name: 'Riley', last_name: 'Roe', is_player: true }, // another family
};

export const EMAILS = {
  jane: 'jane.doe@example.com',
  john: 'john.doe@example.com',
  family: 'doe.family@example.com',
  joey: 'joey.doe@example.com',
  riley: 'riley.roe@example.org',
};

export const isFakeAddress = (addr: string): boolean => {
  const m = /^[^\s@]+@([^\s@]+)$/.exec(addr.trim().toLowerCase());
  if (!m) return false;
  return FAKE_DOMAINS.some((d) => m[1] === d || m[1].endsWith(`.${d}`));
};

export function assertFakeAddress(addr: string): void {
  if (!isFakeAddress(addr)) throw new Error(`Test used a real-looking address: ${addr}. Use ${FAKE_DOMAINS.join(', ')}.`);
}
