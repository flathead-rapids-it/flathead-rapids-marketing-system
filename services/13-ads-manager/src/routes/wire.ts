// The real dependencies of the routes on AWS: the database, the job queue and the kill Lambda.
// The API Lambda can queue jobs and invoke the kill function. It has NO Secrets Manager access: Settings > Credentials runs in its own Lambda (src/credentials/).
// The SDK clients come from the Lambda runtime and load at first use, as in executor.ts.
import { createDb } from '@frys/db';
import type { QTx } from '../core/repo.js';
import type { JobQueue } from '../executor/deps.js';
import type { ApiDeps } from './common.js';

const runtimeImport = (name: string): Promise<any> => import(name);

export function realApiDeps(env: NodeJS.ProcessEnv = process.env): ApiDeps {
  const out: ApiDeps = {};
  // No database settings (a local run): the routes answer 503 NOT_CONFIGURED.
  if (env.DATABASE_URL || env.DSQL_ENDPOINT) out.db = createDb({ ...env, DB_POOL_MAX: env.DB_POOL_MAX ?? '1' }) as unknown as QTx;
  try { out.secretNames = JSON.parse(env.ADS_SECRET_NAMES ?? '{}'); } catch { out.secretNames = {}; } // local runs only: in production the kill Lambda checks the names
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
    // Add or change an ad account: same path, same token rule. The body names a secret, never holds one.
    out.invokeAccount = async (token, action, id, body) => {
      const mod = await runtimeImport('@aws-sdk/client-lambda');
      const res = await new mod.LambdaClient({}).send(new mod.InvokeCommand({ FunctionName: fn, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify({ action, token, id, body })) }));
      if (res.FunctionError) throw new Error('kill function error');
      return JSON.parse(Buffer.from(res.Payload ?? []).toString('utf8') || '{}');
    };
  }
  return out;
}
