// The real app of the credentials Lambda. Loaded at the first request (see ../credentials-api.ts).
// Real dependencies: the database (audit rows, names) and Secrets Manager: describe, read and write only the names in
// CREDENTIAL_SECRET_NAMES (infra/terraform/ads-credentials.tf says the same in IAM). The SDK loads at first use, as in executor.ts.
import { createDb } from '@frys/db';
import type { QTx } from '../core/repo.js';
import type { CredentialsDeps, SecretStore } from '../routes/credentials.js';
import { grantConfigs } from './oauth-grant.js';
import { createCredentialsApp } from './app.js';

const runtimeImport = (name: string): Promise<any> => import(name);

export function realSecretStore(): SecretStore {
  const client = async () => { const mod = await runtimeImport('@aws-sdk/client-secrets-manager'); return { mod, sm: new mod.SecretsManagerClient({}) }; };
  return {
    async describe(name) {
      const { mod, sm } = await client();
      const d = await sm.send(new mod.DescribeSecretCommand({ SecretId: name }));
      const stages = d.VersionIdsToStages ?? {};
      const hasValue = Object.values(stages).some((v: any) => Array.isArray(v) && v.includes('AWSCURRENT'));
      const at: Date | undefined = d.LastChangedDate;
      return { hasValue, changedAt: at ? new Date(at).toISOString() : null };
    },
    async read(name) {
      const { mod, sm } = await client();
      const r = await sm.send(new mod.GetSecretValueCommand({ SecretId: name }));
      return typeof r.SecretString === 'string' ? r.SecretString : null;
    },
    async write(name, value) {
      const { mod, sm } = await client();
      await sm.send(new mod.PutSecretValueCommand({ SecretId: name, SecretString: value }));
    },
  };
}

export function realCredentialsDeps(env: NodeJS.ProcessEnv = process.env): CredentialsDeps {
  const out: CredentialsDeps = {};
  // CREDENTIAL_SECRET_NAMES: JSON map of channel id to secret name, made by Terraform. Not set: the routes answer 404 / 503.
  if (env.CREDENTIAL_SECRET_NAMES) {
    try { out.secretNames = JSON.parse(env.CREDENTIAL_SECRET_NAMES); out.secrets = realSecretStore(); } catch { console.error('CREDENTIAL_SECRET_NAMES is not valid JSON'); }
  }
  out.grants = grantConfigs(env); // AMAZON_REDIRECT_URI, AMAZON_LWA_REGION, PORTAL_URL (Terraform). Not set: that provider's routes answer 503.
  // No database settings (a local run): the routes answer 503 NOT_CONFIGURED.
  if (env.DATABASE_URL || env.DSQL_ENDPOINT) out.db = createDb({ ...env, DB_POOL_MAX: env.DB_POOL_MAX ?? '1' }) as unknown as QTx;
  return out;
}

export default createCredentialsApp(realCredentialsDeps());
