// The real dependencies of the routes on AWS: the database, the job queue and the kill Lambda.
// The API Lambda can queue jobs, invoke the kill function and (credentials page only) describe, read and write the exact secrets listed in infra/terraform/ads-credentials.tf.
// The SDK clients come from the Lambda runtime and load at first use, as in executor.ts.
import { createDb } from '@frys/db';
import type { QTx } from '../core/repo.js';
import type { JobQueue } from '../executor/deps.js';
import type { CredentialsDeps, SecretStore } from './credentials.js';

const runtimeImport = (name: string): Promise<any> => import(name);

/** Secrets Manager for Settings > Credentials. Only describe, read and write of the names in CREDENTIAL_SECRET_NAMES (IAM says the same). */
function realSecretStore(): SecretStore {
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

export function realApiDeps(env: NodeJS.ProcessEnv = process.env): CredentialsDeps {
  const out: CredentialsDeps = {};
  // CREDENTIAL_SECRET_NAMES: JSON map of channel id to secret name, made by Terraform. Not set: the credentials routes answer 404 / 503.
  if (env.CREDENTIAL_SECRET_NAMES) {
    try { out.secretNames = JSON.parse(env.CREDENTIAL_SECRET_NAMES); out.secrets = realSecretStore(); } catch { console.error('CREDENTIAL_SECRET_NAMES is not valid JSON'); }
  }
  // No database settings (a local run): the routes answer 503 NOT_CONFIGURED.
  if (env.DATABASE_URL || env.DSQL_ENDPOINT) out.db = createDb({ ...env, DB_POOL_MAX: env.DB_POOL_MAX ?? '1' }) as unknown as QTx;
  const url = env.ADS_JOBS_QUEUE_URL;
  if (url) {
    const queue: JobQueue = {
      async send(m) {
        const mod = await runtimeImport('@aws-sdk/client-sqs');
        await new mod.SQSClient({}).send(new mod.SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify({ job_id: m.job_id }), MessageGroupId: m.group_id, MessageDeduplicationId: m.dedup_id }));
      },
    };
    out.queue = queue;
  }
  const fn = env.ADS_KILL_FUNCTION;
  if (fn) {
    out.invokeKill = async (token, reason) => {
      const mod = await runtimeImport('@aws-sdk/client-lambda');
      const res = await new mod.LambdaClient({}).send(new mod.InvokeCommand({ FunctionName: fn, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify({ token, reason })) }));
      if (res.FunctionError) throw new Error('kill function error');
      return JSON.parse(Buffer.from(res.Payload ?? []).toString('utf8') || '{}');
    };
    // H3: flag changes go through the kill Lambda, which has the write rights. The token is the caller's own; owner_cli is never sent.
    out.invokeSetFlag = async (token, key, value) => {
      const mod = await runtimeImport('@aws-sdk/client-lambda');
      const res = await new mod.LambdaClient({}).send(new mod.InvokeCommand({ FunctionName: fn, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify({ action: 'set_flag', token, key, value })) }));
      if (res.FunctionError) throw new Error('kill function error');
      return JSON.parse(Buffer.from(res.Payload ?? []).toString('utf8') || '{}');
    };
  }
  return out;
}
