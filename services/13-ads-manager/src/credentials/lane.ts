// Lane check for credentials (review M4): a sandbox account must use the sandbox secret, a production account must not.
// Pure and secret-free: it compares secret NAMES only. `names` is ADS_SECRET_NAMES (platform key to secret name, e.g. x, x-sandbox).
// Returns a plain-text problem, or null when the pairing is fine.
//
// WIRING NEEDED (not done here, executor files belong to another worker): call it in src/executor.ts `credentials(account)` and
// in src/kill.ts readCredentials before reading the secret, and refuse to read when it returns text. See .review/ads-fixB-handover.md.

export interface LaneAccount { platform: string; env: string; credential_ref: string | null }

export function laneRefProblem(account: LaneAccount, names: Record<string, string>): string | null {
  const base = account.platform.replace(/_ads$/, '');
  const sandboxName = names[`${base}-sandbox`];
  if (!sandboxName) return null; // this platform has no separate sandbox secret (Meta has no sandbox; Google test accounts use their own account row)
  const prodName = names[base];
  if (account.env === 'sandbox' && account.credential_ref !== sandboxName) return `sandbox account at ${base} must use the sandbox secret`;
  if (account.env !== 'sandbox' && (account.credential_ref === sandboxName || (!!account.credential_ref && account.credential_ref !== prodName))) {
    return `production account at ${base} must use the production secret`;
  }
  return null;
}
