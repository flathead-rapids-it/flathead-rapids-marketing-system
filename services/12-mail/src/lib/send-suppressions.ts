// The real answer to "may this address get this kind of mail?", over mail_suppressions (M5). Plugs into the resolver
// through getSuppressions() in audience-suppression.ts. The ORDER of the skip reasons is written here once:
//   1. invalid address                       (never reaches the suppression table)
//   2. bounce, complaint, block-all          (both types)
//   3. marketing opt-out / marketing block   (marketing only; skipReason() in skip.ts never applies it to guaranteed)
//   4. duplicate address in the same send    (the resolver groups by address, and the (send, channel, address) key backs it)
import type { AddressKey, Purpose, Suppressions } from './audience-suppression.js';
import type { Queryable } from './db.js';
import { skipReason, type SuppressionRow } from './skip.js';
import { normEmail } from './validate.js';

export class DbSuppressions implements Suppressions {
  readonly checked = true;
  private rows = new Map<string, SuppressionRow[]>();
  private loaded = new Set<string>();
  constructor(private q: Queryable) {}

  private key = (channel: string, norm: string) => `${channel}\u0000${norm}`;

  /** One query per 500 addresses, so a 2,000 address audience is 4 queries and not 2,000. */
  async prefetch(keys: readonly AddressKey[]): Promise<void> {
    const byChannel = new Map<string, string[]>();
    for (const k of keys) if (!this.loaded.has(this.key(k.channel, k.address_norm))) byChannel.set(k.channel, [...(byChannel.get(k.channel) ?? []), k.address_norm]);
    for (const [channel, all] of byChannel) {
      for (let i = 0; i < all.length; i += 500) {
        const chunk = all.slice(i, i + 500);
        const { rows } = await this.q.query(`SELECT address_norm, scope, source FROM mail_suppressions WHERE channel = $1 AND address_norm = ANY($2::text[])`, [channel, chunk]);
        for (const r of rows) this.rows.set(this.key(channel, r.address_norm), [...(this.rows.get(this.key(channel, r.address_norm)) ?? []), { scope: r.scope, source: r.source }]);
        for (const a of chunk) this.loaded.add(this.key(channel, a));
      }
    }
  }

  async isSuppressed(channel: string, addressNorm: string, purpose: Purpose): Promise<string | null> {
    if (channel === 'email' && normEmail(addressNorm) === null) return 'invalid_address';
    if (!this.loaded.has(this.key(channel, addressNorm))) await this.prefetch([{ channel, address_norm: addressNorm }]);
    return skipReason(purpose, this.rows.get(this.key(channel, addressNorm)) ?? []);
  }
}
