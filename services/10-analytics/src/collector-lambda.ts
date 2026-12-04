// AWS Lambda entry for the collector. EventBridge Scheduler sends { action } (see collector/index.ts).
// The Meta token comes from SECRET_ARNS at start-up, like the Publisher. It stays in memory.
import { createDb } from '@frys/db';
import { loadSecrets } from '@frys/lambda-http';
import { handleCollector, type CollectorEvent } from './collector/index.js';
import type { RawPut } from './collector/tick.js';

let ready: Promise<{ db: ReturnType<typeof createDb>; putRaw?: RawPut }> | undefined;

function init() {
  ready ??= (async () => {
    await loadSecrets();
    const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '1' });
    const bucket = process.env.AWS_S3_MEASURE_RAW_BUCKET;
    let putRaw: RawPut | undefined;
    if (bucket) {
      const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
      const s3 = new S3Client({});
      putRaw = async (key, body) => { await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/json' })); };
    }
    return { db, putRaw };
  })().catch((err) => { ready = undefined; throw err; });
  return ready;
}

export const handler = async (event: CollectorEvent) => {
  const { db, putRaw } = await init();
  const out = await handleCollector(event ?? {}, {
    db,
    fetch: globalThis.fetch,
    token: process.env.META_SYSTEM_USER_TOKEN,
    version: process.env.META_GRAPH_VERSION || 'v23.0',
    putRaw,
  });
  console.log(JSON.stringify({ msg: 'collector done', action: event?.action ?? 'tick', ...(typeof out === 'object' ? out : {}) }));
  return out;
};
