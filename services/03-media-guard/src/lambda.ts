/**
 * Lambda handler for EventBridge events.
 * Receives media.uploaded.anonymous events, runs Rekognition detectModerationLabels,
 * writes the result to DB, and fires media.guard.* events.
 */
import {
  RekognitionClient,
  DetectModerationLabelsCommand,
  type DetectModerationLabelsCommandOutput,
} from '@aws-sdk/client-rekognition';
import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '@frys/db';
import { readCaptureTime } from '@frys/media-meta';
import { putEvent, publishApproved, discardFile } from './publish.js';
import type {
  MediaUploadedAnonymousEvent,
  MediaGuardRejectedEvent,
  MediaGuardManualReviewEvent,
} from '@frys/event-schemas';

const rekognition = new RekognitionClient({ region: process.env.AWS_REGION });
const s3 = new S3Client({ region: process.env.AWS_REGION });

// A function handles one event at a time, so it needs very few connections.
const db = createDb({ ...process.env, DB_POOL_MAX: process.env.DB_POOL_MAX ?? '2' });

// Scores above this threshold require human review; above REJECT they are auto-rejected.
const REVIEW_THRESHOLD = parseFloat(process.env.REKOGNITION_THRESHOLD ?? '50');
const REJECT_THRESHOLD = 90;

// Rekognition image calls take JPEG and PNG only, and an S3 object up to 15 MB.
// https://docs.aws.amazon.com/rekognition/latest/dg/limits.html
const MAX_SCREEN_BYTES = 15 * 1024 * 1024;
const SCREENABLE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png']);

/** Why Rekognition cannot screen this file, or null when it can. A size that is unknown is tried. */
export function cannotAutoScreen(mimeType: unknown, sizeBytes: unknown): string | null {
  const type = String(mimeType ?? '').toLowerCase().split(';')[0].trim();
  if (!SCREENABLE_TYPES.has(type)) return `unsupported_for_auto_screen: ${type || 'unknown type'} (Rekognition screens JPEG and PNG only)`;
  const size = Number(sizeBytes);
  if (Number.isFinite(size) && size > MAX_SCREEN_BYTES) return 'unsupported_for_auto_screen: file is over 15 MB (Rekognition limit)';
  return null;
}

interface EventBridgeDetail {
  source: string;
  'detail-type': string;
  detail: Record<string, unknown>;
}

async function publishGuardEvent(
  event: MediaGuardRejectedEvent | MediaGuardManualReviewEvent
): Promise<void> {
  await putEvent(event.source, event['detail-type'], event.detail);
}

export async function handler(event: EventBridgeDetail): Promise<void> {
  if (event['detail-type'] !== 'media.uploaded.anonymous') {
    return; // only handle anonymous uploads; authenticated ones go through catalog Lambda
  }

  const detail = event.detail as MediaUploadedAnonymousEvent['detail'];
  const { file_id, storage_key, mime_type, size_bytes, uploader_name, uploader_contact_kind, uploader_contact } = detail;

  // Files Rekognition cannot read go to a person. Throwing would only retry and end in the DLQ.
  const skipReason = cannotAutoScreen(mime_type, size_bytes);

  let labels: NonNullable<DetectModerationLabelsCommandOutput['ModerationLabels']> = [];
  let scores = { explicit: 0, violence: 0, hate_symbols: 0 };
  let status: 'approved' | 'rejected' | 'manual_review' = 'manual_review';

  if (!skipReason) {
    const rekognitionResult = await rekognition.send(
      new DetectModerationLabelsCommand({
        Image: { S3Object: { Bucket: process.env.AWS_S3_QUARANTINE_BUCKET, Name: storage_key } },
        MinConfidence: 10,
      })
    );
    labels = rekognitionResult.ModerationLabels ?? [];
    const top = (name: string) =>
      labels.filter(l => l.ParentName === name || l.Name === name).reduce((max, l) => Math.max(max, l.Confidence ?? 0), 0);
    scores = { explicit: top('Explicit Nudity'), violence: top('Violence'), hate_symbols: top('Hate Symbols') };
    const maxScore = Math.max(scores.explicit, scores.violence, scores.hate_symbols);
    if (maxScore >= REJECT_THRESHOLD) status = 'rejected';
    else if (maxScore >= REVIEW_THRESHOLD) status = 'manual_review';
    else status = 'approved';
  }
  // A file that was not screened has no scores. Stored as NULL, not 0, so the screen can say so.
  const stored = skipReason ? [null, null, null] : [scores.explicit, scores.violence, scores.hate_symbols];

  // When it was taken, from the file. Shown to the reviewer next to the upload time.
  const capturedAt = await readCaptureTime(s3, process.env.AWS_S3_QUARANTINE_BUCKET!, storage_key, mime_type);

  // Write result to DB
  const { rows } = await db.query(
    `INSERT INTO moderation_results
       (file_id, status, score_explicit, score_violence, score_hate, storage_key, mime_type, size_bytes, captured_at, review_note,
        uploader_name, uploader_contact_kind, uploader_contact)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [file_id, status, ...stored, storage_key, mime_type, size_bytes, capturedAt, skipReason, uploader_name ?? null, uploader_contact_kind ?? null, uploader_contact ?? null]
  );

  if (!rows[0]) {
    // Already processed
    return;
  }

  // Emit guard event
  if (status === 'approved') {
    await publishApproved({
      file_id,
      storage_key,
      mime_type,
      size_bytes,
      score_explicit: scores.explicit,
      score_violence: scores.violence,
      score_hate: scores.hate_symbols,
      uploader_name,
      uploader_contact_kind,
      uploader_contact,
    });
  } else if (status === 'rejected') {
    const topLabel = labels.sort((a, b) => (b.Confidence ?? 0) - (a.Confidence ?? 0))[0];
    await publishGuardEvent({
      source: 'frys.guard',
      'detail-type': 'media.guard.rejected',
      detail: {
        file_id,
        scores,
        reason: topLabel?.Name ?? 'policy_violation',
      },
    } satisfies MediaGuardRejectedEvent);
    await discardFile(storage_key);
  } else {
    await publishGuardEvent({
      source: 'frys.guard',
      'detail-type': 'media.guard.manual_review',
      detail: { file_id, scores },
    } satisfies MediaGuardManualReviewEvent);
  }
}
