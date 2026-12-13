// The ONE place the audience resolver learns "may this address get this kind of mail?".
// The resolver (audience.ts) only knows this small interface. M5 (suppression) writes the real one.
//
// INTEGRATION POINT FOR M5 (and for whoever builds the send, M7):
//   1. Write a class that reads mail_suppressions and answers isSuppressed() with M5's skipReason(type, rows) from lib/skip.ts.
//      Implement prefetch() as ONE query for all the addresses, so a 2,000 address audience is not 2,000 queries.
//   2. Return it from getSuppressions() below. Set `checked = true`.
//   3. The send start step must refuse to freeze recipients while AudienceResult.suppression_checked is false.
// Until then the routes use noSuppressions: every address looks mailable, and the preview says so (suppression_checked = false).
import { getStore } from './db.js';
import { DbSuppressions } from './send-suppressions.js';

export type Purpose = 'marketing' | 'guaranteed';
export interface AddressKey { channel: string; address_norm: string }

export interface Suppressions {
  /** true when the answers come from the real suppression table. The stub says false. */
  readonly checked: boolean;
  /** Called once with every address before isSuppressed. Optional. */
  prefetch?(keys: readonly AddressKey[]): Promise<void>;
  /** The skip reason (`bounced`, `unsubscribed`, ...) or null when the address may get this kind of mail. */
  isSuppressed(channel: string, addressNorm: string, purpose: Purpose): Promise<string | null>;
}

/** Placeholder until M5 lands: nothing is suppressed. NEVER send on this. */
export const noSuppressions: Suppressions = {
  checked: false,
  isSuppressed: async () => null,
};

/** The database-backed answer (mail_suppressions, via skip.ts). Wired by M7a, since a send must never run on the stub. */
export function getSuppressions(): Suppressions {
  return new DbSuppressions(getStore());
}
