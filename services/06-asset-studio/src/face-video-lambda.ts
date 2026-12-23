// The face-video Lambda (infra/terraform/face-video.tf). Same code package and database role as Asset Studio.
// A message is {asset_id} (from the sweep) or an EventBridge catalog.asset.created event (after a delay, so the playback copy is usually there).
// One video at a time (900 s, ffmpeg layer, 4 GB /tmp); the queue's concurrency is capped in Terraform.
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '@frys/db';
import { scanVideo, type VideoDeps } from './face-video.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SqsEvent {
  Records?: { messageId: string; body: string }[];
}

/** The asset id from either message shape, or null. */
export function assetIdOf(body: string): string | null {
  try {
    const j = JSON.parse(body);
    const id = j?.asset_id ?? j?.detail?.asset_id;
    return typeof id === 'string' && UUID.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Scans each queued video. A failure is handed back to SQS (then the dead-letter queue); a bad message is dropped. */
export async function handleVideoMessages(d: VideoDeps, event: SqsEvent): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const r of event.Records ?? []) {
    try {
      const id = assetIdOf(r.body);
      if (!id) {
        console.error('studio face-video: bad message', { messageId: r.messageId });
        continue;
      }
      const { rows } = await d.db.query("SELECT id, storage_key FROM media_assets WHERE id = $1 AND media_type = 'video' AND status = 'active'", [id]);
      if (rows[0]) await scanVideo(d, rows[0]);
    } catch (err) {
      console.error('studio face-video: scan failed', { messageId: r.messageId, err: (err as Error)?.name });
      batchItemFailures.push({ itemIdentifier: r.messageId });
    }
  }
  return { batchItemFailures };
}

let deps: VideoDeps | undefined;
export const handler = (event: SqsEvent) =>
  handleVideoMessages(
    (deps ??= {
      db: createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' }),
      s3: new S3Client({}),
      rekognition: new RekognitionClient({}),
      bucket: process.env.AWS_S3_ASSETS_BUCKET ?? '',
    }),
    event
  );
