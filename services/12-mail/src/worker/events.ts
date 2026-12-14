// The SES events worker: SQS (batch up to 10) -> parse -> write the event and its effect (src/lib/events.ts).
// It never calls SES and never sends mail. The queue is fed by SES -> SNS -> SQS (raw delivery, so the body is the SES event).
//
// Failure rule: every record is tried, then the handler throws if ANY failed, so SQS shows the batch again and, after the queue's
// maxReceiveCount, moves it to the DLQ (alarm: mail-events-dlq-not-empty). That is safe because every event is idempotent.
// A message that is not an SES event we store (a subscription notice, an event type SES adds later) is dropped with a log line.
import { getStore, type Store } from '../lib/db.js';
import { applyEvent, BadEvent, isSesValidationNote, parseBody, parseEvent } from '../lib/events.js';

export interface EventsResult { applied: number; duplicates: number; ignored: number; failed: number }

export async function handleEvents(event: { Records: { body: string; messageId?: string }[] }, store: Store = getStore()): Promise<EventsResult> {
  const out: EventsResult = { applied: 0, duplicates: 0, ignored: 0, failed: 0 };
  const errors: string[] = [];
  for (const rec of event.Records) {
    try {
      if (isSesValidationNote(rec.body)) { console.log(`mail events: ignored the SES validation note ${rec.messageId ?? '?'}`); out.ignored++; continue; }
      const parsed = parseEvent(parseBody(rec.body));
      if (!parsed) { out.ignored++; continue; }
      const fresh = await applyEvent(store, parsed);
      const rows = Math.max(1, parsed.addresses.length);
      out.applied += fresh;
      out.duplicates += rows - fresh;
    } catch (e: any) {
      out.failed++;
      // No addresses and no bodies in the log: only the queue message id and the reason.
      errors.push(`${rec.messageId ?? '?'}: ${e instanceof BadEvent ? 'bad event: ' : ''}${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  if (errors.length) {
    console.error(`mail events: ${errors.length} of ${event.Records.length} failed`, errors);
    throw new Error(`mail events: ${errors.length} of ${event.Records.length} records failed`);
  }
  return out;
}
