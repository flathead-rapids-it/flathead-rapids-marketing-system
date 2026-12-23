// The face-scan Lambda (infra/terraform/face-scan.tf). Same code package and database role as Asset Studio.
//  - SQS messages {asset_id}: scan that photo (300 s, not the 29 s API Lambda).
//  - A schedule event (EventBridge, nightly): the sweep.
// Scans are one at a time per message; the queue's concurrency is capped in Terraform.
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient, SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { createDb } from '@frys/db';
import { scanPhoto, type FaceDeps } from './faces.js';
import { finishErase } from './face-erase.js';
import { runSweep } from './face-sweep.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SqsEvent {
  Records?: { messageId: string; body: string }[];
}

/** Scans each queued photo. A photo that fails is reported back so SQS retries it (then the dead-letter queue). */
export async function handleScanMessages(d: FaceDeps, event: SqsEvent): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const r of event.Records ?? []) {
    try {
      const body = JSON.parse(r.body);
      // "Delete this person's face data" started in the API Lambda: finish it here (300 s). Still applying afterwards (a scan is running
      // on one of the photos): hand the message back so SQS tries again; the nightly sweep is the backstop.
      if (typeof body?.erase_op === 'string' && UUID.test(body.erase_op)) {
        await finishErase(d as any, body.erase_op);
        const { rows } = await d.db.query("SELECT status FROM face_ops WHERE id = $1", [body.erase_op]);
        // Still applying (a scan holds a photo): the nightly sweep finishes it. Not an error, so the dead-letter alarm stays quiet (review m-F).
        if (rows[0]?.status === 'applying') console.log('studio face-scan: erase waits for a running scan, the sweep finishes it');
        continue;
      }
      const id = body?.asset_id;
      if (typeof id !== 'string' || !UUID.test(id)) {
        console.error('studio face-scan: bad message', { messageId: r.messageId });
        continue; // a bad message can never succeed: drop it
      }
      const { rows } = await d.db.query("SELECT id, storage_key FROM media_assets WHERE id = $1 AND media_type = 'photo' AND status = 'active'", [id]);
      if (rows[0]) await scanPhoto(d, rows[0]);
    } catch (err) {
      console.error('studio face-scan: scan failed', { messageId: r.messageId, err: (err as Error)?.name });
      batchItemFailures.push({ itemIdentifier: r.messageId });
    }
  }
  return { batchItemFailures };
}

let deps: (FaceDeps & { sqs: SQSClient }) | undefined;
const real = () =>
  (deps ??= {
    db: createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' }),
    s3: new S3Client({}),
    rekognition: new RekognitionClient({}),
    bucket: process.env.AWS_S3_ASSETS_BUCKET ?? '',
    sqs: new SQSClient({}),
  });

export async function handler(event: SqsEvent & { source?: string }) {
  const d = real();
  if (event.Records) return handleScanMessages(d, event);
  const url = process.env.FACE_SCAN_QUEUE_URL;
  if (!url) throw new Error('FACE_SCAN_QUEUE_URL is not set');
  const send = (queue: string) => async (ids: string[]) => {
    await d.sqs.send(new SendMessageBatchCommand({ QueueUrl: queue, Entries: ids.map((id, i) => ({ Id: String(i), MessageBody: JSON.stringify({ asset_id: id }) })) }));
  };
  const videoUrl = process.env.FACE_VIDEO_QUEUE_URL;
  const result = await runSweep(d, send(url), undefined, videoUrl ? send(videoUrl) : undefined);
  console.log('studio face-scan: sweep', result);
  return result;
}
