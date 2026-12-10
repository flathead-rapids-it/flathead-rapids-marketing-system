// The two AWS calls the Publisher makes: queue a poll, start the beat analyzer. Behind small interfaces so tests use fakes.
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import type { PollQueue } from './reel-publish.js';
import type { CollectorInvoker } from './link-published.js';

/** Starts the beat analyzer without waiting for it. The payload holds Meta's signed preview link: never log it. */
export interface AnalyzerInvoker {
  invoke(payload: { audio_id: string; download_url: string; job_id: string }): Promise<void>;
}

/** Starts the Analytics collector Lambda without waiting for it (action link_published). */
export const collectorInvoker = (functionName: string): CollectorInvoker => lambdaInvoker<{ action: 'link_published'; post_id: string }>(functionName);

export function sqsQueue(queueUrl: string, client = new SQSClient({ region: process.env.AWS_REGION })): PollQueue {
  return {
    async send(postId, delaySeconds) {
      await client.send(new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify({ post_id: postId }),
        DelaySeconds: Math.min(Math.max(Math.round(delaySeconds), 0), 900), // SQS allows 0 to 900
      }));
    },
  };
}

export function lambdaInvoker<P extends object = { audio_id: string; download_url: string; job_id: string }>(functionName: string, client = new LambdaClient({ region: process.env.AWS_REGION })): { invoke(payload: P): Promise<void> } {
  return {
    async invoke(payload) {
      const res = await client.send(new InvokeCommand({
        FunctionName: functionName,
        InvocationType: 'Event', // async: 202 and return
        Payload: Buffer.from(JSON.stringify(payload)),
      }));
      if (!res.StatusCode || res.StatusCode >= 300) throw new Error(`Lambda invoke answered ${res.StatusCode}`);
    },
  };
}

/**
 * Our own copy of a Meta track preview, in the library bucket under audio/<audio id>. One copy per track, shared by every Reel
 * that uses it; the Studio service deletes it with the last Reel. The key is repeated in services/06-asset-studio/src/reel-render.ts.
 */
export interface TrackStore {
  has(audioId: string): Promise<boolean>;
  put(audioId: string, body: Buffer, contentType: string): Promise<void>;
}

export const audioKey = (audioId: string) => `audio/${audioId}`;

export function s3TrackStore(bucket: string, client: Pick<S3Client, 'send'> = new S3Client({ region: process.env.AWS_REGION })): TrackStore {
  return {
    async has(audioId) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: audioKey(audioId) }));
        return true;
      } catch (err: any) {
        // shortcut: without s3:ListBucket, S3 answers 403 (not 404) for a missing key, so 403 counts as "not stored".
        // A real permission error then shows up as a failed put, not here.
        const code = err?.$metadata?.httpStatusCode;
        if (code === 404 || code === 403 || err?.name === 'NotFound') return false;
        throw err;
      }
    },
    async put(audioId, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: audioKey(audioId), Body: body, ContentLength: body.length, ContentType: contentType }));
    },
  };
}
