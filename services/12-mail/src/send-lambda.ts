// AWS Lambda entry for the send queue (SQS, batch size 1). Flat file in src/: scripts/package-lambda.mjs looks for exactly this name.
// MAIL_TOKEN_KEY (signs the unsubscribe links) comes from SECRET_ARNS before the first message, like the other workers.
import { loadSecrets } from '@frys/lambda-http';
import { handleSqs } from './worker/send.js';

let ready: Promise<void> | undefined;

export const handler = async (event: { Records: { body: string }[] }): Promise<void> => {
  ready ??= loadSecrets().then(() => undefined).catch((err) => { ready = undefined; throw err; });
  await ready;
  await handleSqs(event);
};
