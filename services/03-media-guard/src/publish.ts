/**
 * Side effects of a moderation verdict: tell the rest of the system, or delete the file.
 * Used by the Lambda (automatic verdicts) and the review routes (manual verdicts).
 */
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import type { MediaGuardApprovedEvent } from '@frys/event-schemas';

const region = process.env.AWS_REGION;
const s3 = new S3Client({ region });
const eb = new EventBridgeClient({ region });

export interface ModerationFile {
  file_id: string;
  storage_key: string | null;
  mime_type: string | null;
  size_bytes: number | string | null;
  score_explicit?: number | string | null;
  score_violence?: number | string | null;
  score_hate?: number | string | null;
  uploader_name?: string | null;
  uploader_contact_kind?: string | null;
  uploader_contact?: string | null;
  content_sha256?: string | null;
}

/** Builds the approved event. Returns null when the row has no file details (older rows). */
export function buildApprovedEvent(row: ModerationFile): MediaGuardApprovedEvent | null {
  if (!row.storage_key || !row.mime_type) return null;
  return {
    source: 'frys.guard',
    'detail-type': 'media.guard.approved',
    detail: {
      file_id: row.file_id,
      storage_key: row.storage_key,
      mime_type: row.mime_type,
      size_bytes: Number(row.size_bytes ?? 0),
      scores: {
        explicit: Number(row.score_explicit ?? 0),
        violence: Number(row.score_violence ?? 0),
        hate_symbols: Number(row.score_hate ?? 0),
      },
      ...(row.content_sha256 ? { content_sha256: row.content_sha256 } : {}),
      // Only what is known: nothing is invented for older rows.
      ...(row.uploader_name ? { uploader_name: row.uploader_name } : {}),
      ...(row.uploader_contact_kind === 'email' || row.uploader_contact_kind === 'phone' ? { uploader_contact_kind: row.uploader_contact_kind } : {}),
      ...(row.uploader_contact ? { uploader_contact: row.uploader_contact } : {}),
    },
  };
}

export async function putEvent(source: string, detailType: string, detail: unknown): Promise<void> {
  await eb.send(
    new PutEventsCommand({
      Entries: [
        {
          Source: source,
          DetailType: detailType,
          Detail: JSON.stringify(detail),
          EventBusName: process.env.AWS_EVENTBRIDGE_BUS,
        },
      ],
    })
  );
}

export async function publishApproved(row: ModerationFile): Promise<boolean> {
  const event = buildApprovedEvent(row);
  if (!event) return false;
  await putEvent(event.source, event['detail-type'], event.detail);
  return true;
}

/** Deletes a rejected file from the quarantine bucket. */
export async function discardFile(storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  await s3.send(
    new DeleteObjectCommand({ Bucket: process.env.AWS_S3_QUARANTINE_BUCKET, Key: storageKey })
  );
}
