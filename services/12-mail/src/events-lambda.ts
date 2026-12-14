// AWS Lambda entry for the SES events queue (SQS, batch up to 10). Flat file in src/: scripts/package-lambda.mjs looks for exactly this name.
// This worker holds no secrets (M1) and does not need any: it only writes to the database.
import { handleEvents } from './worker/events.js';

export const handler = async (event: { Records: { body: string; messageId?: string }[] }): Promise<void> => {
  await handleEvents(event);
};
