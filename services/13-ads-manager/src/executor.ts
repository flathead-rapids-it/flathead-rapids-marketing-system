// AWS Lambda entry for the ads executor (Terraform handler "dist/executor.handler", infra/terraform/ads.tf).
// Two kinds of event: an SQS message {job_id} (one per batch), or the hourly EventBridge schedule (platform truth check,
// cap check, stuck-job sweep). The AWS SDK clients come from the Lambda runtime and are loaded at first use.
import { createDb } from '@frys/db';
import type { FetchFn } from '@frys/ads-core';
import { discoverAdapters } from './adapters/index.js';
import type { QTx } from './core/repo.js';
import { handleSqs, runScheduled } from './executor/jobs.js';
import type { ExecutorDeps, JobQueue } from './executor/deps.js';
import { timedFetch } from './executor/http.js';

const runtimeImport = (name: string): Promise<any> => import(name); // not bundled: the Lambda runtime ships the SDK

let ready: { deps: ExecutorDeps; queue?: JobQueue } | undefined;

const realFetch: FetchFn = timedFetch(fetch); // 20 s limit, a timeout is an 'unknown' error (review H5)

async function build(): Promise<{ deps: ExecutorDeps; queue?: JobQueue }> {
  const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '1' }) as unknown as QTx;
  const names: Record<string, string> = JSON.parse(process.env.ADS_SECRET_NAMES ?? '{}');
  let sm: any;
  const deps: ExecutorDeps = {
    db,
    adapters: discoverAdapters(),
    secretNames: names,
    fetch: realFetch,
    now: () => new Date(),
    env: { ADS_ENABLED: process.env.ADS_ENABLED, ADS_LIVE_ALLOWED: process.env.ADS_LIVE_ALLOWED },
    // The secret name comes from the account row (credential_ref) and must be one of the five Terraform made.
    // shortcut: one secret per platform serves both purposes; a separate read-only secret needs a Terraform change.
    async credentials(account) {
      const ref = account.credential_ref;
      if (!ref || !Object.values(names).includes(ref)) throw new Error(`account ${account.platform_account_id} has no known credential secret`);
      const mod = await runtimeImport('@aws-sdk/client-secrets-manager');
      sm ??= new mod.SecretsManagerClient({});
      const out = await sm.send(new mod.GetSecretValueCommand({ SecretId: ref }));
      return JSON.parse(out.SecretString ?? '{}');
    },
    // shortcut: the consent service is not wired yet, so every plan is refused. Wire it before the first create (D1 handover).
    consent: async () => ({ ok: false, reason: 'consent check is not wired to the consent service yet' }),
  };
  let queue: JobQueue | undefined;
  const url = process.env.ADS_JOBS_QUEUE_URL;
  if (url) {
    queue = {
      async send(m) {
        const mod = await runtimeImport('@aws-sdk/client-sqs');
        await new mod.SQSClient({}).send(new mod.SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify({ job_id: m.job_id }), MessageGroupId: m.group_id, MessageDeduplicationId: m.dedup_id }));
      },
    };
  }
  return { deps, queue };
}

export const handler = async (event: any): Promise<unknown> => {
  ready ??= await build();
  if (Array.isArray(event?.Records)) return { results: await handleSqs(ready.deps, event) };
  return runScheduled(ready.deps, ready.queue);
};
