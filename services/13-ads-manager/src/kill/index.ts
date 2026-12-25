// Lambda entry of the kill switch (frys-staging-ads-kill, handler dist/kill/index.handler).
// Invoked directly by the API Lambda (or by the owner with `aws lambda invoke`), never from the queue.
// Event: { token: "<admin Entra JWT>", reason?: "text" } or { source: "owner_cli", owner_key: "<key>", reason? }. Answer: see KillResult in run.ts.
// Kept small and apart from the executor so a stuck job can never delay it. No ADS_ENABLED check on purpose.
import { discoverAdapters } from '../adapters/index.js';
import { runAccountWrite, runKill, runSetFlag, type AccountWriteResult, type KillDeps, type KillRequest, type KillResult, type SetFlagResult } from './run.js';

let deps: Promise<KillDeps> | undefined;

async function realDeps(): Promise<KillDeps> {
  // Loaded here, not at the top, so tests import run.ts without the database or AWS libraries.
  const [{ createDb }, { verifyToken }, sm] = await Promise.all([
    import('@frys/db'),
    import('@frys/auth-middleware'),
    import('@aws-sdk/client-secrets-manager'),
  ]);
  const db = createDb(process.env) as any;
  const client = new sm.SecretsManagerClient({ region: process.env.AWS_REGION });
  const names: Record<string, string> = JSON.parse(process.env.ADS_SECRET_NAMES ?? '{}');
  // ad_accounts.platform is meta_ads, google_ads...; the secrets are named meta, google... (docs/ads-naming.md).
  const secretFor = (platform: string): string | undefined => names[platform] ?? names[platform.replace(/_ads$/, '')];
  return {
    db,
    registry: discoverAdapters(),
    verify: async (token) => {
      const u = await verifyToken(token, { tenantId: process.env.ENTRA_TENANT_ID!, clientId: process.env.ENTRA_CLIENT_ID! });
      return { oid: u.oid, email: u.email, roles: u.roles };
    },
    readCredentials: async (ref, platform) => {
      const id = ref ?? secretFor(platform);
      if (!id) return undefined;
      const out = await client.send(new sm.GetSecretValueCommand({ SecretId: id }));
      return out.SecretString ? (JSON.parse(out.SecretString) as Record<string, string>) : undefined;
    },
    fetch: async (url, init) => {
      const r = await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) });
      return { status: r.status, headers: r.headers, text: () => r.text() };
    },
    now: () => new Date(),
    // Break-glass key (L6). ADS_KILL_OWNER_SECRET is set by Terraform; the secret stays empty until the owner stores a key.
    ownerKey: async () => {
      const id = process.env.ADS_KILL_OWNER_SECRET;
      if (!id) return undefined;
      const out = await client.send(new sm.GetSecretValueCommand({ SecretId: id }));
      return out.SecretString?.trim() || undefined;
    },
  };
}

export const handler = async (event: KillRequest & { action?: unknown; key?: unknown; value?: unknown; id?: unknown; body?: unknown }): Promise<KillResult | SetFlagResult | AccountWriteResult> => {
  deps ??= realDeps();
  let d: KillDeps;
  try { d = await deps; } catch (e) {
    deps = undefined; // try again on the next call
    console.error('ads-kill start-up failed', e instanceof Error ? e.name : 'Error');
    throw e; // a direct invoker sees the failure; the alarm in ads-kill.tf fires
  }
  if (event?.action === 'set_flag') return runSetFlag(d, event); // H3: the API's flag path
  if (event?.action === 'account_create' || event?.action === 'account_update') return runAccountWrite({ db: d.db, verify: d.verify, secretNames: JSON.parse(process.env.ADS_SECRET_NAMES ?? '{}') }, event); // admin form: add or change an ad account
  return runKill(d, event ?? {});
};
