// Add account form: the checks and the secret-name choices. Pure, so it tests in node.
// The server (services/13-ads-manager/src/core/accounts.ts) is the real gate; these checks only save a round trip and mirror it.
import type { AdEnv, AdPlatform, NewAccountInput } from './ads-api';
import type { CredChannel } from './credentials-api';

/** The ads secrets an account of this platform may use: its own channel, plus the X sandbox channel for X. */
export function refOptions(channels: CredChannel[], platform: AdPlatform): CredChannel[] {
  return channels.filter((c) => c.group === 'ads' && (c.id === platform || (platform === 'x_ads' && c.id === 'x_sandbox')));
}

/** Sandbox accounts use the sandbox secret where there is one; production accounts never do. Null = no lane problem. */
export function laneProblem(channels: CredChannel[], platform: AdPlatform, env: AdEnv, ref: string | null): string | null {
  const sandbox = platform === 'x_ads' ? channels.find((c) => c.id === 'x_sandbox')?.secret_name : undefined;
  if (!sandbox) return null;
  if (env === 'sandbox' && ref !== sandbox) return 'A sandbox X account must use the X sandbox credential.';
  if (env === 'production' && ref === sandbox) return 'A production account must not use the sandbox credential.';
  return null;
}

/** Mirror of the server's checks on the fields the form sends. Returns the first problem in plain words, or null. */
export function accountProblem(i: NewAccountInput): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/.test(i.platform_account_id.trim())) return 'Enter the account id the platform shows (letters, digits, - and _, at least 3 characters).';
  if (i.display_name.trim().length > 80) return 'The name can be up to 80 characters.';
  const { daily_cap_cents: d, monthly_cap_cents: m } = i;
  if (i.env === 'production') {
    if (!i.credential_ref) return 'A production account needs a credential.';
    if (!(d && d > 0 && m && m > 0)) return 'A production account needs a daily cap and a monthly cap, both above $0.';
  }
  if (d != null && m != null && d > m) return 'The daily cap cannot be above the monthly cap.';
  return null;
}

/** An optional dollar box: '' = not set (null). Returns undefined for text that is not an amount. */
export function capCents(text: string): number | null | undefined {
  const t = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  const c = Math.round(Number(t) * 100);
  return c > 0 ? c : undefined;
}
