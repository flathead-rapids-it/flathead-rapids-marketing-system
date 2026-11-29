/**
 * Lambda handler for EventBridge events.
 * Receives media.uploaded.anonymous events, runs Rekognition detectModerationLabels,
 * writes the result to DB, and fires media.guard.* events.
 */
import {
  RekognitionClient,
  DetectModerationLabelsCommand,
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
  const { file_id, storage_key, mime_type, size_bytes } = detail;

  // Run Rekognition moderation
  const rekognitionResult = await rekognition.send(
    new DetectModerationLabelsCommand({
      Image: {
        S3Object: {
          Bucket: process.env.AWS_S3_QUARANTINE_BUCKET,
          Name: storage_key,
        },
      },
      MinConfidence: 10,
    })
  );

  const labels = rekognitionResult.ModerationLabels ?? [];

  const scoreExplicit = labels
    .filter(l => l.ParentName === 'Explicit Nudity' || l.Name === 'Explicit Nudity')
    .reduce((max, l) => Math.max(max, l.Confidence ?? 0), 0);

  const scoreViolence = labels
    .filter(l => l.ParentName === 'Violence' || l.Name === 'Violence')
    .reduce((max, l) => Math.max(max, l.Confidence ?? 0), 0);

  const scoreHate = labels
    .filter(l => l.ParentName === 'Hate Symbols' || l.Name === 'Hate Symbols')
    .reduce((max, l) => Math.max(max, l.Confidence ?? 0), 0);

  const scores = { explicit: scoreExplicit, violence: scoreViolence, hate_symbols: scoreHate };
  const maxScore = Math.max(scoreExplicit, scoreViolence, scoreHate);

  let status: 'approved' | 'rejected' | 'manual_review';
  if (maxScore >= REJECT_THRESHOLD) {
    status = 'rejected';
  } else if (maxScore >= REVIEW_THRESHOLD) {
    status = 'manual_review';
  } else {
    status = 'approved';
  }

  // When it was taken, from the file. Shown to the reviewer next to the upload time.
  const capturedAt = await readCaptureTime(s3, process.env.AWS_S3_QUARANTINE_BUCKET!, storage_key, mime_type);

  // Write result to DB
  const { rows } = await db.query(
    `INSERT INTO moderation_results
       (file_id, status, score_explicit, score_violence, score_hate, storage_key, mime_type, size_bytes, captured_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [file_id, status, scoreExplicit, scoreViolence, scoreHate, storage_key, mime_type, size_bytes, capturedAt]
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
      score_explicit: scoreExplicit,
      score_violence: scoreViolence,
      score_hate: scoreHate,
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
