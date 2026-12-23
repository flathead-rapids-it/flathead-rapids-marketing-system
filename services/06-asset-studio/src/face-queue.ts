// How a new photo reaches the face scan.
//  - Queue set (FACE_SCAN_QUEUE_URL, made by infra/terraform/face-scan.tf): one SQS message per photo. The face-scan
//    Lambda (300 s, own role) scans it, so the 29 s API Lambda never holds a scan.
//  - Queue not set (before that Terraform is applied): an inline scan that stops starting new work after 20 s and
//    leaves the photo queued for the sweep, so a big group photo is never killed half way.
// A send that fails is not an error for the photo: it has no face_scans row, and the sweep picks it up.
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { INLINE_DEADLINE_MS } from './face-config.js';
import { tryScanPhoto, type FaceDeps } from './faces.js';

export type Sender = { send: (cmd: any) => Promise<unknown> };
let sqs: Sender | undefined;

export async function requestScan(d: FaceDeps & { sqs?: Sender }, asset: { id: string; storage_key: string }, env: Record<string, string | undefined> = process.env): Promise<'queued' | 'inline'> {
  const url = env.FACE_SCAN_QUEUE_URL;
  if (!url) {
    await tryScanPhoto(d, asset, { deadlineMs: INLINE_DEADLINE_MS });
    return 'inline';
  }
  try {
    await (d.sqs ?? (sqs ??= new SQSClient({}))).send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify({ asset_id: asset.id }) }));
  } catch (err) {
    console.error('studio faces: could not queue the scan, the sweep will', { assetId: asset.id, err: (err as Error)?.name });
  }
  return 'queued';
}

/**
 * Hands a started erase (its op row exists, status applying) to the face-scan Lambda, which has 300 s instead of 29 s.
 * No queue (not applied yet) or a failed send: 'inline', and the caller finishes it in this request.
 */
export async function requestErase(d: { sqs?: Sender }, opId: string, env: Record<string, string | undefined> = process.env): Promise<'queued' | 'inline'> {
  const url = env.FACE_SCAN_QUEUE_URL;
  if (!url) return 'inline';
  try {
    await (d.sqs ?? (sqs ??= new SQSClient({}))).send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify({ erase_op: opId }) }));
    return 'queued';
  } catch (err) {
    console.error('studio faces: could not queue the erase, running it here', { err: (err as Error)?.name });
    return 'inline';
  }
}
