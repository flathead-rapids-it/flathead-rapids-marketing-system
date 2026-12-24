// The real dependencies of the routes on AWS: the database, the job queue and the kill Lambda.
// The API Lambda holds no platform secrets; it can only queue jobs and invoke the kill function (infra/terraform/ads.tf).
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
  }
  return out;
}
