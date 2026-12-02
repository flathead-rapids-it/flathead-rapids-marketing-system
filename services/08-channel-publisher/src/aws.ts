// The two AWS calls the Publisher makes: queue a poll, start the beat analyzer. Behind small interfaces so tests use fakes.
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import type { PollQueue } from './reel-publish.js';

/** Starts the beat analyzer without waiting for it. The payload holds Meta's signed preview link: never log it. */
export interface AnalyzerInvoker {
  invoke(payload: { audio_id: string; download_url: string; job_id: string }): Promise<void>;
}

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

export function lambdaInvoker(functionName: string, client = new LambdaClient({ region: process.env.AWS_REGION })): AnalyzerInvoker {
  return {
    async invoke(payload) {
      const res = await client.send(new InvokeCommand({
        FunctionName: functionName,
        InvocationType: 'Event', // async: 202 and return
        Payload: Buffer.from(JSON.stringify(payload)),
      }));
      if (!res.StatusCode || res.StatusCode >= 300) throw new Error(`Analyzer invoke answered ${res.StatusCode}`);
    },
  };
}
