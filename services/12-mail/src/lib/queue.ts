// The send queue: one message per pending recipient. The body is {"send_id","recipient_id"} and nothing else.
// Not SES, so the SQS client may be imported here. Tests swap in a fake with setQueue().
export interface QueueLike {
  /** Enqueue messages (the caller passes up to 10 at a time). Throws when the queue refuses any. */
  sendBatch(bodies: string[]): Promise<void>;
}

let queue: QueueLike | null = null;
/** Tests only. */
export const setQueue = (q: QueueLike | null) => { queue = q; };

export function getQueue(env: NodeJS.ProcessEnv = process.env): QueueLike | null {
  if (queue) return queue;
  const url = env.MAIL_SEND_QUEUE_URL;
  if (!url) return null;
  let client: any;
  queue = {
    async sendBatch(bodies) {
      const { SQSClient, SendMessageBatchCommand } = await import('@aws-sdk/client-sqs');
      client ??= new SQSClient({ region: env.AWS_REGION });
      const out = await client.send(new SendMessageBatchCommand({ QueueUrl: url, Entries: bodies.map((b, i) => ({ Id: String(i), MessageBody: b })) }));
      if (out.Failed?.length) throw new Error(`SQS refused ${out.Failed.length} of ${bodies.length} messages`);
    },
  };
  return queue;
}
