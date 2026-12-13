// The ONE rule for "may this address get this kind of mail?". Pure: rows in, answer out. No database, no clock.
// The audience resolver (M3) and the send worker (M7) import it, so the rule is written once.
//
//   marketing   is stopped by ANY suppression row of the address (an opt-out, a staff block, a bounce, a complaint).
//   guaranteed  is NEVER stopped by an opt-out or a staff "marketing" block.
//               It IS stopped by a bounce or a complaint (the address does not work, or the person marked mail as spam),
//               and by a staff block with scope "all".
//
// shortcut: design.md 4.1 let a complaint through on guaranteed mail. The owner brief for M5 says complaints block it, so they do.
// DELETE /suppressions/:id refuses bounce and complaint rows, so nobody lifts them by accident. Lifting one needs a later, deliberate PR.
export type MailType = 'marketing' | 'guaranteed';
export type SuppressionScope = 'marketing' | 'all';
export type SuppressionSource = 'link' | 'one_click' | 'staff' | 'bounce' | 'complaint';
export interface SuppressionRow { scope: SuppressionScope; source: SuppressionSource }

/** Why the address is skipped, or null when it may be mailed. */
export type SkipReason = 'bounced' | 'complained' | 'blocked_all' | 'unsubscribed' | 'blocked_marketing' | null;

export function skipReason(type: MailType, rows: readonly SuppressionRow[]): SkipReason {
  // The order is the order the send report shows: a bounce is the most useful thing to tell a person.
  if (rows.some((r) => r.source === 'bounce')) return 'bounced';
  if (rows.some((r) => r.source === 'complaint')) return 'complained';
  if (rows.some((r) => r.scope === 'all')) return 'blocked_all';
  if (type === 'guaranteed') return null;
  if (rows.some((r) => r.source === 'link' || r.source === 'one_click')) return 'unsubscribed';
  if (rows.length) return 'blocked_marketing';
  return null;
}

/** Splits addresses into mailable and skipped. `rowsOf` returns the suppression rows of one address (already normalized). */
export function applySkips<T extends { address_norm: string }>(
  candidates: readonly T[],
  type: MailType,
  rowsOf: (addressNorm: string) => readonly SuppressionRow[]
): { send: T[]; skipped: { candidate: T; reason: Exclude<SkipReason, null> }[] } {
  const send: T[] = [];
  const skipped: { candidate: T; reason: Exclude<SkipReason, null> }[] = [];
  for (const c of candidates) {
    const reason = skipReason(type, rowsOf(c.address_norm));
    if (reason) skipped.push({ candidate: c, reason });
    else send.push(c);
  }
  return { send, skipped };
}

/** Where the address stands, for the people page. Worst first. */
export function addressMailState(rows: readonly SuppressionRow[]): 'bounced' | 'complained' | 'blocked' | 'opted_out' | null {
  if (rows.some((r) => r.source === 'bounce')) return 'bounced';
  if (rows.some((r) => r.source === 'complaint')) return 'complained';
  if (rows.some((r) => r.source === 'staff')) return 'blocked';
  if (rows.length) return 'opted_out';
  return null;
}
